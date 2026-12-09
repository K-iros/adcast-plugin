// 案例合成拆解（通用脚本，新案例入库也跑这一遍）：代码填能定的，本机 Codex 按段看截图条补画面那一半，代码核对，不过的带着问题重拆（最多 2 次）。
//   node scripts/case-composition.mjs <案例编号> [--shots s001,s002] [--concurrency 4]
// 产物：case-library/<案例>/composition.json（带版本）；截图条在 case-library/<案例>/composition-work/strips（案例工具要读）。
// v2.9.46：每次调用的输入输出、旧版本、构建报告（核对问题、备注、合并了哪些碎片、去掉了哪些镜边溢入、大字识别核对）放 .runtime/case-composition/<案例>/，不写回案例目录；
//   composition.json 不再写没人读的 method、thresholds 和每镜的 checks。
//   开拆前先把和口播对不上的大字（疑似识别错）交给本机 Codex 看截图确认（对 / 改 / 没有），结论存在 .runtime 里，下次不再问。
// 只给 --shots 时只重拆这几镜所在的段里的这几镜，其余镜头沿用上一版。
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {ROOT, env, readJson, writeJson, codexBrain} from '../tools/lib/env.mjs';
import {contactSheet} from '../tools/lib/media.mjs';
import {DEVICES, WEIGHTS} from '../tools/lib/composition.mjs';
import {codeFill, keyTextFlagsOf, mergeShot, CUT_WHAT, SCHEMA_VERSION} from '../tools/lib/case-composition.mjs';

const arg = name => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : null; };
const caseId = process.argv[2];
if (!caseId || caseId.startsWith('--')) { console.error('用法：node scripts/case-composition.mjs <案例编号> [--shots 镜头,镜头] [--concurrency 4]'); process.exit(1); }
const only = arg('shots') ? new Set(arg('shots').split(',').map(s => s.trim()).filter(Boolean)) : null;
const CONCURRENCY = Number(arg('concurrency')) || 4, MAX_RETRIES = 2, STRIP_STEP = 0.25, STRIP_MAX = 16, STRIP_WIDTH = 220, MODEL_TIMEOUT_MS = 25 * 60_000;
const started = Date.now();

const RT = path.join(ROOT, '.runtime', 'case-composition', caseId), STAMP = new Date().toISOString().replace(/[:.]/gu, '-');
fs.mkdirSync(RT, {recursive:true});
const brain = await import(pathToFileURL(path.join(ROOT, codexBrain().adapter)).href);
const pre = keyTextFlagsOf(caseId);
const frameFile = t => path.join(pre.S.frames, `f${String(Math.max(1, Math.round(t * 10) + 1)).padStart(5, '0')}.jpg`);

// ---- 大字识别核对（v2.9.46）：和同一时刻的口播对不上的大字，模型看这处字在屏开头、中间、结尾三帧截图确认 ----
const TEXT_INSTRUCTIONS = `下面每处“大字”是代码从短视频广告原片里逐格读出来的后期叠加大字（不含底部字幕、水印、素材本身自带的字），但和同一时刻的口播对不上，可能读错了。
每处给了这处字在屏的开头、中间、结尾三帧截图（按顺序，一处一张图），还列了同一时刻已经单独记下的别处大字。对每处交：verdict 选一个——
对（画面上有这处后期大字，就是这几个字）/ 改（画面上有这处大字，是一处单独的字，但字和读出来的不一样，text 写画面上实际的字，只写这一处）/
没有（这个时间画面上没有这处后期大字：比如其实是已经单独记下的别处大字读错了、只读到半截、读重了，或者是素材自带的字、字幕，或者根本没有）；
text 在“对”时照抄读出来的字，“没有”时留空。只照截图写，不猜；不要把已经单独记下的别处大字写进 text。`;
// 问法改了就重问（缓存里存着问法的版本）
const TEXT_CHECK_VERSION = 2;
const TEXT_SCHEMA = {type:'object', additionalProperties:false, required:['checks'], properties:{checks:{type:'array', items:{type:'object', additionalProperties:false, required:['key', 'verdict', 'text'],
  properties:{key:{type:'string'}, verdict:{type:'string', enum:['对', '改', '没有']}, text:{type:'string'}}}}}};
