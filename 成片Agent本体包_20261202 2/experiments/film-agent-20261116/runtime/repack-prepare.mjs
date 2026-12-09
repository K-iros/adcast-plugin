// 只跑后面几步时的准备（编排器的固定步骤，不是 Agent 的决定）：任务单给了 existingProject，就把那个 3050 项目复制成新项目，原项目和原成片不动；
// 再把新项目的镜头、逐字时间、每镜画面、上一版包装的统计写进本片状态，包装工具、看画面工具直接能用；
// 总纲第 1 版按原片的蓝图逐字段转写（版本 1，写明来源），Agent 需要就改、存新版。
// 复制：项目目录和每个子镜头目录整份复制，文本文件里的项目编号换成新编号，视频图片音频用硬链接（不多占空间，原文件不改）。
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {asText} from '../tools/lib/outline-blocks.mjs';

const TEXT = /\.(json|jsonl|md|txt|log|html|csv|js|mjs|css)$/iu;
const SKIP = new Set(['render-bundle', 'renders', 'render-jobs', 'exports']);
const readJson = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const writeJson = (file, value) => { fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, `${JSON.stringify(value, null, 1)}\n`); };
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

function copyTree(src, dst, from, to) {
  const pattern = new RegExp(`${escape(from)}(?!-[A-Za-z0-9]|[A-Za-z0-9])`, 'gu'); // 换掉本项目编号（含 <编号>__shot_001），不碰 <编号>-a 这类别的项目
  let files = 0, linked = 0;
  const walk = (a, b) => {
    fs.mkdirSync(b, {recursive:true});
    for (const entry of fs.readdirSync(a, {withFileTypes:true})) {
      if (SKIP.has(entry.name)) continue;
      const x = path.join(a, entry.name), y = path.join(b, entry.name.replace(pattern, to));
      if (entry.isDirectory()) walk(x, y);
      else if (entry.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(x), y);
      else if (TEXT.test(entry.name)) { fs.writeFileSync(y, fs.readFileSync(x, 'utf8').replace(pattern, to)); files += 1; }
      else { try { fs.linkSync(x, y); linked += 1; } catch { fs.copyFileSync(x, y); files += 1; } }
    }
  };
  walk(src, dst);
  return {files, linked};
}

export async function prepare({task, runDir, env, root}) {
  const film = task.existingProject || task.film;
  const studioRoot = path.resolve(root, env.studio.root), source = film.project;
  const stamp = new Date(Date.now() + 8 * 3600_000).toISOString().replace(/[^0-9]/gu, '').slice(4, 12); // 月日时分
  const copy = `${source}-pkg${stamp}`.slice(0, 63);
  const srcDir = path.join(studioRoot, 'multi-shot-projects', source), dstDir = path.join(studioRoot, 'multi-shot-projects', copy);
  const state = path.join(runDir, 'state');
  if (fs.existsSync(path.join(state, 'film-info.json'))) return readJson(path.join(state, 'film-info.json'));
  if (fs.existsSync(dstDir)) throw new Error(`新项目 ${copy} 已经存在`);
  const manifest = readJson(path.join(srcDir, 'project-manifest.json'));
  const stats = copyTree(srcDir, dstDir, source, copy);
  for (const child of manifest.childRuns) {
    const s = copyTree(path.join(studioRoot, 'runs', child.runId), path.join(studioRoot, 'runs', child.runId.replace(source, copy)), source, copy);
    stats.files += s.files; stats.linked += s.linked;
  }
  const input = readJson(path.join(dstDir, '00-input.json'));
  writeJson(path.join(dstDir, '00-input.json'), {...input, displayName:`${input.displayName}（包装重做 ${path.basename(runDir)}）`});
  const copiedManifest = readJson(path.join(dstDir, 'project-manifest.json'));

  // 本片状态：镜头（段号照项目第一层）、逐字时间、每镜画面（背景素材）、上一版包装
  const layer1 = readJson(path.join(dstDir, 'outputs', '01-shot-plan.json'));
  const paragraphOf = new Map();
  (layer1?.镜头段落 || []).forEach((p, i) => p.最小分镜.forEach(s => paragraphOf.set(s.分镜ID, i + 1)));
  const merged = readJson(path.join(dstDir, 'runtime', 'authoring.multi-shot.v1.json'));
  const shots = merged.contentShots.map(c => ({id:c.shotId, paragraph:paragraphOf.get(c.shotId) || 1, text:c.asrText, startFrame:c.startFrame, endFrame:c.endFrame, frames:c.endFrame - c.startFrame, seconds:+((c.endFrame - c.startFrame) / 30).toFixed(2), runId:c.runId}));
  writeJson(path.join(state, 'shots.json'), {fps:30, totalFrames:merged.timeline.totalFrames, seconds:+(merged.timeline.totalFrames / 30).toFixed(2), shots, from:copy});
  for (const c of merged.contentShots) {
    const runDir2 = path.join(studioRoot, 'runs', c.runId);
    writeJson(path.join(state, 'alignment', `${c.shotId}.json`), readJson(path.join(runDir2, 'character-frames.json')));
    const asset = String(c.authoring.background.assetId || '').replace(/^generated:/u, '');
    const file = [path.join(runDir2, 'assets', 'generated-images', asset), path.join(studioRoot, 'assets', 'generated-images', asset)].find(f => fs.existsSync(f));
    writeJson(path.join(state, 'visuals', `${c.shotId}.json`), {shotId:c.shotId, kind:'existing', file, source:file, name:asset, start:0, fit:'cover', why:'原片画面，沿用不改'});
  }
  // 上一版包装：每镜的字、贴纸、音效，和每段覆盖率（3050 measureKeyText 同一量法）
  const {measureKeyText} = await import(pathToFileURL(path.join(studioRoot, 'pipeline-studio/lib/case-packaging.mjs')).href);
  const blueprint = readJson(path.resolve(root, film.blueprint));
  const old = {};
  for (const s of shots) {
    const a = merged.contentShots.find(c => c.shotId === s.id).authoring, texts = a.elements.filter(e => e.type === 'text');
    const row = old[s.paragraph] ||= {段:s.paragraph, 镜头:0, 有字镜头:0, 处:0, 贴纸:0, 带音效:0, 口播字:0, 被大字覆盖:0, 贴纸镜头:[]};
    const cover = measureKeyText(s.text, texts.map(e => e.text));
    row.镜头 += 1; row.有字镜头 += texts.length ? 1 : 0; row.处 += texts.length; row.口播字 += cover.spokenChars; row.被大字覆盖 += cover.matchedChars;
    const stickers = a.elements.filter(e => e.type === 'sticker'); row.贴纸 += stickers.length; if (stickers.length) row.贴纸镜头.push(s.id);
    row.带音效 += a.elements.filter(e => e.soundEffectId).length;
  }
  const oldRows = Object.values(old).map(r => ({...r, 覆盖率:r.口播字 ? +(r.被大字覆盖 / r.口播字).toFixed(2) : 0}));
  const all = oldRows.reduce((x, r) => ({字:x.字 + r.口播字, 盖:x.盖 + r.被大字覆盖}), {字:0, 盖:0});
  const info = {film:film.label, sourceProject:source, project:copy, originalFilm:film.file || film.film, copied:stats, at:new Date().toISOString(),
    paragraphs:(blueprint?.paragraphs || []).map(p => ({段:p.no, 作用:p.role, 对应案例段:p.caseParagraphs, 主旨:p.mainIdea})),
    上一版包装:{全片覆盖率:all.字 ? +(all.盖 / all.字).toFixed(2) : 0, 每段:oldRows, 说明:'覆盖率 = 被大字照抄的口播字 / 口播字（3050 measureKeyText）'}};
  writeJson(path.join(state, 'film-info.json'), info);
  writeOutlineFromBlueprint({blueprint, state, shots, source:film.blueprint});
  return info;
}

