// 案例合成拆解（v2.8）：案例每一镜拆成和本片合成方案同一套字段（tools/lib/composition.mjs），存 case-library/<案例>/composition.json（带版本）。
// 代码能定的用代码填（source:'code'，模型不能改）：
//   大字（原片逐格读出的 keytext-timeline：字、出现和消失秒、位置区；框从 case.json 每镜 keyText 对上，对不上的没有框）、
//   表情包（同一份时间轴：是什么、出现和消失秒；框从 sticker-sizes）、音效（case-library 的音效标注，挂到时间对得上的元素上）、
//   表意权重（包装分类标签 visualRole）、镜头内的画面切点（visual-cuts）、每个画面段动不动和是不是纯色（原片每 0.1 秒一帧，tools/lib/case_frames_stats.py）、
//   口播字（原片逐字时间）。
// 模型看截图补画面那一半（source:'model'）：底和叠层各是什么、叠层的框和出现时间、每个元素的作用、整镜效果、看懂的那一招、每个切点是换底还是叠层出现。
// 代码核对：合成结构（compositionProblems）、切点一个不漏、底的个数 = 1 + 标“换底”的切点数、第一个底从镜头开头起、后面的底对得上换底切点、代码填的元素都有作用；
//   和画面描述里的多画面判断（caseMulti）对不上的只记进 notes。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {ROOT, env, readJson, writeJson, resolveFromRoot} from './env.mjs';
import {compositionProblems, countElements, compositionStats, WEIGHTS, DEVICES, PICTURE_KINDS} from './composition.mjs';
import {caseMulti} from './picture.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SCHEMA_VERSION = 'film-agent.case-composition.v1';
// 画面段判定（11/18 用主案例定的阈值）：
//   纯色底：段中间一帧里和中位颜色接近的像素占比 ≥ SOLID_SHARE（纯黑底文字过场在 0.88–0.93；黑色横板压在人群上、压暗的漫画在 0.77–0.85，不算）；
//   图片（基本不动，可以轻推拉）：只量外圈（大字多在中间，入场动画不算），平均差 < STILL_EDGE 且明显变了的像素占比 < STILL_CHANGED。
//     静态截图、试卷、白底抠图、黑板海报在 0–0.5、明显变化 0；轻推拉的静图平均差到 1–2 但明显变化仍接近 0；
//     镜头很稳的实拍（写字的手、角落有人像窗口的录屏）平均差也只有 1–3，但明显变化在 0.02 以上，判视频。
//   外圈几乎不动（平均差 < CALM_EDGE）时明显变化放宽到 CALM_CHANGED：黑板底上贴一张梗图这类，图边有一点压缩噪声。
export const SOLID_SHARE = 0.86, STILL_EDGE = 3, STILL_CHANGED = 0.01, CALM_EDGE = 0.6, CALM_CHANGED = 0.015;
export const SFX_WINDOW = 0.2, CUT_EDGE = 0.1, CUT_MATCH = 0.06, BASE_MATCH = 0.15;
// v2.9.46 拆准（用户 11/24 定，起因是分镜画师记过的 5 处错）：
//   元素按在屏时间归镜：在屏的每一镜都记上，后面几镜标“延续自上一镜”；在某一镜里不到 SPILL_MAX 秒、又贴着切点的，是相邻镜头溢进来的，不算进这一镜
//   （这一镜本身不到 SPILL_MAX 秒的不按这条去掉）；字轨里同一个元素被拆成几条的先合并（表情包按框重叠，大字按同一句字）；
//   每处大字和同一时刻的口播对一下，对上的字不到 TEXT_MATCH_MIN 的标“疑似识别错”，由模型看截图确认（scripts/case-composition.mjs）。
export const SPILL_MAX = 0.2, EDGE_TOL = 0.05, FRAG_GAP = 0.15, FRAG_IOU = 0.6, TEXT_MATCH_MIN = 0.5, TEXT_WINDOW = 2;
export const CUT_WHAT = ['换底', '叠层出现', '叠层消失', '不是换画面'];
const r2 = n => Math.round(n * 100) / 100;
const norm = t => String(t || '').replace(/\s+/gu, '');