const checksFile = path.join(RT, 'text-checks.json'), textChecks = readJson(checksFile) || {};
const todo = pre.flags.filter(f => textChecks[f.key]?.v !== TEXT_CHECK_VERSION);
for (let i = 0; i < todo.length; i += 6) {
  const batch = todo.slice(i, i + 6), runDir = path.join(RT, 'runs', `text-check-${i / 6 + 1}-${STAMP}`);
  fs.mkdirSync(runDir, {recursive:true});
  const images = batch.map((f, j) => contactSheet([f.start + 0.15, (f.start + f.end) / 2, Math.max(f.start + 0.15, f.end - 0.15)].map(t => ({file:frameFile(t), label:`${t.toFixed(1)}s`})).filter(x => fs.existsSync(x.file)),
    path.join(runDir, `text-${j + 1}.jpg`), {cols:3, width:360, title:`第 ${j + 1} 处：读成「${f.text}」 ${f.start}–${f.end}s`}));
  const prompt = `${batch.map((f, j) => `第 ${j + 1} 处（第 ${j + 1} 张图）key=${f.key}：读成「${f.text}」，${f.start}–${f.end} 秒；同一时刻已经单独记下的别处大字：${(f.同时在屏的别处大字 || []).map(x => `「${x}」`).join('、') || '没有'}；同一时刻前后的口播：${f.口播}`).join('\n')}`;
  const r = await brain.run({brain:{...codexBrain(), reasoningSummary:'none'}, effort:'low', instructions:TEXT_INSTRUCTIONS, prompt, servers:[], schema:TEXT_SCHEMA, runDir, timeoutMs:MODEL_TIMEOUT_MS, images});
  for (const c of r.result?.checks || []) if (batch.some(f => f.key === c.key)) textChecks[c.key] = {verdict:c.verdict, text:c.text, v:TEXT_CHECK_VERSION, at:new Date().toISOString()};
  fs.writeFileSync(checksFile, JSON.stringify(textChecks, null, 1));
}

const {S, v, shots, genres, textFlags, merged, spills} = codeFill(caseId, {textChecks});
const sfxItems = readJson(S.sfx)?.items || [];

/** 一镜的截图条：每秒约 4 帧，标秒。 */
function strip(s) {
  const out = path.join(S.work, 'strips', `${s.shotId}.jpg`);
  if (fs.existsSync(out)) return out;
  let times = []; for (let t = s.start + STRIP_STEP / 2; t < s.end; t += STRIP_STEP) times.push(t);
  if (times.length < 2) times = [s.start + 0.05, Math.max(s.start + 0.06, s.end - 0.05)];
  if (times.length > STRIP_MAX) times = Array.from({length:STRIP_MAX}, (_, i) => s.start + (s.end - s.start) * (i + 0.5) / STRIP_MAX);
  const images = times.map(t => ({file:frameFile(t), label:`${t.toFixed(2)}s`})).filter(x => fs.existsSync(x.file));
  return contactSheet(images, out, {cols:Math.min(8, images.length), width:STRIP_WIDTH, title:`${s.shotId}  ${s.start}–${s.end}s  「${s.asr}」`});
}

