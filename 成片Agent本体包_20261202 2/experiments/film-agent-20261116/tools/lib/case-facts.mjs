// 案例原子数据：案例的每一个“参照数”只在这里算一次，别的工具（case_facts、case_numbers、case_packaging、对照工具、报告）都从这里取，不各算各的。
// 只给事实，不加判断。来源都是现成的测量和拆解，不新增拆解：
//   原片逐格读出的大字组和贴纸（<案例>/timing/keytext-timeline.json：一组 = 同时出现的几行字，按出现算一次）；
//   贴纸框（timing/sticker-sizes.json）；代码量的实际画面切点（visual-cuts.json）；
//   case.json 每镜的口播、画面题材、上屏大字和框；案例蓝图每段的入场强度档、表现手法、包装做法（拆解原文）；
//   原片每 0.1 秒抽的帧（亮度、饱和度、色相，lib/frame_tone.py 量）；伴奏 audio/music.wav（每段响度，ffmpeg 量）和 case.json audio.bgm（全片节奏）；
//   音效：案例音效标注（case-library/<案例>/sfx-annotations.json，scripts/sfx-review.mjs auto 代码保守判定入库，或确认页人工复核后导入），没标注的案例不给音效数。
// 每段保留一份计数（_计数），几段合并时按计数重算（combineFacts），保证同一个数不管从哪个工具看都一样。
// 存在 case-library/<案例>/case-facts.json；任何来源或本文件改了就重算。
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {ROOT, readJson, writeJson, resolveFromRoot, studioImport, env} from './env.mjs';
import {caseKind, caseMulti} from './picture.mjs';

const VERSION = 7; // 7（v2.9.3）：加有贴纸的镜头、有音效的镜头（镜头占比）和全片每分钟音效
const HERE = path.dirname(fileURLToPath(import.meta.url));
const r1 = n => Math.round(n * 10) / 10, r2 = n => Math.round(n * 100) / 100;
const spoken = t => Array.from(String(t || '')).filter(ch => /[\p{L}\p{N}]/u.test(ch)).length;
const clauses = t => String(t || '').split(/[，。！？；、,.!?;：:\n…—]+/u).map(spoken).filter(n => n > 0);
const median = l => { const v = l.filter(Number.isFinite).sort((a, b) => a - b); return v.length ? v[Math.floor(v.length / 2)] : null; };
const range = l => { const v = l.filter(Number.isFinite).sort((a, b) => a - b); return v.length ? {最小:v[0], 中位:v[Math.floor(v.length / 2)], 最大:v.at(-1)} : null; };
const add = (o, k, n = 1) => { if (k) o[k] = (o[k] || 0) + n; return o; };
const share = o => { const t = Object.values(o).reduce((a, b) => a + b, 0) || 1; return Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, x]) => [k, r2(x / t)])); };
const BUCKETS = [{名:'≤4 字', max:4}, {名:'5–8 字', max:8}, {名:'9 字以上', max:Infinity}];
const bucketOf = n => BUCKETS.find(b => n <= b.max).名;
// 颜色和位置是看图写的自由文字，归成几类再数：颜色取第一个出现的颜色字（主字颜色），位置按“｜”“/”拆开分别数
const colorOf = t => { const m = String(t || '').match(/[红黄橙金白黑绿蓝紫粉灰]/u)?.[0]; return m ? ({橙:'黄橙金', 金:'黄橙金', 黄:'黄橙金'}[m] || m) : '其他'; };
const positionsOf = t => String(t || '').split(/[｜|/]/u).map(x => x.trim()).filter(Boolean);

function sourcesOf(caseId) {
  const entry = env().cases[caseId], dir = resolveFromRoot(entry.dir);
  return {entry, dir, caseFile:path.join(dir, 'case.json'), blueprint:entry.blueprint && resolveFromRoot(entry.blueprint), timeline:path.join(dir, 'timing', 'keytext-timeline.json'),
    stickerSizes:path.join(dir, 'timing', 'sticker-sizes.json'), visualCuts:entry.visualCuts && resolveFromRoot(entry.visualCuts), music:path.join(dir, 'audio', 'music.wav'),
    frames:entry.frames10fps && resolveFromRoot(entry.frames10fps), sfx:path.join(ROOT, 'case-library', caseId, 'sfx-annotations.json'), code:[fileURLToPath(import.meta.url), path.join(HERE, 'frame_tone.py')]};
}

