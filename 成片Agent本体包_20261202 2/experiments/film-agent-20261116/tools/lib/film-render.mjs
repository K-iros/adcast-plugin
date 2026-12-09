// 成片渲染（v2.6）：3050 原生逐帧渲染；改完再导出只重渲改过的镜头；配乐最后混。
// - 渲染时不带配乐（3050 的切片渲染不支持配乐），整片、切片都一样，得到“不带配乐的成片”存着给下一版拼；
// - 配乐按 3050 / HyperFrames 的同样做法在最后混：从 0 秒开始循环、固定音量，和其余声音直接相加（HyperFrames 默认总增益 1）；
// - 只重渲：同一个 3050 项目里，用 3050 的 planPartialRender（和画面替换“同步到预览”同一个函数）比上一版渲染时的合并稿，
//   找出改了的镜头，前后各多带一镜一起切片渲染（前一镜的音效尾巴进得来、改动镜头的音效尾巴出得去），从第一个改动镜头起拼回上一版；
//   拼完查时长，再拿前面多带的那一镜和上一版同一段比画质（应该一样），不过就整片重渲。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {studio, studioImport, readJson, writeJson} from './env.mjs';
import {probe} from './media.mjs';

const clone = value => JSON.parse(JSON.stringify(value));
const ffmpeg = (args, code) => { const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], {encoding:'utf8', maxBuffer:1 << 26}); if (r.status !== 0) throw new Error(`${code}：${String(r.stderr).trim().split('\n').slice(-3).join(' ')}`); return r; };
export const withoutBgm = merged => { const m = clone(merged); delete m.backgroundMusic; return m; };
/** 每镜用到的生成素材（画面、叠加层图）：文件名里带内容哈希，名字一样就是同一个文件。给 planPartialRender 判断这镜的素材变没变。 */
const itemAssets = authoring => Object.fromEntries((authoring.contentShots || []).map(c => [c.itemId, crypto.createHash('sha256').update(JSON.stringify([c.authoring?.background?.assetId, ...(c.authoring?.elements || []).filter(e => e.assetId).map(e => e.assetId)])).digest('hex')]));

async function libs() {
  const bundle = await studioImport('pipeline-studio/lib/multi-shot-render-bundle.mjs');
  const renderer = await studioImport('pipeline-studio/lib/multi-shot-renderer.mjs');
  const slice = await studioImport('pipeline-studio/lib/multi-shot-sequence-slice.mjs');
  return {build:bundle.buildMultiShotRenderBundle, prepare:renderer.prepareMultiShotRenderJob, execute:renderer.executeMultiShotRenderJob, plan:slice.planPartialRender};
}

/** 在临时目录里摆一份项目（输入、素材链接、要渲的合并稿），渲染写的东西都落在这里，不动 3050 项目本身。 */
function stage(projectId, authoring) {
  const S = studio(), projectDir = path.join(S.root, 'multi-shot-projects', projectId);
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-render-')), stageDir = path.join(staging, projectId);
  fs.mkdirSync(path.join(stageDir, 'runtime'), {recursive:true});
  fs.copyFileSync(path.join(projectDir, '00-input.json'), path.join(stageDir, '00-input.json'));
  if (fs.existsSync(path.join(projectDir, 'assets'))) fs.symlinkSync(path.join(projectDir, 'assets'), path.join(stageDir, 'assets'), 'dir');
  writeJson(path.join(stageDir, 'runtime', 'authoring.multi-shot.v1.json'), authoring);
  return {S, staging, stageDir};
}