const INSTRUCTIONS = `你在拆一条短视频广告案例的“镜头合成”。一镜画面是一次合成：画面原子（视频、图片、纯色底）和包装原子（大字、表情包）按口播的时间叠在一张画布上。
代码已经量好、填好了这些，不能改：每镜的画面段（种类由代码判：视频 / 图片（基本不动，可以轻推拉）/ 纯色底）、镜头内的画面切点、大字和表情包（内容、出现时间、框）、表意权重。
你看每镜的截图条（每格标了秒数），补画面那一半，每镜交这几项：
1. cuts：镜头内每个切点（代码给的，一个不漏，second 照抄）标 what：换底（整屏换成另一个画面）/ 叠层出现（底没换，上面出现一块画面）/ 叠层消失 / 不是换画面（只是大字、表情包变化或镜头运动）。
2. bases：这一镜的底，按出现时间排。第一个底 from = 镜头起点秒；后面每个底的 from 必须是一个标了“换底”的切点秒。底的个数 = 1 + 换底次数。每个底写 genre（画面题材大类，用给的那套叫法；都不像就照实写）、content（画的是什么：场景、人物、动作）、position（主画面构图：主体在哪、景别、留白）、role（这个底起什么作用，一句话）。
3. overlays：叠在底上的画面（视频或图片，不含大字和表情包）：kind、genre、content、position、box（0–1000 的 x、y、w、h，看截图估）、from、to（秒，在镜头起止里）、role。没有就给空数组。
4. roles：代码填的每个大字、表情包（按 id）写一句作用。
5. effect：这一镜在画面上达成了什么效果（一句话，观众看到什么、感受到什么）；device：让人看懂的那一招，${DEVICES.join(' / ')} 选一个。
只照截图写，不猜；看不清的照看到的写。`;
const n = {type:'number'}, s = {type:'string'};
const obj = (props, req = Object.keys(props)) => ({type:'object', additionalProperties:false, required:req, properties:props});
const SCHEMA = obj({shots:{type:'array', items:obj({shotId:s, effect:s, device:{type:'string', enum:DEVICES},
  cuts:{type:'array', items:obj({second:n, what:{type:'string', enum:CUT_WHAT}})},
  bases:{type:'array', items:obj({from:n, genre:s, content:s, position:s, role:s})},
  overlays:{type:'array', items:obj({kind:{type:'string', enum:['视频', '图片']}, genre:s, content:s, position:s, box:obj({x:n, y:n, w:n, h:n}), from:n, to:n, role:s})},
  roles:{type:'array', items:obj({id:s, role:s})}})}});

const view = x => ({镜头:x.shotId, 起止秒:[x.start, x.end], 口播:x.asr, 已有画面描述:x.described, 代码量的画面段:x.segments.map(g => ({从:g.from, 到:g.to, 种类:g.kind, ...(g.kind === '纯色底' ? {颜色:g.color} : {})})),
  镜头内切点:x.cuts.map(c => ({second:c.second, 切法:c.kind})), 代码填的元素:x.codeElements.map(e => ({id:e.id, 种类:e.kind, 内容:e.content, 从:e.from, 到:e.to, ...(e.box ? {框:e.box} : {}), ...(e.carried ? {说明:'上一镜就出来了，延续到这一镜'} : {})})),
  表意权重:`${WEIGHTS[x.weight] || x.weight}：${x.weightReason}`});

let calls = 0, retries = 0;
async function runParagraph(pid, ids, attempt = 0, feedback = null) {
  const list = ids.map(id => shots[id]), runDir = path.join(RT, 'runs', `${pid}-${attempt}-${STAMP}`);
  const images = list.map(strip);
  const prompt = [`案例画面题材的叫法（genre 用这些）：${genres.join('、')}`, `截图条按顺序：${list.map((x, i) => `第 ${i + 1} 张是 ${x.shotId}`).join('，')}。`,
    ...(feedback ? [`上次这几镜没过代码核对，照下面的问题改好重交：\n${feedback}`] : []), JSON.stringify(list.map(view), null, 1)].join('\n\n');
  calls += 1;
  const r = await brain.run({brain:{...codexBrain(), reasoningSummary:'none'}, effort:'medium', instructions:INSTRUCTIONS, prompt, servers:[], schema:SCHEMA, runDir, timeoutMs:MODEL_TIMEOUT_MS, images});
  const got = new Map((r.result?.shots || []).map(x => [x.shotId, x])), out = {}, failed = [];
  for (const x of list) {
    const m = mergeShot(x, got.get(x.shotId), sfxItems.filter(it => it.秒 >= x.start - 0.05 && it.秒 < x.end));
    if (r.failed && !got.size) m.problems.push(`模型调用没成：${r.failed}`);
    out[x.shotId] = {...m, attempts:attempt + 1};
    if (m.problems.length) failed.push(x.shotId);
  }
  if (failed.length && attempt < MAX_RETRIES) {
    retries += 1;
    const again = await runParagraph(pid, failed, attempt + 1, failed.map(id => `${id}：${out[id].problems.join('；')}`).join('\n'));
    Object.assign(out, again);
  }
  return out;
}