/** 亮度和色调：每 0.5 秒取一帧（按时间平均），按段和全片量。 */
function tones(framesDir, ranges) {
  if (!framesDir || !fs.existsSync(framesDir)) return {};
  const items = ranges.map(({key, start, end}) => { const frames = []; for (let t = start + 0.25; t < end; t += 0.5) frames.push(Math.round(t * 10) + 1); return {key, frames}; });
  const r = spawnSync('python3', [path.join(HERE, 'frame_tone.py')], {input:JSON.stringify({frames_dir:framesDir, items}), encoding:'utf8', maxBuffer:1 << 26});
  if (r.status !== 0) return {};
  const out = JSON.parse(r.stdout || '{}');
  for (const v of Object.values(out)) v.主色调 = Object.entries(v.色相分布).slice(0, 2).map(([k]) => k).join('、') || '接近黑白灰';
  return out;
}

/** 伴奏响度（dB，越接近 0 越响），按段量。 */
function loudness(music, ranges) {
  const out = {};
  if (!fs.existsSync(music)) return out;
  for (const {key, start, end} of ranges) {
    const r = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-ss', String(start), '-t', String(Math.max(0.1, end - start)), '-i', music, '-af', 'volumedetect', '-f', 'null', '-'], {encoding:'utf8'});
    const m = String(r.stderr).match(/mean_volume:\s*(-?[\d.]+) dB/u);
    if (m) out[key] = Number(m[1]);
  }
  return out;
}

/** 人确认过的音效标注（没有就是 null）。 */
const sfxAnnotations = file => (fs.existsSync(file) ? readJson(file) : null);
const NEAR = 0.15;
/** 一组镜头的计数（几段合并就是计数相加）。 */
function countOf({shots, groups, stickers, cover, sizes, pictures, sfx = null}) {
  const c = {秒:0, 镜头数:shots.length, 画面数:pictures, 口播字数:0, 句数:0, 句字数:0, 题材秒:{}, 单画面:0, 多画面:0, 截图资料这类镜头:0, 有字镜头数:0,
    大字处数:groups.length, 大字字数:0, 大字在屏秒:0, 大字颜色:{}, 大字位置:{}, 大字入场:{}, 和别的字同屏:0, 口播字_覆盖:cover.spokenChars, 被大字覆盖:cover.matchedChars,
    字号:sizes, 贴纸:stickers.map(s => ({是什么:s.what, 起:s.start, 框高:s.h ?? null})),
    音效已标注:sfx ? 1 : 0, 音效:0, 音效跟着:{}, 音效声音:{}, 带音效的大字:0, 带音效的贴纸:0,
    // 有贴纸、有音效的镜头：贴纸出现、音效响起落在这一镜里（起点前 0.05 秒内也算这一镜）
    有贴纸镜头数:shots.filter(s => stickers.some(st => st.start >= s.start - 0.05 && st.start < s.end)).length, 有音效镜头数:sfx ? shots.filter(s => sfx.some(x => x.秒 >= s.start - 0.05 && x.秒 < s.end)).length : 0};
  if (sfx) {
    c.音效 = sfx.length;
    for (const x of sfx) { for (const f of x.跟着 || []) add(c.音效跟着, f); add(c.音效声音, x.声音?.名字 || x.声音?.类别 || '没写'); }
    const by = what => sfx.filter(x => (x.跟着 || []).includes(what));
    c.带音效的大字 = groups.filter(g => by('大字').some(x => Math.abs(g.start - x.秒) <= NEAR)).length;
    c.带音效的贴纸 = stickers.filter(st => by('贴纸').some(x => Math.abs(st.start - x.秒) <= NEAR)).length;
  }
  for (const s of shots) {
    c.秒 += s.seconds; c.口播字数 += spoken(s.asr); for (const n of clauses(s.asr)) { c.句数 += 1; c.句字数 += n; }
    add(c.题材秒, s.visualSystem, s.seconds); if (caseMulti(s)) c.多画面 += 1; else c.单画面 += 1; if (caseKind(s) === '真实图片') c.截图资料这类镜头 += 1;
    if ((s.keyText || []).length) c.有字镜头数 += 1;
  }
  for (const g of groups) { c.大字字数 += g.chars || 0; c.大字在屏秒 += g.dwell || 0; add(c.大字颜色, colorOf(g.color)); for (const pos of positionsOf(g.position)) add(c.大字位置, pos); add(c.大字入场, g.entrance); if ((g.onScreenTogether || 1) > 1) c.和别的字同屏 += 1; }
  return c;
}