/** 渲一次（整片或切片），返回渲好的 mp4（在临时目录里）。几条片子同时渲染时 Chrome 会等超时，这种失败换 3 个工作进程再渲一次。 */
async function renderStaged({projectId, authoring, slice = null}) {
  const L = await libs(), {S, staging, stageDir} = stage(projectId, authoring), runsRoot = path.join(S.root, 'runs');
  const sliceFile = path.join(stageDir, 'runtime', 'slice', 'authoring.multi-shot.v1.json'), sliceBundle = path.join(stageDir, 'runtime', 'slice-bundle');
  // 打包时视频颜色换算没成的提示（3050 render-video-color.mjs，照常用原文件出片），带回去写进合成过程
  let built;
  if (slice) { fs.mkdirSync(path.dirname(sliceFile), {recursive:true}); built = L.build({studioRoot:S.root, projectsRoot:staging, runsRoot, projectId, slice, sliceAuthoringFile:sliceFile, bundleDir:sliceBundle}); }
  else built = L.build({studioRoot:S.root, projectsRoot:staging, runsRoot, projectId});
  const once = workers => {
    const jobId = `film-agent-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
    const prepared = L.prepare({studioRoot:S.root, projectsRoot:staging, projectId, jobId, ...(slice ? {bundleDir:sliceBundle, authoringFile:sliceFile, skipHyperframesCheck:true} : {})});
    if (workers) { const jobFile = path.join(prepared.readiness.projectDir, 'runtime', 'render-jobs', jobId, 'job.json'), job = readJson(jobFile); writeJson(jobFile, {...job, renderOptions:{...job.renderOptions, workers}}); }
    return L.execute({studioRoot:S.root, projectDir:prepared.readiness.projectDir, jobId});
  };
  let result;
  try { result = once(null); }
  catch (error) { if (!/RENDER_FAILED|not ready|timed? ?out/iu.test(String(error.message))) { fs.rmSync(staging, {recursive:true, force:true}); throw error; } result = once(3); }
  return {file:path.join(stageDir, result.output.relativePath), colorWarnings:built?.colorWarnings || [], cleanup:() => fs.rmSync(staging, {recursive:true, force:true})};
}

/** 两段视频同一时间段的画质（PSNR，dB）：只解出这一段比。 */
function psnr(a, b, from, seconds) {
  const r = spawnSync('ffmpeg', ['-v', 'info', '-ss', String(from), '-t', String(seconds), '-i', a, '-ss', String(from), '-t', String(seconds), '-i', b, '-lavfi', '[0:v][1:v]psnr', '-f', 'null', '-'], {encoding:'utf8', maxBuffer:1 << 26});
  const m = String(r.stderr).match(/average:([\d.]+|inf)/u);
  return m ? (m[1] === 'inf' ? 99 : Number(m[1])) : null;
}

/**
 * 不带配乐的成片。previous = {clean, authoring}（上一版的不带配乐成片和渲染它时的合并稿），给了就先试只重渲改过的镜头。
 * 返回 {clean（临时文件，调用方拷走）, mode:'整片'|'只重渲改动镜头'|'和之前那次一样', 改动镜头, 说明, cleanup}
 */
export async function renderClean({projectId, merged, previous = null, out}) {
  const current = withoutBgm(merged), fps = current.timeline.fps, total = current.timeline.totalFrames;
  const L = await libs();
  let note = null;
  if (previous?.clean && fs.existsSync(previous.clean) && previous.authoring) {
    if (JSON.stringify(previous.authoring) === JSON.stringify(current)) { fs.copyFileSync(previous.clean, out); return {mode:'和之前那次一样', 改动镜头:[], 说明:'合并稿和之前那次渲染时完全一样，直接沿用那次的渲染'}; }
    const plan = L.plan({previous:previous.authoring, current, previousItemAssets:itemAssets(previous.authoring), currentItemAssets:itemAssets(current)});
    if (plan) {
      const items = current.timelineItems, first = items.findIndex(x => x.startFrame === plan.startFrame), last = items.findIndex(x => x.endFrame === plan.endFrame);
      const from = items[Math.max(0, first - 1)], to = items[Math.min(items.length - 1, last + 1)];
      const slice = {startFrame:from.startFrame, endFrame:to.endFrame};
      let part = null;
      try {
        part = await renderStaged({projectId, authoring:current, slice});
        // 从第一个改动镜头拼到多带的后一镜结束：之前沿用上一版，之后也沿用上一版
        const a = plan.startFrame / fps, b = slice.endFrame / fps, offset = slice.startFrame / fps, end = total / fps;
        const graph = [`[0:v]trim=0:${a},setpts=PTS-STARTPTS[v0]`, `[1:v]trim=${a - offset}:${b - offset},setpts=PTS-STARTPTS[v1]`, `[0:v]trim=${b}:${end},setpts=PTS-STARTPTS[v2]`,
          `[0:a]atrim=0:${a},asetpts=PTS-STARTPTS[a0]`, `[1:a]atrim=${a - offset}:${b - offset},asetpts=PTS-STARTPTS[a1]`, `[0:a]atrim=${b}:${end},asetpts=PTS-STARTPTS[a2]`,
          '[v0][a0][v1][a1][v2][a2]concat=n=3:v=1:a=1[v][a]'].join(';');
        ffmpeg(['-i', previous.clean, '-i', part.file, '-filter_complex', graph, '-map', '[v]', '-map', '[a]', '-r', String(fps), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', out], 'SPLICE_FAILED');
        const got = probe(out).duration, lead = (plan.startFrame - slice.startFrame) / fps;
        if (Math.abs(got - end) > 1.5 / fps) throw new Error(`拼完时长 ${got.toFixed(3)} 秒，应为 ${end.toFixed(3)} 秒`);
        // 前面多带的那一镜没改：切片渲的应该和上一版那一段一样
        if (lead > 0.2) {
          const cut = path.join(path.dirname(out), `.lead-${Date.now()}.mp4`);
          ffmpeg(['-ss', String(offset), '-t', String(lead), '-i', previous.clean, '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12', cut], 'LEAD_CUT_FAILED');
          const leadPart = path.join(path.dirname(out), `.lead-part-${Date.now()}.mp4`);
          ffmpeg(['-t', String(lead), '-i', part.file, '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12', leadPart], 'LEAD_CUT_FAILED');
          const q = psnr(cut, leadPart, 0, lead);
          fs.rmSync(cut, {force:true}); fs.rmSync(leadPart, {force:true});
          if (q != null && q < 30) throw new Error(`没改的那一镜两次渲染对不上（画质 ${q.toFixed(1)} dB）`);
          note = `没改的前一镜两次渲染比对 ${q == null ? '没量出' : `${q.toFixed(1)} dB`}`;
        }
        const changed = plan.changedItemIds.map(id => current.contentShots.find(c => c.itemId === id)?.shotId).filter(Boolean);
        return {mode:'只重渲改动镜头', 改动镜头:changed, 颜色提示:part.colorWarnings, 说明:`改了 ${changed.length} 镜，重渲第 ${slice.startFrame}–${slice.endFrame} 帧（前后各多带一镜），其余沿用之前渲好的${note ? `；${note}` : ''}`};
      } catch (error) {
        note = `只重渲改动镜头没成（${String(error.message).slice(0, 160)}），改为整片重渲`;
      } finally { part?.cleanup(); }
    } else note = '和之前那次比结构变了或改动太多（超过七成），整片重渲';
  }
  const full = await renderStaged({projectId, authoring:current});
  try { fs.copyFileSync(full.file, out); } finally { full.cleanup(); }
  return {mode:'整片', 改动镜头:null, 颜色提示:full.colorWarnings, 说明:note || '第一次渲染这个项目，整片渲'};
}

/** 配乐最后混：和 HyperFrames 一样从 0 秒循环、固定音量，和成片原有声音直接相加；画面原样拷过去。 */
export function addBgm({clean, merged, projectId, out}) {
  const bgm = merged.backgroundMusic;
  if (!bgm) { fs.copyFileSync(clean, out); return '没有配乐'; }
  const S = studio(), file = path.join(S.root, 'multi-shot-projects', projectId, 'assets', 'audio', path.basename(bgm.uri));
  if (!fs.existsSync(file)) throw new Error(`配乐文件不在：${file}`);
  const seconds = merged.timeline.totalFrames / merged.timeline.fps, gain = Number(process.env.PRODUCER_AUDIO_GAIN || 1);
  ffmpeg(['-i', clean, '-stream_loop', '-1', '-i', file, '-filter_complex',
    `[1:a]atrim=0:${seconds},asetpts=PTS-STARTPTS,volume=${bgm.volume * gain}[b];[0:a][b]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[a]`,
    '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-t', String(seconds), out], 'BGM_MIX_FAILED');
  return `配乐 ${path.basename(file)}，音量 ${bgm.volume}，最后混进去`;
}