export function caseSources(caseId) {
  const entry = env().cases?.[caseId];
  if (!entry) throw new Error(`没有登记案例 ${caseId}`);
  const dir = resolveFromRoot(entry.dir), lib = path.join(ROOT, 'case-library', caseId);
  return {entry, dir, caseFile:path.join(dir, 'case.json'), timeline:path.join(dir, 'timing', 'keytext-timeline.json'), stickerSizes:path.join(dir, 'timing', 'sticker-sizes.json'),
    cuts:entry.visualCuts ? resolveFromRoot(entry.visualCuts) : null, sfx:path.join(lib, 'sfx-annotations.json'), labels:entry.packagingRefs ? path.join(resolveFromRoot(entry.packagingRefs), 'labels') : null,
    frames:entry.frames10fps ? resolveFromRoot(entry.frames10fps) : null, asr:entry.asr ? resolveFromRoot(entry.asr) : null, lib, out:path.join(lib, 'composition.json'), work:path.join(lib, 'composition-work')};
}

/** 某一秒对应的口播字：从覆盖这一秒（或这一秒之后最近）的那个字起取 n 个字。 */
export function wordAt(chars, seconds, n = 4) {
  if (!chars?.length) return '';
  const ms = seconds * 1000;
  let i = chars.findIndex(c => c.startMs <= ms && ms < c.endMs);
  if (i < 0) i = chars.findIndex(c => c.startMs >= ms);
  if (i < 0) i = chars.length - 1;
  return chars.slice(i, i + n).map(c => c.character).join('');
}
/** case.json keyText 的框是 [左, 上, 右, 下]（0–1000），换成 {x, y, w, h}。 */
export const boxOfKeyText = b => (Array.isArray(b) && b.length === 4 ? {x:b[0], y:b[1], w:b[2] - b[0], h:b[3] - b[1]} : null);
/** 画面段的种类（代码判）。 */
export function segmentKind(m) {
  if ((m.solidShare ?? 0) >= SOLID_SHARE) return '纯色底';
  if ((m.edgeMotion ?? Infinity) < STILL_EDGE && (m.edgeChanged ?? 1) < STILL_CHANGED) return '图片';
  if ((m.edgeMotion ?? Infinity) < CALM_EDGE && (m.edgeChanged ?? 1) < CALM_CHANGED) return '图片';
  return '视频';
}

/** 量全部画面段（每镜按镜头内切点分段）。 */
export function measureSegments(S, shots, cuts) {
  const segs = [];
  for (const s of shots) {
    const inner = cuts.filter(c => c.seconds > s.start + CUT_EDGE && c.seconds < s.end - CUT_EDGE).map(c => c.seconds), pts = [s.start, ...inner, s.end];
    for (let i = 0; i < pts.length - 1; i += 1) segs.push({id:`${s.id}#${i}`, from:pts[i], to:pts[i + 1]});
  }
  // v2.9.43：量画面段的说明写到临时目录、量完就删，不写回案例的 composition-work（segments.json 已归档到拆解的制作记录，案例目录里不再放）
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'case-segments-')), spec = path.join(tmp, 'segments.json');
  let r;
  try {
    fs.writeFileSync(spec, JSON.stringify({framesDir:S.frames, segments:segs}));
    r = spawnSync('/usr/bin/python3', [path.join(HERE, 'case_frames_stats.py'), spec], {encoding:'utf8', maxBuffer:1 << 26});
  } finally { fs.rmSync(tmp, {recursive:true, force:true}); }
  if (r.status !== 0) throw new Error(`量画面段失败：${String(r.stderr).slice(-300)}`);
  const stats = new Map(JSON.parse(r.stdout).map(x => [x.id, x]));
  return segs.map(g => { const m = stats.get(g.id) || {}; return {...g, kind:segmentKind(m), edgeMotion:m.edgeMotion ?? null, edgeChanged:m.edgeChanged ?? null, solidShare:m.solidShare ?? null, color:m.color || null}; });
}

/** 原片逐格读出的大字里，有几处把先后出现的几行并成了一组（比如“甲 乙”从甲出现算起，乙后面又单独记了一条、出现得更晚）：
 *  这种组里后面又单独出现的那几行去掉，只留先出现的；同时出现的多行（后面没有单独记）照旧算一组。 */
