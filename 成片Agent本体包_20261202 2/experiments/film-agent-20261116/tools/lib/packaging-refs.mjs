// 包装逐镜参考（v2.7）：用 11/14 验证过的四层分类找案例里同类的镜头（docs/07-handoff/2026-11-14_1833_包装参考分类验证.md）。
// 数据在 cases.<案例>.packagingRefs 指的目录：taxonomy.json（词表）、work/features.json（119 镜代码量的包装特征）、
// labels/<镜>.json（模型标的表意权重、图文配合方式、每处字的用途和节拍）、样张库.json（挑过的样张和为什么典型）、frames/settled（排版完成那一帧）。
import fs from 'node:fs';
import path from 'node:path';
import {env, readJson, resolveFromRoot} from './env.mjs';

const cache = new Map();
export function packagingRefs(caseId) {
  if (cache.has(caseId)) return cache.get(caseId);
  const rel = env().cases?.[caseId]?.packagingRefs;
  if (!rel) return null;
  const dir = resolveFromRoot(rel), taxonomy = readJson(path.join(dir, 'taxonomy.json')), features = readJson(path.join(dir, 'work', 'features.json')) || [];
  const labels = Object.fromEntries(fs.readdirSync(path.join(dir, 'labels')).filter(f => f.endsWith('.json')).map(f => [path.basename(f, '.json'), readJson(path.join(dir, 'labels', f))]));
  const library = readJson(path.join(dir, '样张库.json')) || {groups:[]}, samples = {};
  for (const g of library.groups || []) for (const s of g.samples || []) samples[s.shot] = {...s, group:`${g.modeLabel} × ${g.useLabel}`};
  const values = layer => Object.fromEntries((taxonomy?.layers?.[layer]?.values || []).map(v => [v.id, v.label]));
  const value = {dir, taxonomy, byShot:Object.fromEntries(features.map(f => [f.id, f])), labels, samples, modes:values('textPictureMode'), roles:values('visualRole'), uses:values('textUse'), beats:values('priority'),
    frame:id => { const f = path.join(dir, 'frames', 'settled', `${id}.jpg`); return fs.existsSync(f) ? f : null; }};
  cache.set(caseId, value);
  return value;
}

/** 按图文配合方式召回案例同类镜头：同一种配合方式、有字的镜头；优先给的案例段，其次样张库里挑过的，再看表意权重对不对得上。 */
export function recallRefs(refs, {mode, visualRole = null, paragraphs = [], limit = 4}) {
  let pool = Object.values(refs.byShot).filter(f => f.hasText && f.mode === mode), note = null;
  if (!pool.length && mode === 'action-closeup') { pool = Object.values(refs.byShot).filter(f => f.hasText && f.mode === 'backdrop'); note = '案例里动作特写有字的镜头太少，按分类验证的建议并到“画面当底”召回'; }
  const score = f => (paragraphs.includes(f.paragraph) ? 4 : 0) + (refs.samples[f.id] ? 2 : 0) + (visualRole && f.visualRole === visualRole ? 1 : 0) + (refs.frame(f.id) ? 0.5 : 0);
  return {note, picks:pool.sort((a, b) => score(b) - score(a) || a.start - b.start).slice(0, Math.max(1, Math.min(8, limit)))};
}