/** 由计数算出给人看的数（单段和几段合并都走这里）。 */
function view(c, extra = {}) {
  const sec = c.秒 || 1, sizes = c.字号 || [];
  const bySize = Object.fromEntries(BUCKETS.map(b => [b.名, median(sizes.filter(x => bucketOf(x.chars) === b.名).map(x => x.h))]).filter(([, v]) => v != null));
  const stickerH = c.贴纸.map(s => s.框高).filter(Number.isFinite);
  return {秒:r1(c.秒), 镜头数:c.镜头数, 画面数:c.画面数, 平均每画面秒:c.画面数 ? r2(c.秒 / c.画面数) : null,
    口播字数:c.口播字数, 每秒字数:r2(c.口播字数 / sec), 平均句长:c.句数 ? r2(c.句字数 / c.句数) : 0, 句数:c.句数,
    画面题材组成:share(c.题材秒), ...(extra.顺序 ? {画面题材顺序:extra.顺序} : {}), 单画面:c.单画面, 多画面:c.多画面, 截图资料这类镜头:c.截图资料这类镜头,
    ...(extra.亮度色调 ? {亮度色调:extra.亮度色调} : {}),
    大字处数:c.大字处数, 每10秒几处大字:r2(c.大字处数 / sec * 10), 每处几个字:c.大字处数 ? r1(c.大字字数 / c.大字处数) : 0, 大字平均在屏秒:c.大字处数 ? r1(c.大字在屏秒 / c.大字处数) : 0,
    大字覆盖口播:c.口播字_覆盖 ? r2(c.被大字覆盖 / c.口播字_覆盖) : 0, 有字镜头占比:c.镜头数 ? r2(c.有字镜头数 / c.镜头数) : 0,
    和别的字同屏的大字占比:c.大字处数 ? r2(c.和别的字同屏 / c.大字处数) : 0, 大字颜色:share(c.大字颜色), 大字位置:share(c.大字位置), 大字入场:share(c.大字入场),
    字号:{说明:'上屏大字框高，占画面高的 0–1000，按每处字数分档取中位', 全部中位:median(sizes.map(x => x.h)), 按字数:bySize},
    ...(extra.强度档 ? {入场强度档:extra.强度档} : {}),
    贴纸数:c.贴纸.length, 每10秒贴纸:r2(c.贴纸.length / sec * 10), 有贴纸的镜头占比:c.镜头数 ? r2(c.有贴纸镜头数 / c.镜头数) : 0, 贴纸是什么:c.贴纸.map(s => `${s.起}s ${s.是什么}`), 贴纸框高中位:median(stickerH),
    贴纸情绪:'拆解里没有逐张标注情绪，看“贴纸是什么”和截图',
    音效:c.音效已标注 ? {处数:c.音效, 每10秒:r2(c.音效 / sec * 10), 有音效的镜头占比:c.镜头数 ? r2(c.有音效镜头数 / c.镜头数) : 0, 跟着什么出来:share(c.音效跟着), 大字出现时带音效的比例:c.大字处数 ? r2(c.带音效的大字 / c.大字处数) : null,
      贴纸出现时带音效的比例:c.贴纸.length ? r2(c.带音效的贴纸 / c.贴纸.length) : null, 主要是什么声音:Object.fromEntries(Object.entries(c.音效声音).sort((a, b) => b[1] - a[1]).slice(0, 6)),
      说明:'案例音效标注（保守：判不准的不算）：每处在第几秒、跟着什么出来、是什么声音（能对上音效库的写名字）'} : {说明:'这个案例还没做音效标注，没有音效的数'},
    ...(extra.配乐响度 != null ? {配乐响度:extra.配乐响度} : {}), ...(extra.手法 ? {主要表现手法:extra.手法} : {}), ...(extra.包装做法 ? {包装做法:extra.包装做法} : {})};
}

const bgmOf = b => (b ? {有配乐:b.present ?? null, 每分钟拍数:b.bpm ?? null, 节奏感强度:b.rhythmStrength ?? null, 响度起伏:b.energyVariation ?? null, 音色亮度Hz:b.brightnessHz ?? null, 比人声低dB:b.belowVoiceDb ?? null} : {});