export function splitStaggeredTexts(texts) {
  return (texts || []).map((t, i) => {
    const parts = String(t.text).split(/\s+/u).filter(Boolean);
    if (parts.length < 2) return t;
    const later = parts.filter(p => texts.some((u, j) => j !== i && String(u.text).replace(/\s+/gu, '') === p && u.start > t.start + 0.05 && u.start < t.end));
    if (!later.length || later.length === parts.length) return t;
    return {...t, text:parts.filter(p => !later.includes(p)).join(' '), splitFrom:t.text};
  });
}

const iou = (a, b) => {
  if (!a || !b || ![a.w, a.h, b.w, b.h].every(Number.isFinite)) return 0;
  const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)), h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)), i = w * h, u = a.w * a.h + b.w * b.h - i;
  return u > 0 ? i / u : 0;
};
/** 字轨里同一个元素被拆成几条的合并成一条（v2.9.46）：大字是同一句字、首尾相接或重叠；表情包是时间重叠、框基本重合（IoU ≥ FRAG_IOU），或首尾相接、描述一样。 */
export function mergeFragments(items, kind) {
  const out = [];
  for (const t of [...(items || [])].sort((a, b) => a.start - b.start)) {
    const same = out.find(p => (kind === '大字'
      ? norm(p.text) === norm(t.text) && t.start <= p.end + FRAG_GAP
      : (t.start < p.end - 0.01 && iou(p.box, t.box) >= FRAG_IOU) || (t.start <= p.end + FRAG_GAP && norm(p.what) === norm(t.what))));
    if (!same) { out.push({...t}); continue; }
    same.end = Math.max(same.end, t.end); same.fragments = (same.fragments || 1) + 1;
    if (kind !== '大字' && norm(t.what) !== norm(same.what) && !(same.alsoReadAs || []).includes(t.what)) (same.alsoReadAs ||= []).push(t.what);
  }
  return out;
}
/** 元素算不算进这一镜（v2.9.46）：和这一镜有重叠；在这一镜里不到 SPILL_MAX 秒、又贴着切点的不算（相邻镜头溢进来的）；这一镜本身不到 SPILL_MAX 秒的不按这条去掉。 */
export function inShot(t, s) {
  const from = Math.max(t.start, s.start), to = Math.min(t.end, s.end), dur = to - from;
  if (!(dur > 1e-6)) return false;
  if (s.end - s.start < SPILL_MAX) return true;
  return !(dur < SPILL_MAX - 1e-6 && (from <= s.start + EDGE_TOL || to >= s.end - EDGE_TOL));
}
const HAN = /\p{Script=Han}/u;
export const textKey = t => `${t.start}|${norm(t.text)}`;
/** 大字和同一时刻的口播对一下（v2.9.46）：大字里的汉字在前后 TEXT_WINDOW 秒的口播里能找到的不到 TEXT_MATCH_MIN，标“疑似识别错”。不到 2 个汉字的（数字、英文）不查。 */
export function keyTextFlags(texts, chars) {
  if (!chars?.length) return [];
  return (texts || []).map(t => {
    const han = Array.from(norm(t.text)).filter(c => HAN.test(c));
    if (han.length < 2) return null;
    const near = chars.filter(c => c.startMs / 1000 >= t.start - TEXT_WINDOW && c.startMs / 1000 <= t.end + TEXT_WINDOW).map(c => c.character).join('');
    const hit = han.filter(c => near.includes(c)).length / han.length;
    const others = texts.filter(u => u !== t && u.start < t.end && t.start < u.end).map(u => norm(u.text));
    return hit < TEXT_MATCH_MIN ? {key:textKey(t), text:t.text, start:t.start, end:t.end, 口播:near, 对上的字:r2(hit), 同时在屏的别处大字:others} : null;
  }).filter(Boolean);
}
/** 把模型看截图的结论用上：对 = 照留，改 = 换成画面上实际的字，没有 = 去掉；还没确认的照留并标出来。checks：{key: {verdict, text}}。 */
export function applyTextChecks(texts, flags, checks = null) {
  const flagged = new Set((flags || []).map(f => f.key));
  return (texts || []).flatMap(t => {
    const key = textKey(t);
    if (!flagged.has(key)) return [t];
    const c = checks?.[key];
    if (!c) return [{...t, 识别核对:{口播对不上:true, 看截图:'还没确认'}}];
    if (c.verdict === '没有') return [];
    if (c.verdict === '改' && String(c.text || '').trim()) return [{...t, text:String(c.text).trim().replace(/\s*\n\s*/gu, ' '), readAs:t.text, 识别核对:{口播对不上:true, 看截图:`改了字（字轨读成「${t.text}」）`}}];
    return [{...t, 识别核对:{口播对不上:true, 看截图:'画面上就是这几个字'}}];
  });
}
/** 两句字差不多是同一句（同一处字读错几个字、读了一半）：短的那句里的字，在长的那句里找得到八成以上。 */
export function sameLine(a, b) {
  const x = Array.from(norm(a)), y = norm(b);
  if (!x.length || !y) return false;
  return x.filter(c => y.includes(c)).length / Math.max(x.length, Array.from(y).length) >= 0.8;
}
/** 改过字的大字，每一行都和同时在屏的别处大字差不多是同一句：其实是那几处读重了，去掉（v2.9.46）。 */
export function dropDuplicateFixes(texts) {
  return texts.filter(t => {
    if (!t.readAs) return true;
    const lines = String(t.text).split(/[\s/]+/u).map(norm).filter(Boolean), others = texts.filter(u => u !== t && u.start < t.end && t.start < u.end);
    return !(lines.length && lines.every(l => others.some(u => sameLine(l, u.text))));
  });
}
/** 字轨（大字、表情包）：拆开错位的组、合并同一元素的碎片、对口播、用上看截图的结论；改完字一样的再合并一次，读重了的去掉。 */
export function timelineOf(S, chars, textChecks = null) {
  const raw = readJson(S.timeline) || {texts:[], stickers:[]}, sizes = readJson(S.stickerSizes)?.rows || [];
  const merged = mergeFragments(splitStaggeredTexts(raw.texts || []), '大字'), flags = keyTextFlags(merged, chars);
  const stickers = mergeFragments((raw.stickers || []).map(t => ({...t, box:sizes.find(r => Math.abs(r.start - t.start) < 0.05 && r.what === t.what)?.box || null})), '表情包');
  const texts = mergeFragments(dropDuplicateFixes(applyTextChecks(merged, flags, textChecks)), '大字');
  return {texts, stickers, flags, merged:{大字:(raw.texts || []).length - merged.length, 表情包:(raw.stickers || []).length - stickers.length}};
}
/** 只要“疑似识别错”的大字（不量画面段）：给构建脚本先拿去让模型看截图。 */
export function keyTextFlagsOf(caseId) {
  const S = caseSources(caseId), chars = (S.asr ? readJson(S.asr)?.characters : null) || [];
  return {S, flags:timelineOf(S, chars).flags};
}

