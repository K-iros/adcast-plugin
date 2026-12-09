// 子 Agent 开工一次给全（v2.9.28）：开工前代码先替它把这段每个子 Agent 都要调的那几样调好，结果放进任务、截图当附图一起交给它，
// 不用开工后再一样样来回调（每来回一次都要重读一遍带图的上下文）。工具照常调同一套工具服务（scripts/mcp-call.mjs），结果和它自己调的一样。
// 同一时间最多 MAX_CALLS 个这种预调用（几个子 Agent 同时开工时不把机器挤满）。
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {packagingRefs} from './packaging-refs.mjs';

const MAX_CALLS = 6;
// 每样预取的结果最多放多少字（一样工具的结果一般几千字；太长的截断，要看全文自己再调）
const MAX_BLOCK = 12000;
const clip = body => (body.length > MAX_BLOCK ? `${body.slice(0, MAX_BLOCK)}\n……（太长截断了，要看全文再调一次）` : body);
let running = 0; const waiting = [];
const slot = () => new Promise(res => { if (running < MAX_CALLS) { running += 1; res(); } else waiting.push(res); });
const free = () => { running -= 1; const next = waiting.shift(); if (next) { running += 1; next(); } };

/** 调一次工具：返回 {text, images:[本地文件]}；出错返回 {error}。 */
export async function callTool({root, envFile, filmDir, file, tool, args = {}, saveDir}) {
  fs.mkdirSync(saveDir, {recursive:true});
  await slot();
  try {
    return await new Promise(resolve => {
      const {AGENT_EXPOSE, ...base} = process.env;  // 不继承调用方工具服务的开放限定（不然预取的工具一个都不开放）
      const child = spawn(process.execPath, [path.join(root, 'scripts', 'mcp-call.mjs'), `tools/${file}.mjs`, tool, JSON.stringify(args), '--save', saveDir], {cwd:root,
        env:{...base, AGENT_ENV_FILE:envFile, AGENT_RUN_DIR:filmDir, AGENT_FILM_DIR:filmDir, AGENT_CALLS_FILE:path.join(saveDir, 'kickoff-calls.jsonl'), AGENT_NAME:'开工预取'}});
      let out = '', err = '';
      const timer = setTimeout(() => { try { child.kill(); } catch {} }, 120_000);
      child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
      child.on('close', code => {
        clearTimeout(timer);
        const images = fs.existsSync(saveDir) ? fs.readdirSync(saveDir).filter(f => f.startsWith(`${tool}-`) && /\.(jpe?g|png|webp)$/iu.test(f)).map(f => path.join(saveDir, f)) : [];
        const text = out.split('\n').filter(l => !/^\[图片 /u.test(l)).join('\n').trim();
        resolve(code === 0 && text && !/^出错/u.test(text) ? {text, images} : {error:(text || err).trim().split('\n').slice(-2).join(' ').slice(0, 200)});
      });
    });
  } finally { free(); }
}

/** 导演的文档按段写了小标题（含“第 N 段”）的，只留开头的通用部分和本段那一节；没有按段分就整篇照给。 */
export function ownSection(text, paragraph) {
  const lines = String(text || '').split('\n'), heads = lines.map((l, i) => (/^#{1,6}\s/u.test(l) ? {i, level:l.match(/^#+/u)[0].length, no:Number(l.match(/第\s*(\d+)\s*段/u)?.[1]) || null} : null)).filter(Boolean);
  const paraHeads = heads.filter(h => h.no);
  if (paraHeads.length < 2) return text;
  const level = paraHeads[0].level, first = paraHeads[0].i, mine = paraHeads.find(h => h.no === Number(paragraph));
  const intro = lines.slice(0, first).join('\n').trim();
  if (!mine) return intro;
  const next = heads.find(h => h.i > mine.i && h.level <= level);
  return [intro, lines.slice(mine.i, next ? next.i : lines.length).join('\n').trim(), `（其余各段的策略见本片文档 packaging-strategy，在本片 state/docs/ 下，直接读文件）`].filter(Boolean).join('\n\n');
}

// 案例参考镜头按“图文配合方式”召回（case_packaging_refs 的必填参数 mode），配合方式是案例每一镜标好的。
// 预取案例对应段里有字镜头最常见的几种（表意权重和本段分镜对得上的多算一份）；一段通常一两种为主，多了预取慢、材料也太长。
const MODES_MAX = 2;
/** 本段要预取哪几种配合方式：案例对应段里有字的镜头按配合方式数，权重和本段分镜一样的算两份；对应段没有有字镜头就按全片数。 */
export function refModes(refs, caseParagraphs = [], weights = []) {
  const all = Object.values(refs?.byShot || {}).filter(f => f.hasText && f.mode);
  const own = all.filter(f => caseParagraphs.includes(f.paragraph)), pool = own.length ? own : all, count = new Map();
  for (const f of pool) count.set(f.mode, (count.get(f.mode) || 0) + (weights.includes(f.visualRole) ? 2 : 1));
  return [...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, MODES_MAX).map(([mode]) => mode);
}

/** 包装师开工带上的：包装说明、导演的包装策略、这段的分镜、画面元素落实情况、案例对应段的包装和样张、按表意权重的案例参考镜头、这段每镜一张画面截图。 */
export async function packagingKickoff({root, envFile, filmDir, paragraph, saveDir}) {
  const read = f => { try { return JSON.parse(fs.readFileSync(path.join(filmDir, 'state', f), 'utf8')); } catch { return null; } };
  const shots = (read('shots.json')?.shots || []).filter(s => Number(s.paragraph) === Number(paragraph)).map(s => s.id);
  const para = (read('docs/outline.json')?.paragraphs || []).find(p => Number(p.no) === Number(paragraph));
  const sb = read('docs/storyboard.json')?.shots || {};
  const weights = [...new Set(shots.map(id => sb[id]?.plan?.weight).filter(Boolean))];
  if (!shots.length) return {text:'', images:[]};
  // v2.9.35：以前只传了 visual_role，缺必填的 mode，这一样一直没预取成
  const caseId = (() => { try { return JSON.parse(fs.readFileSync(path.join(filmDir, 'task.json'), 'utf8'))?.task?.caseId; } catch { return null; } })();
  let refs = null; try { refs = caseId ? packagingRefs(caseId) : null; } catch {}
  const modes = refModes(refs, para?.caseParagraphs || [], weights);
  fs.mkdirSync(saveDir, {recursive:true});
  const jobs = [
    ['包装说明（资料地图里的包装说明）', 'packaging', 'packaging_guide', {}],
    ['导演的包装策略（本片文档 packaging-strategy）', 'workspace', 'read_doc', {name:'packaging-strategy'}],
    ['这段的分镜（workspace.read（what=storyboard））', 'workspace', 'read_storyboard', {shot_ids:shots}],
    ['这段画面元素落实情况（workspace.read（what=assembly））', 'look', 'assembly_of', {shot_ids:shots}],
    ...(para?.caseParagraphs || []).map(id => [`案例 ${id} 段的包装（case.read（what=packaging））`, 'case', 'case_packaging', {paragraph_id:id, samples:4}]),
    ...modes.map(m => [`案例参考镜头：${refs?.modes?.[m] || m}（case.read（what=packaging_refs））`, 'case', 'case_packaging_refs', {mode:m, ...(weights[0] ? {visual_role:weights[0]} : {}), case_paragraphs:para?.caseParagraphs || [], limit:4}]),
    ['这段每镜画面（look.look（source=shots），截图在附图里）', 'look', 'look_shots', {shot_ids:shots, frames:1, packaging:false, sheet:true}],
  ];
  const results = await Promise.all(jobs.map(([label, file, tool, args], i) => callTool({root, envFile, filmDir, file, tool, args, saveDir:path.join(saveDir, String(i))}).then(r => ({label, tool, ...r}))));
  const got = results.filter(r => !r.error), missed = results.filter(r => r.error);
  const text = [`## 开工已经替你调好的（这些不用再调；要看别的、或者改完再看，照常调工具）`, '',
    ...got.map(r => { const body = r.tool === 'read_doc' ? ownSection(r.text, paragraph) : r.text; return `### ${r.label}\n\n${clip(body)}`; }),
    ...(missed.length ? ['', `没预取成的（要用就自己调）：${missed.map(r => `${r.tool}（${r.error}）`).join('；')}`] : [])].join('\n\n');
  return {text, images:got.flatMap(r => r.images)};
}