async function compute(caseId) {
  const S = sourcesOf(caseId), v = readJson(S.caseFile), spine = S.blueprint ? readJson(S.blueprint) : null;
  const tl = readJson(S.timeline) || {groups:[], stickers:[]}, sizes = readJson(S.stickerSizes)?.rows || [], vc = S.visualCuts ? readJson(S.visualCuts) : null;
  const {measureKeyText} = await studioImport('pipeline-studio/lib/case-packaging.mjs');
  const sizeOf = st => sizes.find(r => Math.abs(r.start - st.start) < 0.05 && r.what === st.what)?.box?.h;
  const stickersAll = (tl.stickers || []).map(s => ({...s, h:sizeOf(s)}));
  const paras = (v.caseCard?.paragraphs || []).map(p => { const shots = v.shots.filter(s => s.paragraph === p.id); return {p, shots, start:shots[0]?.start ?? 0, end:shots.at(-1)?.end ?? 0}; });
  const filmEnd = v.duration || paras.at(-1)?.end || 0;
  const inRange = (t, a, b, last) => t >= a && (t < b || (last && t <= b + 0.05));
  const ranges = [...paras.map(x => ({key:x.p.id, start:x.start, end:x.end})), {key:'全片', start:0, end:filmEnd}];
  const tone = tones(S.frames, ranges), loud = loudness(S.music, ranges), sfx = sfxAnnotations(S.sfx), sfxIn = (a, b, last) => (sfx ? sfx.items.filter(x => inRange(x.秒, a, b, last)) : null);
  const coverOf = shots => shots.reduce((a, s) => { const m = measureKeyText(s.asr, (s.keyText || []).map(k => k.text)); return {spokenChars:a.spokenChars + m.spokenChars, matchedChars:a.matchedChars + m.matchedChars}; }, {spokenChars:0, matchedChars:0});
  const sizesOf = shots => shots.flatMap(s => (s.keyText || []).filter(k => Array.isArray(k.box)).map(k => ({chars:Array.from(k.text).length, h:k.box[3] - k.box[1]})));
  const orderOf = shots => { const runs = []; for (const s of shots) { const last = runs.at(-1); if (last && last.题材 === s.visualSystem) last.秒 = r1(last.秒 + s.seconds); else runs.push({题材:s.visualSystem, 秒:r1(s.seconds)}); } return runs.map(x => `${x.题材} ${x.秒}s`); };
  const filmLoud = loud.全片;
  const rows = {};
  paras.forEach(({p, shots, start, end}, i) => {
    const last = i === paras.length - 1, sp = (spine?.paragraphs || []).find(x => x.id === p.id), ps = sp?.packagingStrategy || {};
    const pictures = (vc?.paragraphs || []).find(x => x.id === p.id)?.实际画面数 ?? shots.filter(s => !s.sameVisualAsPrevious).length;
    const c = countOf({shots, groups:(tl.groups || []).filter(g => inRange(g.start, start, end, last)), stickers:stickersAll.filter(s => inRange(s.start, start, end, last)), cover:coverOf(shots), sizes:sizesOf(shots), pictures, sfx:sfxIn(start, end, last)});
    rows[p.id] = {段:p.id, 作用:p.role, 起止秒:[r1(start), r1(end)], ...view(c, {顺序:orderOf(shots), 亮度色调:tone[p.id], 强度档:ps.intensity || null,
      配乐响度:Number.isFinite(loud[p.id]) && Number.isFinite(filmLoud) ? {平均dB:loud[p.id], 比全片:r1(loud[p.id] - filmLoud)} : undefined,
      手法:(sp?.pictureLogic?.rules || []).map(r => (typeof r === 'string' ? r : r.rule)), 包装做法:[ps.how, ps.textPicture].filter(Boolean)}), _计数:c};
  });
  const all = countOf({shots:v.shots, groups:tl.groups || [], stickers:stickersAll, cover:coverOf(v.shots), sizes:sizesOf(v.shots), pictures:vc?.film?.实际画面数 ?? v.shots.filter(s => !s.sameVisualAsPrevious).length, sfx:sfx?.items || null});
  const po = spine?.film?.packagingOutline || {}, ov = tl.overall || {}, rowList = Object.values(rows), ref = k => range(rowList.map(x => x[k]));
  const film = {...view(all, {亮度色调:tone.全片}), 每分钟大字:r2(all.大字处数 / all.秒 * 60), 每分钟贴纸:r2(all.贴纸.length / all.秒 * 60), ...(all.音效已标注 ? {每分钟音效:r2(all.音效 / all.秒 * 60)} : {}),
    配乐:{...bgmOf(v.audio?.bgm), 配音响度LUFS:v.audio?.voiceLufs ?? null, 配乐响度LUFS:v.audio?.musicLufs ?? null, 全片伴奏平均dB:filmLoud ?? null, 说明:v.audio?.note || null},
    各段参照范围:{每秒字数:ref('每秒字数'), 平均句长:ref('平均句长'), 平均每画面秒:ref('平均每画面秒'), 有字镜头占比:ref('有字镜头占比'), 每10秒几处大字:ref('每10秒几处大字'), 每处几个字:ref('每处几个字'), 大字覆盖口播:ref('大字覆盖口播'), 每10秒贴纸:ref('每10秒贴纸')},
    包装参照:{挑词:ov.wording ? {...ov.wording, ...(ov.subtitle ? {和字幕的关系:ov.subtitle} : {})} : null, 每种字数在屏多久:ov.dwellByChars || null, 叠字和撤字:ov.stacking || null,
      强度档全片:po.intensityShare || null, 强度档按重拍和铺垫:po.intensityByPriority || null, 贴纸大小:readJson(S.stickerSizes)?.summary || null}};
  return {caseId, 版本:VERSION, 说明:'原片测量和已有拆解由代码算出，只给事实；数字是参照，不是目标。大字按“出现一次算一处”（原片逐格读出），画面数按代码量的实际切点',
    来源:{大字和贴纸:'原片逐格读出（keytext-timeline）', 音效:sfx ? `音效标注：${sfx.判定方式 || '人工确认'}（${sfx.confirmedAt?.slice(0, 10)}，${sfx.items.length} 处）` : '还没做音效标注', 画面数:'代码量的实际画面切点', 字号:'case.json 上屏大字框', 题材:'拆解的画面类型', 亮度色调:'原片抽帧量', 配乐:'伴奏音轨量', 强度档和手法:'案例蓝图（拆解原文）'},
    音效标注:sfx?.confirmedAt || null, 全片:film, 段:rows};
}