/** 代码填的部分：每镜的段、切点、大字、表情包、表意权重（音效等元素齐了再挂）。textChecks：模型看截图确认过的疑似识别错（见 applyTextChecks）。 */
export function codeFill(caseId, {textChecks = null} = {}) {
  const S = caseSources(caseId), v = readJson(S.caseFile);
  const cuts = (S.cuts ? readJson(S.cuts)?.cuts : null) || [], chars = (S.asr ? readJson(S.asr)?.characters : null) || [];
  const tl = timelineOf(S, chars, textChecks), segs = measureSegments(S, v.shots, cuts), keyBox = new Map();
  for (const s of v.shots) for (const k of s.keyText || []) if (!keyBox.has(norm(k.text))) keyBox.set(norm(k.text), boxOfKeyText(k.box));
  const shots = {}, spills = [];
  let prev = {texts:new Set(), stickers:new Set()};
  for (const s of v.shots) {
    const label = S.labels ? readJson(path.join(S.labels, `${s.id}.json`)) : null;
    const pick = (list, kind) => list.map((t, i) => ({t, i})).filter(({t}) => { const ok = inShot(t, s); const dur = Math.min(t.end, s.end) - Math.max(t.start, s.start);
      if (!ok && dur > 1e-6) spills.push(`${s.id} ${kind}「${kind === '大字' ? t.text : t.what}」只在这一镜 ${r2(dur)} 秒、贴着切点，不算进这一镜`); return ok; });
    const texts = pick(tl.texts, '大字'), stickers = pick(tl.stickers, '表情包');
    // 延续：上一镜记了它、它在这一镜开始前就出来了
    const carriedOf = (t, i, set) => t.start < s.start - 0.05 && set.has(i);
    const el = [
      ...texts.map(({t, i}, n) => { const carried = carriedOf(t, i, prev.texts), from = r2(carried ? s.start : Math.max(t.start, s.start)), box = keyBox.get(norm(t.text)) || keyBox.get(norm(t.readAs)) || null;
        return {id:`t${n + 1}`, kind:'大字', layer:'叠层', content:norm(t.text), position:`位置区${t.position || '未知'}${box ? '' : '（原片只读出位置区，没有量框）'}`, ...(box ? {box} : {}),
          at:wordAt(chars, from), from, to:r2(Math.min(t.end, s.end)), entrance:t.entrance || null, ...(carried ? {carried:true} : {}), ...(t.识别核对 ? {识别核对:t.识别核对} : {}), sound:false, source:'code'}; }),
      ...stickers.map(({t, i}, n) => { const carried = carriedOf(t, i, prev.stickers), from = r2(carried ? s.start : Math.max(t.start, s.start)), box = t.box || null;
        return {id:`k${n + 1}`, kind:'表情包', layer:'叠层', content:t.what, position:box ? '按框' : '没有量框', ...(box ? {box} : {}), at:wordAt(chars, from), from, to:r2(Math.min(t.end, s.end)),
          ...(carried ? {carried:true} : {}), sound:false, source:'code'}; }),
    ];
    prev = {texts:new Set(texts.map(x => x.i)), stickers:new Set(stickers.map(x => x.i))};
    shots[s.id] = {shotId:s.id, paragraph:s.paragraph, start:s.start, end:s.end, asr:s.asr, weight:label?.visualRole in WEIGHTS ? label.visualRole : null, weightReason:label?.visualRoleReason || '',
      segments:segs.filter(g => g.id.startsWith(`${s.id}#`)).map(({id, ...g}) => g), cuts:segs.filter(g => g.id.startsWith(`${s.id}#`)).slice(1).map(g => ({second:g.from, kind:(cuts.find(c => Math.abs(c.seconds - g.from) < 0.01)?.kind) || '硬切'})),
      codeElements:el, described:{画面类型:s.visualSystem, 画面:s.picture, 其他包装:s.otherPackaging}, multi:caseMulti(s)};
  }
  return {S, v, chars, shots, genres:[...new Set(v.shots.map(s => s.visualSystem).filter(Boolean))], textFlags:tl.flags, merged:tl.merged, spills};
}

