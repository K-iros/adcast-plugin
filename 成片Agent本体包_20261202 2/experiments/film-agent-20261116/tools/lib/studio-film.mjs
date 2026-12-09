// 合并 + 原生逐帧导出（合成工具和重做包装工具共用）。都是直接调 3050：mergeProjectAuthorings、buildMultiShotRenderBundle、renderMultiShotProject。
// 多做一件事：3050 合并时会给每张贴纸按情绪配入场音效（贴纸自带音效）；Agent 没要声音的贴纸，合并后把 soundEffectId 置成 null，
// 3050 渲染端认 null = 不出声（multi-shot-render-bundle.mjs effectiveSoundEffectId）。这样“每个贴纸都带音效”就由 Agent 的标签决定。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {studio, studioImport, writeJson, readJson} from './env.mjs';
import {probe} from './media.mjs';
import {enforceSfxRule} from './sfx-rule.mjs';

const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

/**
 * 念法和显示逐字比（最长公共子序列），返回不一样的那几小段 [{s0, s1, d0, d1}]：念法里第 s0–s1 个字换成显示的第 d0–d1 个字。
 * 一句里几个数字各成一段（“二零二四年带出三十二位”→“二零二四”“三十二”两段），中间相同的字不动。
 * 只多不少或只少不多的一段，连上前一个相同的字（在句首就连后一个）一起换，换上去的字总有原来的时间。
 */