/** 读案例原子数据：存好的版本对、来源和代码都没改过就直接读，不然重算并存下。 */
export async function caseFacts(caseId) {
  if (!env().cases[caseId]) throw new Error(`没有登记案例 ${caseId}`);
  const S = sourcesOf(caseId), file = path.join(ROOT, 'case-library', caseId, 'case-facts.json');
  const newest = Math.max(...[S.caseFile, S.blueprint, S.timeline, S.stickerSizes, S.visualCuts, S.music, S.sfx, ...S.code].filter(Boolean).map(f => (fs.existsSync(f) ? fs.statSync(f).mtimeMs : 0)));
  const sfxAt = sfxAnnotations(S.sfx)?.confirmedAt || null;
  if (fs.existsSync(file) && fs.statSync(file).mtimeMs >= newest) { const cached = readJson(file); if (cached?.版本 === VERSION && cached?.段 && (cached.音效标注 || null) === sfxAt) return cached; }
  const value = await compute(caseId);
  writeJson(file, {...value, 算出时间:new Date().toISOString()});
  return value;
}

/** 几段合并（本片一段对应案例几段时）：按计数相加重算，和单段同一口径。 */
export function combineFacts(facts, ids) {
  const rows = ids.map(id => facts.段[id]).filter(Boolean);
  if (!rows.length) return null;
  if (rows.length === 1) return strip(rows[0]);
  const sum = {音效已标注:0, 音效:0, 音效跟着:{}, 音效声音:{}, 带音效的大字:0, 带音效的贴纸:0, 秒:0, 镜头数:0, 画面数:0, 口播字数:0, 句数:0, 句字数:0, 题材秒:{}, 单画面:0, 多画面:0, 截图资料这类镜头:0, 有字镜头数:0, 大字处数:0, 大字字数:0, 大字在屏秒:0, 大字颜色:{}, 大字位置:{}, 大字入场:{}, 和别的字同屏:0, 口播字_覆盖:0, 被大字覆盖:0, 字号:[], 贴纸:[], 有贴纸镜头数:0, 有音效镜头数:0};
  for (const {_计数:c} of rows) for (const [k, x] of Object.entries(c)) { if (Array.isArray(x)) sum[k].push(...x); else if (x && typeof x === 'object') for (const [kk, n] of Object.entries(x)) add(sum[k], kk, n); else sum[k] += x || 0; }
  const strength = rows.reduce((a, r) => { for (const [k, n] of Object.entries(r.入场强度档 || {})) add(a, k, n); return a; }, {});
  return {段:ids.join('+'), 作用:rows.map(r => r.作用).join(' / '), ...view(sum, {强度档:strength, 手法:rows.flatMap(r => r.主要表现手法 || []), 包装做法:rows.flatMap(r => r.包装做法 || [])})};
}

/** 案例里人确认过的每一处音效（没标注返回 null）：[{秒, 段, 跟着, 声音:{编号,名字}|{类别}, 把握}]。 */
export const caseSfx = caseId => sfxAnnotations(path.join(ROOT, 'case-library', caseId, 'sfx-annotations.json'))?.items || null;

/** 给 Agent 看时去掉内部计数。 */
export const strip = row => (row ? Object.fromEntries(Object.entries(row).filter(([k]) => !k.startsWith('_'))) : row);