/** 音效挂到时间对得上的元素上（出现时间前后 SFX_WINDOW 秒内，优先大字和表情包、再画面）；挂不上的记进 notes。 */
export function attachSfx(comp, items) {
  const left = [];
  for (const it of items) {
    const near = comp.elements.filter(e => Number.isFinite(e.from) && Math.abs(e.from - it.秒) <= SFX_WINDOW).sort((a, b) => Number(PICTURE_KINDS.includes(a.kind)) - Number(PICTURE_KINDS.includes(b.kind)) || Math.abs(a.from - it.秒) - Math.abs(b.from - it.秒));
    const sound = it.声音?.编号 || it.声音?.类别 || '音效';
    if (near[0]) { near[0].sound = true; near[0].sfx = near[0].sfx ? `${near[0].sfx}、${sound}` : sound; } else left.push(`${it.秒}s 的音效（${sound}，跟着${(it.跟着 || []).join('、') || '—'}）没对上元素`);
  }
  return left;
}

/** 把模型补的画面那一半和代码填的合成一镜，核对；返回 {comp, problems, notes}。 */
export function mergeShot(base, model, sfxItems = []) {
  const problems = [], notes = [];
  if (!model) return {comp:null, problems:['模型没交这一镜'], notes};
  // 切点一个不漏，各标一个 what
  const cuts = base.cuts.map(c => { const m = (model.cuts || []).find(x => Math.abs(x.second - c.second) <= CUT_MATCH); if (!m) problems.push(`切点 ${c.second}s 没标是换底还是叠层出现`); else if (!CUT_WHAT.includes(m.what)) problems.push(`切点 ${c.second}s 的 what 要是 ${CUT_WHAT.join(' / ')}`); return {...c, what:m?.what || null}; });
  const changes = cuts.filter(c => c.what === '换底').map(c => c.second);
  const bases = [...(model.bases || [])].sort((a, b) => a.from - b.from);
  if (bases.length !== 1 + changes.length) problems.push(`底有 ${bases.length} 个，切点里标“换底”的有 ${changes.length} 个：底的个数要等于 1 + 换底次数`);
  if (bases[0] && Math.abs(bases[0].from - base.start) > BASE_MATCH) problems.push(`第一个底要从镜头开头（${base.start}s）起`);
  bases.slice(1).forEach((b, i) => { if (!changes.some(t => Math.abs(t - b.from) <= BASE_MATCH)) problems.push(`第 ${i + 2} 个底从 ${b.from}s 起，对不上标“换底”的切点`); });
  // 底的种类由代码定：这个底覆盖的画面段里，时长最长的那一种
  const baseEls = bases.map((b, i) => {
    const to = i + 1 < bases.length ? bases[i + 1].from : base.end, dur = {};
    for (const g of base.segments) { const o = Math.min(g.to, to) - Math.max(g.from, b.from); if (o > 0) dur[g.kind] = (dur[g.kind] || 0) + o; }
    const kind = Object.entries(dur).sort((x, y) => y[1] - x[1])[0]?.[0] || '视频', seg = base.segments.find(g => g.from <= b.from + 0.01 && b.from < g.to) || base.segments[0];
    return {id:`b${i + 1}`, kind, layer:'底', genre:b.genre, content:b.content, position:b.position, at:'', from:r2(i ? b.from : base.start), to:r2(to), role:b.role,
      ...(kind === '纯色底' && seg?.color ? {color:seg.color} : {}), motion:{edgeMotion:seg?.edgeMotion, edgeChanged:seg?.edgeChanged, solidShare:seg?.solidShare}, sound:false, source:'model+code'};
  });
  const overlays = (model.overlays || []).map((o, i) => ({id:`o${i + 1}`, kind:o.kind, layer:'叠层', genre:o.genre || '', content:o.content, position:o.position, box:o.box, at:'', from:r2(o.from), to:r2(o.to), role:o.role, sound:false, source:'model'}));
  // 代码填的元素原样留着（内容、框、时间不让模型改），只拿模型给的作用
  const roles = new Map((model.roles || []).map(r => [r.id, r.role]));
  const coded = base.codeElements.map(e => { const role = String(roles.get(e.id) || '').trim(); if (!role) problems.push(`${e.kind}「${e.content}」（${e.id}）没写作用`); return {...e, role}; });
  for (const id of roles.keys()) if (!base.codeElements.some(e => e.id === id)) notes.push(`模型给了不存在的元素 ${id} 的作用，没用`);
  const comp = {shotId:base.shotId, paragraph:base.paragraph, start:base.start, end:base.end, asr:base.asr, effect:model.effect, device:model.device, weight:base.weight, weightReason:base.weightReason,
    cuts, elements:[...baseEls, ...overlays, ...coded].sort((a, b) => a.from - b.from || (a.layer === '底' ? -1 : 1))};
  notes.push(...attachSfx(comp, sfxItems));
  problems.push(...compositionProblems(comp, {side:'case', shot:{start:base.start, end:base.end}}));
  const multiPictures = overlays.some(o => PICTURE_KINDS.includes(o.kind));
  if (base.multi !== multiPictures) notes.push(`画面描述${base.multi ? '像是多画面' : '像是单画面'}，拆解里${multiPictures ? '有' : '没有'}叠层画面（描述是按文字粗判的，以截图为准）`);
  return {comp, problems, notes};
}