async function pool(items, size, fn) { const res = []; let i = 0; await Promise.all(Array.from({length:Math.min(size, items.length)}, async () => { while (i < items.length) { const k = i; i += 1; res[k] = await fn(items[k]); } })); return res; }

const paragraphs = [...new Set(v.shots.map(x => x.paragraph))].map(pid => ({pid, ids:v.shots.filter(x => x.paragraph === pid && (!only || only.has(x.id))).map(x => x.id)})).filter(p => p.ids.length);
console.error(`案例 ${caseId}：${paragraphs.reduce((a, p) => a + p.ids.length, 0)} 镜，${paragraphs.length} 段，同时 ${CONCURRENCY} 段`);
const results = Object.assign({}, ...await pool(paragraphs, CONCURRENCY, async p => { const r = await runParagraph(p.pid, p.ids); console.error(`  ${p.pid} 完成：${Object.values(r).filter(x => !x.problems.length).length}/${p.ids.length} 过`); return r; }));

// 写出：沿用上一版里这次没重拆的镜头（旧版本存进 .runtime，不留在案例目录）
const old = readJson(S.out), version = (old?.version || 0) + 1;
if (old) { fs.mkdirSync(path.join(RT, 'versions'), {recursive:true}); fs.copyFileSync(S.out, path.join(RT, 'versions', `composition.v${old.version}.json`)); }
const shotsOut = {}, report = {};
for (const x of v.shots) {
  const r = results[x.id];
  if (r) { shotsOut[x.id] = r.comp || {shotId:x.id, paragraph:x.paragraph, start:x.start, end:x.end, asr:x.asr, elements:[]}; report[x.id] = {ok:!r.problems.length, problems:r.problems, notes:r.notes, attempts:r.attempts}; }
  else if (old?.shots?.[x.id]) { const {checks, ...keep} = old.shots[x.id]; shotsOut[x.id] = keep; }
}
const bad = Object.entries(report).filter(([, x]) => !x.ok);
writeJson(S.out, {schemaVersion:SCHEMA_VERSION, caseId, version, at:new Date().toISOString(), model:codexBrain().model, shots:shotsOut});
const textReport = textFlags.map(f => ({秒:f.start, 读成:f.text, 口播:f.口播, 看截图:textChecks[f.key]?.verdict || '没确认', ...(textChecks[f.key]?.verdict === '改' ? {改成:textChecks[f.key].text} : {})}));
const summary = {案例:caseId, 版本:version, 镜头:Object.keys(shotsOut).length, 这次拆的:Object.keys(results).length, 核对不过:bad.map(([id, x]) => `${id}：${x.problems.join('；')}`),
  模型调用:calls, 重拆轮次:retries, 用时秒:Math.round((Date.now() - started) / 1000), 有备注的镜头:Object.values(report).filter(x => x.notes?.length).length,
  字轨碎片合并:merged, 镜边溢入去掉:spills.length, 大字识别核对:textReport};
writeJson(path.join(RT, `report-${STAMP}.json`), {...summary, 镜边溢入:spills, 每镜:report});
console.log(JSON.stringify(summary, null, 1));