/** 已有项目蓝图的全片字段按块转写（逐字段照抄，不改写内容）：只认短版总纲（scriptOutline、pictureOutline），没有就空着（读的时候显示没写），
 *  不再拿说服路线、讲述、画面组合、切镜总则这些长的原字段拼（v2.9.19）。编排器直接写的第 1 版，不过 save_outline 的字数关口。 */
function blueprintFilm(f) {
  const t = v => asText(v);
  return {creativeStrategy:t(f.creativeStrategy), script:f.scriptOutline || '', pictureAndStoryboard:f.pictureOutline || '', packaging:t(f.packagingOutline), music:t(f.music?.text ?? ''), truthRules:[]};
}
/** 原片蓝图 → 总纲第 1 版（逐字段转写，不改写内容）。 */
export function writeOutlineFromBlueprint({blueprint, state, shots, source}) {
  if (!blueprint) return;
  const join = list => (Array.isArray(list) ? list.map(x => (typeof x === 'string' ? x : x?.rule || x?.text || JSON.stringify(x))).join('；') : String(list || ''));
  const f = blueprint.film || {}, po = f.packagingOutline || {};
  const outline = {version:1, at:new Date().toISOString(), why:'编排器按已有项目的蓝图转写，没改内容', source, by:'编排器',
    film:blueprintFilm(f),
    paragraphs:(blueprint.paragraphs || []).map(p => {
      const pl = p.pictureLogic || {}, ps = p.packagingStrategy || {}, ss = p.scriptStrategy || {};
      // 只转写方向，不带已有项目的处数、贴纸数这类统计
      return {no:p.no, role:p.role, mainIdea:join(p.mainIdea), caseParagraphs:p.caseParagraphs || [], facts:(ss.facts || []).map(x => (typeof x === 'string' ? x : x.id)).filter(Boolean),
        script:join(ss.caseHow), visuals:[p.style?.text || pl.style || '', pl.content].filter(Boolean).join('；'), packaging:[ps.note, join(ps.caseHow)].filter(Boolean).join('；')};
    })};
  const paraNos = new Set(shots.map(s => s.paragraph));
  if (paraNos.size !== outline.paragraphs.length) outline.note = `注意：镜头分在 ${paraNos.size} 段，蓝图有 ${outline.paragraphs.length} 段`;
  writeJson(path.join(state, 'docs', 'outline.json'), outline);
  fs.appendFileSync(path.join(state, 'outline.jsonl'), JSON.stringify({at:outline.at, agent:'编排器', version:1, why:outline.why, paragraphs:outline.paragraphs.length}) + '\n');
}