// ---- 读和对外接口 ----
const cache = new Map();
export function loadComposition(caseId) {
  let file; try { file = caseSources(caseId).out; } catch { return null; }
  if (!fs.existsSync(file)) return null;
  const mtime = fs.statSync(file).mtimeMs, hit = cache.get(caseId);
  if (hit?.mtime === mtime) return hit.value;
  const value = readJson(file);
  cache.set(caseId, {mtime, value});
  return value;
}
export const shotComposition = (caseId, shotId) => loadComposition(caseId)?.shots?.[shotId] || null;

const fmtBox = b => (b ? `框 ${b.x},${b.y} ${b.w}×${b.h}` : '');
/** 一镜合成拆解的好读版：效果、那一招、表意权重，元素逐条一行。 */
export function describeComposition(comp) {
  if (!comp) return null;
  return {效果:comp.effect, 看懂的那一招:comp.device, 表意权重:`${WEIGHTS[comp.weight] || comp.weight}${comp.weightReason ? `（${comp.weightReason}）` : ''}`,
    元素:comp.elements.map(e => [`${e.from}–${e.to}s`, `${e.layer}·${e.kind}${e.genre ? `（${e.genre}）` : ''}`, `「${e.content}」`, e.position, fmtBox(e.box), e.at ? `念到“${e.at}”` : '', e.sound ? `带音效${e.sfx ? ` ${e.sfx}` : ''}` : '', `作用：${e.role}`, e.carried ? '延续自上一镜' : '', e.识别核对 ? `字轨和口播对不上，看截图：${e.识别核对.看截图}` : '', e.source === 'code' ? '［代码填］' : ''].filter(Boolean).join('｜')),
    ...(comp.cuts?.length ? {镜头内切点:comp.cuts.map(c => `${c.second}s ${c.kind} → ${c.what}`)} : {})};
}

