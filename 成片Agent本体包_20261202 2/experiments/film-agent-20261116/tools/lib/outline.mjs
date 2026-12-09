// 总纲（全片策略）的版本和过期判断（纯代码）。
// 总纲每存一次升一个版本，旧版留在 state/docs/versions/outline.vN.json。脚本、切镜、分镜、包装存的时候记下当时依据的总纲版本；
// 总纲改版后，某个产物依据的旧版和现在比，它所在那一段的内容变了，就算过期（只看段，不看全片字段之外的改动）。
import fs from 'node:fs';
import path from 'node:path';
import {stateFile, readJson, readState, writeJson, appendLog} from './env.mjs';

export const OUTLINE_FILE = 'docs/outline.json';
export const currentOutline = () => readJson(stateFile(OUTLINE_FILE));
export const outlineVersion = () => currentOutline()?.version || 0;
/** 代码按脚本同步总纲时记的 by（v2.9.34）：这种版本不经导演，交付关口第 0 步按导演最后一次自己存的那版（directorAt）算。 */
export const SYNC_BY = '代码按脚本同步';
/** 存一版总纲：旧版留在 versions/，每版记 by 和 directorAt（导演最后一次自己存的时间）。 */
export function writeOutlineVersion({film, paragraphs, why, by}) {
  const file = stateFile(OUTLINE_FILE), old = currentOutline();
  if (old) { fs.mkdirSync(path.join(path.dirname(file), 'versions'), {recursive:true}); writeJson(path.join(path.dirname(file), 'versions', `outline.v${old.version}.json`), old); }
  const at = new Date().toISOString();
  const next = {version:(old?.version || 0) + 1, at, why, by, directorAt:by === SYNC_BY ? (old?.directorAt || old?.at || at) : at, film, paragraphs};
  writeJson(file, next);
  appendLog('outline.jsonl', {version:next.version, why, paragraphs:paragraphs.length, by});
  return next;
}
export function outlineAt(version) {
  const now = currentOutline();
  if (!now || !version) return null;
  if (version === now.version) return now;
  return readJson(stateFile('docs', 'versions', `outline.v${version}.json`));
}
const para = (outline, no) => (outline?.paragraphs || []).find(p => Number(p.no) === Number(no)) || null;
/** 从 version 到现在，哪几段改过（段内容、全片字段改了也算所有段改过）。 */
export function changedParagraphs(version) {
  const now = currentOutline(), then = outlineAt(version);
  if (!now || !then || then.version === now.version) return new Set();
  const all = new Set([...(now.paragraphs || []), ...(then.paragraphs || [])].map(p => Number(p.no)));
  if (JSON.stringify(now.film) !== JSON.stringify(then.film)) return all;
  return new Set([...all].filter(no => JSON.stringify(para(now, no)) !== JSON.stringify(para(then, no))));
}
/** 过期清单：脚本（按段）、切镜（按段）、分镜（按镜）、包装（按镜）里依据旧版且所在段改过的。 */
export function staleProducts() {
  const now = outlineVersion();
  if (!now) return [];
  const out = [];
  const script = readState('script.json');
  if (script?.outlineVersion && script.outlineVersion < now) { const ch = changedParagraphs(script.outlineVersion); if (ch.size) out.push({产物:'脚本', 依据:script.outlineVersion, 过期的段:[...ch]}); }
  const shots = readState('shots.json');
  if (shots?.outlineVersion && shots.outlineVersion < now) { const ch = changedParagraphs(shots.outlineVersion); const hit = (shots.shots || []).filter(s => ch.has(Number(s.paragraph))).map(s => s.id); if (hit.length) out.push({产物:'切镜', 依据:shots.outlineVersion, 过期的镜:hit}); }
  const paraOf = new Map((shots?.shots || []).map(s => [s.id, Number(s.paragraph)]));
  const sb = readJson(stateFile('docs/storyboard.json'));
  const sbStale = Object.values(sb?.shots || {}).filter(r => r.outlineVersion && r.outlineVersion < now && changedParagraphs(r.outlineVersion).has(paraOf.get(r.shotId))).map(r => r.shotId);
  if (sbStale.length) out.push({产物:'分镜', 过期的镜:sbStale});
  const dir = stateFile('packaging');
  const pkStale = fs.existsSync(dir) ? fs.readdirSync(dir).map(f => readJson(path.join(dir, f))).filter(p => p?.outlineVersion && p.outlineVersion < now && changedParagraphs(p.outlineVersion).has(paraOf.get(p.shotId))).map(p => p.shotId) : [];
  if (pkStale.length) out.push({产物:'包装', 过期的镜:pkStale});
  return out;
}

/** 存总纲前的代码检查（只查结构，不判写得好不好）：段号从 1 连续、对应的案例段存在、事实编号在产品资料里、画面题材组合写了且占比加起来约 1、合成方向写了。事实分到哪几段要靠理解，不由代码拦。 */
export function outlineProblems(outline, {factIds, caseParagraphIds}) {
  const problems = [];
  if (!outline || typeof outline !== 'object') return ['总纲要是一个对象：{film:{...}, paragraphs:[...]}'];
  const paras = outline.paragraphs;
  if (!Array.isArray(paras) || !paras.length) return ['paragraphs 是空的：总纲要写到每段'];
  paras.forEach((p, i) => {
    if (Number(p.no) !== i + 1) problems.push(`段号要从 1 起按顺序：第 ${i + 1} 个写成了 ${p.no}`);
    problems.push(...paragraphProblems(p, {factIds, caseParagraphIds}));
  });
  return problems;
}
/** 一段的检查（整份存和分块存同一套，v2.9.51 抽出来）：对应案例段、事实编号、合成方向、画面题材组合。 */
export function paragraphProblems(p, {factIds, caseParagraphIds}) {
  const problems = [];
  {
    const refs = Array.isArray(p.caseParagraphs) ? p.caseParagraphs : [];
    if (!refs.length) problems.push(`第 ${p.no} 段没写对应案例哪几段（caseParagraphs）`);
    for (const id of refs) if (caseParagraphIds && !caseParagraphIds.has(id)) problems.push(`第 ${p.no} 段对应的案例段 ${id} 不存在`);
    for (const f of p.facts || []) if (factIds && !factIds.has(String(f))) problems.push(`第 ${p.no} 段的事实 ${f} 不在产品资料里（有：${[...factIds].join('、')}）`);
    // 合成方向（v2.8 第三轮）：写了就行，内容由 Agent 照案例对应段的合成统计写
    if (!String(p.compositionDirection || '').trim()) problems.push(`第 ${p.no} 段没写合成方向（compositionDirection：底用什么、换底多快、表情包和大字多密）`);
    // 画面题材组合（v2.8）：只查结构——写了、每项有题材名和 0–1 的占比、加起来约等于 1
    const mix = Array.isArray(p.visualMix) ? p.visualMix : [];
    if (!mix.length) problems.push(`第 ${p.no} 段没写画面题材组合（visualMix：哪几类画面、各占多少）`);
    else {
      if (mix.some(m => !String(m?.genre || '').trim() || !(Number(m?.share) > 0 && Number(m.share) <= 1))) problems.push(`第 ${p.no} 段的 visualMix 每项要有 genre 和 0–1 之间的 share`);
      const sum = mix.reduce((a, m) => a + (Number(m?.share) || 0), 0);
      if (sum < 0.8 || sum > 1.2) problems.push(`第 ${p.no} 段的 visualMix 占比加起来是 ${+sum.toFixed(2)}，要约等于 1`);
    }
  }
  return problems;
}