export function displaySegments(sp, dp) {
  const n = sp.length, m = dp.length, L = Array.from({length:n + 1}, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1) for (let j = m - 1; j >= 0; j -= 1) L[i][j] = sp[i] === dp[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const segs = []; let i = 0, j = 0, cur = null;
  while (i < n || j < m) {
    if (i < n && j < m && sp[i] === dp[j] && L[i][j] === L[i + 1][j + 1] + 1) { if (cur) segs.push(cur); cur = null; i += 1; j += 1; continue; }
    cur ||= {s0:i, s1:i, d0:j, d1:j};
    if (j < m && (i === n || L[i][j + 1] >= L[i + 1][j])) { j += 1; cur.d1 = j; } else { i += 1; cur.s1 = i; }
  }
  if (cur) segs.push(cur);
  return segs.map(g => (g.s0 < g.s1 && g.d0 < g.d1) ? g : g.s0 > 0 ? {...g, s0:g.s0 - 1, d0:g.d0 - 1} : {...g, s1:g.s1 + 1, d1:g.d1 + 1});
}

/**
 * 字幕显示和配音念法分开（3050 的字幕按逐字对齐的字出）：pairs 是 [{spoken 这句念的字, display 这句显示的字}]。
 * 只换不一样的那几小段（displaySegments）：在所在那一镜的逐字里，把念的字换成显示的字，时间在原来那段里平均分；配音、包装的帧都不动。
 * 一句跨了几镜照样换（v3.1.2）：每小段落在哪一镜就换哪一镜；一小段本身跨了两镜，显示的字按两边念的字数比例分开。
 * 整片的 fullAsr 和整片逐字一起改，改完重算每一镜逐字的校验值。返回 {applied:[{from, to, shot, 核对}], skipped:[对不上的句子]}。
 */
export function applyDisplayPairs(merged, pairs = []) {
  const applied = [], skipped = [];
  const swap = (chars, s0, e0, to) => {
    const first = chars[s0], last = chars[e0 - 1], span = Math.max(0, last.endFrame - first.startFrame), secs = Math.max(0, last.endSeconds - first.startSeconds);
    const made = to.map((ch, i) => ({...first, character:ch, startFrame:first.startFrame + Math.floor(span * i / to.length), endFrame:first.startFrame + Math.floor(span * (i + 1) / to.length) || first.startFrame + 1,
      startSeconds:first.startSeconds + secs * i / to.length, endSeconds:first.startSeconds + secs * (i + 1) / to.length, source:`${first.source || ''}+display`}));
    return [...chars.slice(0, s0), ...made, ...chars.slice(e0)].map((c, i) => ({...c, index:i}));
  };
  const textOf = chars => chars.map(c => c.character).join('');
  for (const pair of pairs) {
    const sp = Array.from(pair.spoken), dp = Array.from(pair.display);
    // 位置按现在各镜的字算：前面换过的句子字数会变，不能用合并时的整片文字
    const full = merged.contentShots.map(c => c.asrText).join(''), at = full.indexOf(pair.spoken), segs = displaySegments(sp, dp);
    if (at < 0 || !segs.length) { skipped.push(pair.spoken); continue; }
    const base = Array.from(full.slice(0, at)).length, bounds = [];
    let offset = 0; for (const c of merged.contentShots) { const n = Array.from(c.asrText).length; bounds.push({item:c, from:offset, to:offset + n}); offset += n; }
    const touched = new Set(bounds.filter(b => b.from < base + sp.length && b.to > base).map(b => b.item)), done = [];
    let bad = false;
    // 从句尾往前换：后面的字数变了，前面的位置不受影响
    for (const g of [...segs].sort((x, y) => y.s0 - x.s0)) {
      const start = base + g.s0, end = base + g.s1, from = sp.slice(g.s0, g.s1), to = dp.slice(g.d0, g.d1);
      const parts = bounds.filter(b => b.from < end && b.to > start).map(b => ({...b, s:Math.max(start, b.from), e:Math.min(end, b.to)}));
      if (parts.some(p => textOf(p.item.characterAlignment.characters.slice(p.s - p.from, p.e - p.from)) !== sp.slice(p.s - base, p.e - base).join(''))) { bad = true; continue; }
      // 一小段跨了两镜：显示的字按两边念的字数比例分
      let cut = 0, seen = 0;
      const pieces = parts.map(p => { seen += p.e - p.s; const next = Math.round(to.length * seen / from.length); const piece = to.slice(cut, next); cut = next; return {...p, piece}; });
      for (const p of [...pieces].reverse()) {
        const ca = p.item.characterAlignment;
        ca.characters = swap(ca.characters, p.s - p.from, p.e - p.from, p.piece);
        p.item.asrText = textOf(ca.characters); ca.asrText = p.item.asrText;
        p.item.characterAlignmentSha256 = digest(ca);
      }
      const top = merged.characterAlignment;
      if (textOf(top.characters.slice(start, end)) === from.join('')) { top.characters = swap(top.characters, start, end, to); top.asrText = textOf(top.characters); }
      done.unshift({from:from.join(''), to:to.join(''), shot:pieces.map(p => p.item.shotId).join('+')});
    }
    if (bad) skipped.push(pair.spoken);
    const shown = merged.contentShots.filter(c => touched.has(c)).map(c => c.asrText).join('');
    applied.push(...done.map(d => ({...d, 核对:shown.includes(pair.display) ? '字幕里是显示的那句' : '换了，但字幕里找不到整句显示文字'})));
  }
  if (applied.length) merged.fullAsr = merged.contentShots.map(c => c.asrText).join('');
  return {applied, skipped};
}

/** silent：{[shotId]: [贴纸元素 id]}，这些贴纸不出声；displayPairs：字幕显示和念法不一样的句子。返回合并后的整片 authoring（已改好），并写回项目。 */
export async function mergeProject({projectDir, silent = {}, displayPairs = []}) {
  const S = studio(), runDirOf = runId => path.join(S.root, 'runs', runId);
  const mp = await studioImport('pipeline-studio/lib/multi-shot-projects.mjs');
  const merged = mp.mergeProjectAuthorings(projectDir, S.root, runDirOf);
  if (!merged) throw new Error('3050 合并没有结果（有镜头缺 authoring 或对齐）');
  let muted = 0;
  const fix = item => {
    const ids = silent[item.shotId] || [];
    for (const e of item.authoring.elements) if (e.type === 'sticker' && ids.includes(e.id) && e.soundEffectId !== null) { e.soundEffectId = null; muted += 1; }
    item.authoringSha256 = digest(item.authoring);
  };
  merged.contentShots.forEach(fix);
  // 全片音效规则（v2.8）：3050 排完音效后再过一遍，同一个音效全片最多 2 次、相邻两处不同（放在静音贴纸之后，静掉的不算）
  const sfx = await enforceSfxRule({merged, projectDir});
  const captions = applyDisplayPairs(merged, displayPairs);
  merged.timelineItems = merged.timelineItems.map(item => item.kind === 'content' ? merged.contentShots.find(c => c.runId === item.runId) : item);
  writeJson(path.join(projectDir, 'runtime', 'authoring.multi-shot.v1.json'), merged);
  return {merged, muted, captions, sfx};
}

/** 原生逐帧导出（和 demo/tools/render-project.mjs 同一套），成片拷到 out。 */
export async function renderProject({projectId, merged, out}) {
  const S = studio(), projectDir = path.join(S.root, 'multi-shot-projects', projectId);
  const {buildMultiShotRenderBundle} = await studioImport('pipeline-studio/lib/multi-shot-render-bundle.mjs');
  const {prepareMultiShotRenderJob, executeMultiShotRenderJob} = await studioImport('pipeline-studio/lib/multi-shot-renderer.mjs');
  // 和 renderMultiShotProject 一样先 prepare 再 execute；几条片子同时渲染时 Chrome 工作进程会等超时（window.__hf not ready），
  // 这种失败和包装无关：自动换少一点的工作进程（3 个）再渲染一次。
  const renderOnce = workers => {
    const prepared = prepareMultiShotRenderJob({studioRoot:S.root, projectsRoot:staging, projectId, jobId:`film-agent-${Date.now()}`});
    if (workers) { const jobFile = path.join(prepared.readiness.projectDir, 'runtime', 'render-jobs', prepared.job.jobId, 'job.json'), job = readJson(jobFile); writeJson(jobFile, {...job, renderOptions:{...job.renderOptions, workers}}); }
    return executeMultiShotRenderJob({studioRoot:S.root, projectDir:prepared.readiness.projectDir, jobId:prepared.job.jobId});
  };
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-render-')), stageDir = path.join(staging, projectId);
  fs.mkdirSync(path.join(stageDir, 'runtime'), {recursive:true});
  fs.copyFileSync(path.join(projectDir, '00-input.json'), path.join(stageDir, '00-input.json'));
  if (fs.existsSync(path.join(projectDir, 'assets'))) fs.symlinkSync(path.join(projectDir, 'assets'), path.join(stageDir, 'assets'), 'dir');
  writeJson(path.join(stageDir, 'runtime', 'authoring.multi-shot.v1.json'), merged);
  buildMultiShotRenderBundle({studioRoot:S.root, projectsRoot:staging, runsRoot:path.join(S.root, 'runs'), projectId});
  let result;
  try { result = renderOnce(null); }
  catch (error) { if (!/RENDER_FAILED|not ready|timed? ?out/iu.test(String(error.message))) throw error; result = renderOnce(3); }
  fs.mkdirSync(path.dirname(out), {recursive:true});
  fs.copyFileSync(path.join(stageDir, result.output.relativePath), out);
  fs.rmSync(staging, {recursive:true, force:true});
  return {file:out, seconds:+probe(out).duration.toFixed(2)};
}

/** 本片状态里每镜包装中 Agent 没要声音的贴纸。 */
export function silentStickers(readState, shotIds) {
  const out = {};
  for (const id of shotIds) {
    const p = readState(`packaging/${id}.json`);
    const ids = (p?.resolved?.elements || []).filter(e => e.type === 'sticker' && !(p.resolved.stickerSound || []).includes(e.id)).map(e => e.id);
    if (ids.length) out[id] = ids;
  }
  return out;
}