/** 按元素筛：有表情包、底是纯色、叠了第二张画面、一镜里换底、有大字。 */
export const ELEMENT_FILTERS = {有表情包:c => countElements(c).stickers > 0, 底是纯色:c => c.elements.some(e => e.layer === '底' && e.kind === '纯色底'), 叠了第二张画面:c => c.elements.some(e => e.layer === '叠层' && PICTURE_KINDS.includes(e.kind)),
  一镜里换底:c => countElements(c).baseChanges > 0, 有大字:c => countElements(c).texts > 0};
export function filterShots(caseId, wanted) {
  const all = Object.values(loadComposition(caseId)?.shots || {});
  return all.filter(c => wanted.every(w => ELEMENT_FILTERS[w]?.(c))).map(c => c.shotId);
}

/** 一段（或几段）的合成统计。 */
export function paragraphCompositionStats(caseId, paragraphIds) {
  const all = Object.values(loadComposition(caseId)?.shots || {});
  if (!all.length) return null;
  return compositionStats(all.filter(c => paragraphIds.includes(c.paragraph)).map(comp => ({comp})));
}

/** 案例里搭法不一样的几镜（给手段清单举例）：从数据里挑，每类挑一镜，返回 [{shot, 一句话}]。 */
export function compositionExamples(caseId) {
  const all = Object.values(loadComposition(caseId)?.shots || {});
  if (!all.length) return [];
  const kinds = [
    ['一个视频画面加大字', c => { const n = countElements(c); return n.base === '视频' && n.pictures === 1 && n.texts > 0 && !n.stickers; }],
    ['一张静图加大字', c => { const n = countElements(c); return n.base === '图片' && n.pictures === 1 && n.texts > 0 && !n.stickers; }],
    ['底上叠了第二张画面', c => ELEMENT_FILTERS.叠了第二张画面(c)],
    ['几张画面拼在一起', c => c.elements.filter(e => e.layer === '叠层' && PICTURE_KINDS.includes(e.kind)).length >= 2],
    ['画面加表情包', c => { const n = countElements(c); return n.stickers > 0 && n.base !== '纯色底'; }],
    ['纯色底只放大字或表情包', c => ELEMENT_FILTERS.底是纯色(c)],
    ['一镜里先后换了画面', c => ELEMENT_FILTERS.一镜里换底(c)],
  ];
  const used = new Set();
  return kinds.map(([name, test]) => { const hit = all.find(c => test(c) && !used.has(c.shotId)); if (!hit) return null; used.add(hit.shotId);
    const pics = hit.elements.filter(e => PICTURE_KINDS.includes(e.kind)).map(e => `${e.layer}${e.kind}`).join('+'), pk = hit.elements.filter(e => !PICTURE_KINDS.includes(e.kind)).map(e => e.kind);
    return {shot:hit.shotId, 搭法:name, 一句话:`${pics}${pk.length ? ` + ${[...new Set(pk)].map(k => `${pk.filter(x => x === k).length} 处${k}`).join('、')}` : ''}：${hit.effect}`}; }).filter(Boolean);
}
