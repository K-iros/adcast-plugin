// 对照工具：把本片和参考案例对应的段落或镜头并排，给 Agent 自评用（每一步“做 → 代码检查 → 对照案例 → 只改差的”里的“对照”）。
// 六种：总纲、脚本、分镜、单镜画面、包装、全片。文字类出并排表，画面类出并排拼图，另附统计对照。
// 代码只并排、只算数，不判好坏；差在哪由 Agent 看了自己写进 workspace.record（kind=review）。
// 本片第几段对应案例哪几段，以总纲为准（workspace.save_outline 的 caseParagraphs）。
import fs from 'node:fs';
import path from 'node:path';
import {serve, withImages} from './lib/mcp.mjs';
import {family, alias, combine} from './lib/family.mjs';
import {readState, readJson, caseValue, caseEntry, resolveFromRoot, studioImport, env, task, RUN_DIR, stateFile, ROOT} from './lib/env.mjs';
import {frameAt, contactSheet} from './lib/media.mjs';
import {visualFrame as frameOfShot, withPackaging, withLayers, settledFraction} from './lib/preview.mjs';
import {spawnSync} from 'node:child_process';
import {paragraphStats} from './lib/picture.mjs';
import {packagingRefs} from './lib/packaging-refs.mjs';
import {caseFacts, combineFacts} from './lib/case-facts.mjs';
import {currentOutline} from './lib/outline.mjs';
import {scriptWriterOn} from './lib/spoken.mjs';
import {filmMixTable} from './lib/picture-mix.mjs';
import {BLOCKS, caseOutlineBlocks, ourOutlineBlocks, blocksObject, asText} from './lib/outline-blocks.mjs';
// v2.9.16：每个对照工具最上面放本片总纲里和这一步有关的块，自评先对这几块的方向
const outlineBlock = keys => ({总纲这一块:blocksObject(currentOutline()?.film, keys), 对总纲:'先看产出和上面这几块的方向对不对得上；对不上就在自评的 outline_check 写原因，或回去改'});
import {STORYBOARD_FILE, caseRefs, materialsOf, SOURCE_NAME, planOf} from './lib/storyboard.mjs';
import {logViewed} from './lib/viewed.mjs';
import {pathToFileURL} from 'node:url';
import {WEIGHTS, skeletonDiff, skeletonDirection} from './lib/composition.mjs';
import {actualComp, actualAssembly} from './lib/assembly.mjs';
import {filmDensity, shotHasSound, shotHasSticker, frequencyVsCase} from './lib/packaging-density.mjs';

const FPS = 30;
const r2 = n => Math.round(n * 100) / 100;
const tmp = () => path.join(RUN_DIR, 'tmp', 'compare');
const spoken = text => Array.from(String(text || '')).filter(ch => /[\p{L}\p{N}]/u.test(ch)).length;
const clauses = text => String(text || '').split(/[，。！？；、,.!?;：:\n…—]+/u).map(spoken).filter(n => n > 0);
const avg = list => (list.length ? r2(list.reduce((a, b) => a + b, 0) / list.length) : 0);
const short = (text, n = 60) => { const s = String(text || '').replace(/\s+/gu, ' ').trim(); return s.length > n ? `${s.slice(0, n)}…` : s; };

// ---- 案例 ----
const theCase = () => {
  const v = caseValue(), e = caseEntry();
  if (!v) throw new Error('这次任务没有主案例');
  return {v, e, spine:e.blueprint ? readJson(resolveFromRoot(e.blueprint)) : null, cards:readJson(path.join(e.dir, 'packaging-cards.json')) || {}};
};
const caseShotsOf = (c, pids) => c.v.shots.filter(s => pids.includes(s.paragraph));
const caseSpine = (c, pid) => (c.spine?.paragraphs || []).find(p => p.id === pid) || null;
const caseCardPara = (c, pid) => (c.v.caseCard?.paragraphs || []).find(p => p.id === pid) || null;
function caseFrame(c, t, width, tag = '') {
  const dir = c.e.frames10fps ? resolveFromRoot(c.e.frames10fps) : null;
  let src = dir ? path.join(dir, `f${String(Math.max(1, Math.round(t * 10) + 1)).padStart(5, '0')}.jpg`) : null;
  if (!src || !fs.existsSync(src)) { const s = c.v.shots.find(x => x.start <= t && t < x.end) || c.v.shots.at(-1); src = path.join(c.e.dir, s.hd || s.frame); }
  return frameAt(src, 0, path.join(tmp(), `case-${Math.round(t * 10)}-${width}${tag}.jpg`), width);
}
/** 案例一镜字落定时的样子：有样张用样张，没有就取镜尾前 0.2 秒。 */
function caseSettled(c, s, width) {
  const sample = path.join(c.e.dir, 'sample-frames', 'settled', `${s.id}.jpg`);
  return fs.existsSync(sample) ? frameAt(sample, 0, path.join(tmp(), `settled-${s.id}-${width}.jpg`), width) : caseFrame(c, Math.max(s.start, s.end - 0.2), width);
}

// ---- 本片 ----
const outline = () => { const o = currentOutline(); if (!o) throw new Error('还没有总纲：先用 workspace.save_outline 存（本片每段对应案例哪几段以总纲为准）'); return o; };
const ourPara = no => { const p = outline().paragraphs.find(x => Number(x.no) === Number(no)); if (!p) throw new Error(`总纲里没有第 ${no} 段（共 ${outline().paragraphs.length} 段）`); return p; };
const ourShots = no => (readState('shots.json')?.shots || []).filter(s => no == null || Number(s.paragraph) === Number(no));
const scriptParas = () => readState('voice.json')?.paragraphs || readState('script.json')?.paragraphs || null;
const storyboard = () => readJson(stateFile(STORYBOARD_FILE), {version:0, shots:{}});
const filmVersion = version => { const f = readState('film.json'); const list = f?.versions || []; return version ? list.find(v => v.version === version) : list.at(-1); };
const visualFrame = (shot, fraction, width) => frameOfShot(shot, fraction, width, tmp());
/** 本片成片里一镜的字落定时刻：最后一处字出来后 0.4 秒，不晚于镜尾前 0.2 秒。 */
function settledTime(s) {
  const p = readState(`packaging/${s.id}.json`), starts = (p?.resolved?.elements || []).map(e => e.startFrame);
  const local = starts.length ? Math.max(...starts) + 12 : (s.endFrame - s.startFrame) / 2;
  return (s.startFrame + Math.min(local, s.endFrame - s.startFrame - 6)) / FPS;
}

// ---- 画面构成和“像不像课件”的三个数：tools/lib/picture.mjs ----
/** 分镜是 v2.3 的结构化映射就按题材统计，旧格式按画面素材统计。 */
const statsOf = (rows, caseShots, mix = null, extra = {}) => paragraphStats(rows, caseShots, theCase().v.shots.map(s => s.visualSystem), mix, extra);
// 案例合成拆解（v2.8，tools/lib/case-composition.mjs）：有就用，没有（还没拆）就按旧字段看
let compLib;
async function caseComposition() {
  if (compLib === undefined) { try { compLib = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'case-composition.mjs')).href); } catch { compLib = null; } }
  if (!compLib) return null;
  const all = compLib.loadComposition(theCase().e.id);
  return all ? {shot:id => all.shots?.[id] || null, describe:comp => (compLib.describeComposition ? compLib.describeComposition(comp) : comp)} : null;
}
/** 本片一镜的合成方案，精简成好读的样子（和案例拆解并排看）。 */
const planView = p => ({效果:p.effect, 那一招:p.device + (p.deviceWhy ? `（和案例不一样：${p.deviceWhy}）` : ''), 意思靠:WEIGHTS[p.weight] || p.weight,
  元素:(p.elements || []).map(e => `${e.layer === '底' ? '底' : '叠'}·${e.kind}${e.genre ? `［${e.genre}］` : ''}：${e.content}｜位置 ${e.position || '—'}｜${e.at ? `念到「${e.at}」出` : '一开始就在'}｜作用 ${e.role}${e.sound ? '｜带音效' : ''}`), 为什么这样合成:p.why});
const DEVIATION_NOTE = '明显偏离只标出来，不拦；改不改你判断：观众能感觉到才算差距，本片材料不同造成的偏离写清原因即可';

// ---- 包装统计 ----
let measure = null;
const measureKeyText = async (text, words) => { measure ||= (await studioImport('pipeline-studio/lib/case-packaging.mjs')).measureKeyText; return measure(text, words); };
async function ourPackagingStats(shots) {
  const seconds = shots.reduce((a, s) => a + s.seconds, 0), out = {镜头:shots.length, 秒:r2(seconds), 有字镜头:0, 处:0, 字:0, 口播字:0, 被大字覆盖:0, 贴纸:0, 音效:0, 有音效的镜头:0, 有贴纸的镜头:0, 强度档:{quiet:0, accent:0, strong:0}, 角色:{}, 样式:{}, 没定包装:[]};
  for (const s of shots) {
    const p = readState(`packaging/${s.id}.json`);
    if (!p) { out.没定包装.push(s.id); continue; }
    const els = p.resolved?.elements || [], texts = els.filter(e => e.type === 'text');
    const cover = await measureKeyText(s.text, texts.map(e => e.text));
    out.口播字 += cover.spokenChars; out.被大字覆盖 += cover.matchedChars; out.处 += texts.length; out.字 += texts.reduce((a, e) => a + Array.from(e.text).length, 0); out.有字镜头 += texts.length ? 1 : 0;
    out.贴纸 += els.filter(e => e.type === 'sticker').length; out.音效 += els.filter(e => e.type === 'text' && e.soundEffectId).length + (p.resolved?.stickerSound || []).length;
    out.有音效的镜头 += shotHasSound(p) ? 1 : 0; out.有贴纸的镜头 += shotHasSticker(p) ? 1 : 0;
    for (const m of p.meta || []) { if (out.强度档[m.level] != null) out.强度档[m.level] += 1; out.角色[m.role] = (out.角色[m.role] || 0) + 1; }
    for (const e of texts) out.样式[e.styleId] = (out.样式[e.styleId] || 0) + 1;
  }
  return {镜头:out.镜头, 秒:out.秒, 有字镜头占比:out.镜头 ? r2(out.有字镜头 / out.镜头) : 0, 每10秒新出几处字:out.秒 ? r2(out.处 / out.秒 * 10) : 0, 每处几个字:out.处 ? r2(out.字 / out.处) : 0,
    大字覆盖口播:out.口播字 ? r2(out.被大字覆盖 / out.口播字) : 0, 强度档:out.强度档, 角色:out.角色, 样式:out.样式, 每10秒贴纸:out.秒 ? r2(out.贴纸 / out.秒 * 10) : 0, 带音效的元素:out.音效, 有音效的镜头:out.有音效的镜头, 有贴纸的镜头:out.有贴纸的镜头, ...(out.没定包装.length ? {还没定包装:out.没定包装} : {})};
}
/** 案例这几段的包装统计：直接取案例原子数据（和 case.read（what=facts） 同一份），不另算。 */
async function casePackagingStats(c, pids) {
  const x = combineFacts(await caseFacts(c.e.id), pids) || {};
  return {镜头:x.镜头数, 秒:x.秒, 有字镜头占比:x.有字镜头占比, 每10秒新出几处字:x.每10秒几处大字, 每处几个字:x.每处几个字, 大字覆盖口播:x.大字覆盖口播, 强度档:x.入场强度档 || null, 颜色:x.大字颜色,
    贴纸数:x.贴纸数, 每10秒贴纸:x.每10秒贴纸, 贴纸是什么:x.贴纸是什么, 音效:x.音效 || null, 做法:x.包装做法 || []};
}

const sheets = (images, name, title, cols = 4, width = 400) => {
  const out = [];
  for (let i = 0; i < images.length; i += 24) out.push({file:contactSheet(images.slice(i, i + 24), path.join(tmp(), `${name}-${Date.now() % 1e6}-${i}.jpg`), {cols, width, title:images.length > 24 ? `${title}（${i + 1}–${Math.min(images.length, i + 24)}）` : title})});
  return out;
};

// v2.9.39：脚本交给写手写时，导演的工具列表里不给 compare_script（第 1 步不设导演审稿，说明里写了导演还是会逐段对照，改成工具限制）。
// 这个工具只在“导演自己写脚本”那条路上用，第 2 步以后用不到，所以整场不给；写手自己不带 compare 工具。
const hideForDirector = name => name === 'compare_script' && scriptWriterOn() && process.env.AGENT_NAME === '导演';
export const TOOLS = [
  {name:'compare_outline', description:'总纲对照：全片总纲按块（全片创意策略、脚本总纲、分镜与画面总纲、包装总纲、配乐）本片和案例并排，再把本片每段的方向（作用、主旨、给脚本 / 分镜画面 / 包装的方向、偏离原因）和案例对应段的做法（作用、主旨、画面题材组成、主要表现手法、包装做法、贴纸数、节奏）并排；案例这段用了、本片方向里没提到的主要手法会标出来（按字面粗查，只标不拦）。另列案例说服路线、没用上的案例段、没分出去的产品事实。第 0 步对照自评用。',
    inputSchema:{type:'object', properties:{}},
    run: async () => {
      const c = theCase(), o = outline(), f = await caseFacts(c.e.id);
      const caseRow = id => { const card = caseCardPara(c, id), sp = caseSpine(c, id), x = f.段[id] || {};
        return {段:id, 作用:card?.role, 主旨:(sp?.mainIdea?.beats || []).map(b => b.idea).join(' / '), 秒:x.秒, 平均每画面秒:x.平均每画面秒, 画面题材组成:x.画面题材组成, 主要表现手法:x.主要表现手法, 包装做法:x.包装做法, 每10秒几处大字:x.每10秒几处大字, 贴纸数:x.贴纸数}; };
      // 没覆盖到的手法：案例这段占两成以上的画面题材，本片这段的分镜画面方向和全片表现策略里一个字面都没提到；案例这段有贴纸，本片包装方向没提贴纸或表情
      const STOP = new Set(['场景', '画面', '学生', '上的', '与表', '的讲', '底图', '展示', '证据', '与氛']);
      const mentions = (name, text) => { const a = Array.from(String(name)); for (let i = 0; i + 1 < a.length; i += 1) { const g = a[i] + a[i + 1]; if (!STOP.has(g) && /\p{Script=Han}{2}/u.test(g) && String(text).includes(g)) return true; } return false; };
      const gaps = [];
      for (const p of o.paragraphs) {
        const dir = [p.visuals, ourOutlineBlocks(o.film || {}).find(r => r.key === 'pictureAndStoryboard').内容].join(' '), mix = {};
        for (const id of p.caseParagraphs || []) for (const [k, v] of Object.entries(f.段[id]?.画面题材组成 || {})) mix[k] = Math.max(mix[k] || 0, v);
        for (const [k, v] of Object.entries(mix)) if (v >= 0.2 && !mentions(k, dir)) gaps.push(`第 ${p.no} 段：案例用了「${k}」（占 ${Math.round(v * 100)}%），本片方向里没提到`);
        const stickers = (p.caseParagraphs || []).reduce((a, id) => a + (f.段[id]?.贴纸数 || 0), 0);
        if (stickers > 0 && !/贴纸|表情|梗/u.test(String(p.packaging || ''))) gaps.push(`第 ${p.no} 段：案例这段有 ${stickers} 张贴纸，本片包装方向没提贴纸`);
      }
      const used = new Set(o.paragraphs.flatMap(p => p.caseParagraphs || []));
      const product = (env().products || {})[task().product], facts = product ? readJson(resolveFromRoot(product.file))?.facts || [] : [];
      const given = new Set(o.paragraphs.flatMap(p => p.facts || []));
      const caseBlocks = caseOutlineBlocks({film:c.spine?.film || {}, playbook:c.v.caseCard?.playbook, rhythm:c.v.caseCard?.rhythm, facts:f.全片}), ours = ourOutlineBlocks(o.film || {});
      return {总纲版本:o.version,
        全片总纲并排:[...BLOCKS.map(b => { const cb = caseBlocks.find(x => x.key === b.key); return {块:b.name, 本片:ours.find(x => x.key === b.key).内容, 案例:cb.内容, 案例这块的来源:cb.来源}; }), ...ours.filter(x => !BLOCKS.some(b => b.key === x.key)).map(x => ({块:x.块, 本片:x.内容}))],
        并排:o.paragraphs.map(p => ({本片:{段:p.no, 作用:p.role, 主旨:p.mainIdea, 事实:p.facts || [], 脚本方向:p.script, 分镜画面方向:p.visuals, 包装方向:p.packaging, ...(p.deviation ? {和案例不一样:p.deviation} : {})}, 案例:(p.caseParagraphs || []).map(caseRow)})),
        ...(gaps.length ? {没覆盖到的主要手法:gaps, 偏离怎么看:'按字面粗查，只标不拦：确实不用就在那段的 deviation 写原因；只是没写出来就补进方向'} : {}),
        案例段顺序:o.paragraphs.map(p => `${p.no}←${(p.caseParagraphs || []).join('+')}`).join('  '),
        没用上的案例段:(c.v.caseCard?.paragraphs || []).filter(p => !used.has(p.id)).map(p => `${p.id} ${p.role}`),
        没分出去的产品事实:facts.filter(x => !given.has(x.id)).map(x => `${x.id} ${x.text}`)};
    }},

  {name:'compare_script', description:'脚本对照：本片每段口播和案例对应段原口播（识别结果，错字照原文）并排，附每段字数、秒数、语速（字/秒）、平均句长（逗号句号之间几个字）和案例这段的句式。不给 paragraph 就全片每段的统计表（不带全文）。第 1 步对照自评用。',
    inputSchema:{type:'object', properties:{paragraph:{type:'integer', description:'本片第几段；不给就出全片统计'}}},
    run: async ({paragraph = null}) => {
      const c = theCase(), o = outline(), texts = scriptParas(), facts = await caseFacts(c.e.id);
      if (!texts) throw new Error('还没有脚本（shots.set_script 或 voice.synthesize）');
      const cps = facts.全片.每秒字数, plan = readState('plan-numbers.json');
      const row = p => {
        const text = texts[p.no - 1] || '', shots = ourShots(p.no), voiced = Boolean(readState('voice.json'));
        const sec = shots.length && voiced ? shots.reduce((a, s) => a + s.seconds, 0) : spoken(text) / cps;
        const cs = caseShotsOf(c, p.caseParagraphs || []), ctext = cs.map(s => s.asr).join(''), csec = cs.reduce((a, s) => a + s.seconds, 0);
        return {段:p.no, 作用:p.role, 本片:{字数:spoken(text), 秒:r2(sec), 秒的来源:voiced ? '配音实测' : `按案例语速 ${cps} 字/秒估`, 语速:sec ? r2(spoken(text) / sec) : 0, 平均句长:avg(clauses(text)), 句数:clauses(text).length, 字数上限:plan?.paragraphs?.find(x => x.no === p.no)?.字数上限 ?? null},
          案例:(x => ({段:(p.caseParagraphs || []).join('+'), 字数:x?.口播字数, 秒:x?.秒, 语速:x?.每秒字数, 平均句长:x?.平均句长, 句数:x?.句数}))(combineFacts(facts, p.caseParagraphs || [])),
          _text:text, _case:cs.map(s => `${s.id} ${s.asr}`), _patterns:(p.caseParagraphs || []).flatMap(id => caseCardPara(c, id)?.sentencePatterns || [])};
      };
      // 明显偏离：每段字数和 workspace.read（what=numbers） 算出的这段字数参照比，超过三成就标出来
      const flag = r => { const ref = r.本片.字数上限; if (!ref) return null; const n = r.本片.字数; return n > ref * 1.3 ? `字数 ${n}，比参照 ${ref} 多 ${Math.round((n / ref - 1) * 100)}%` : n < ref * 0.7 ? `字数 ${n}，比参照 ${ref} 少 ${Math.round((1 - n / ref) * 100)}%` : null; };
      if (paragraph == null) {
        const rows = o.paragraphs.map(row).map(({_text, _case, _patterns, ...x}) => ({...x, ...(flag(x) ? {明显偏离:flag(x)} : {})}));
        const all = texts.join('');
        return {...outlineBlock(['creativeStrategy', 'script']), 全片:{本片字数:spoken(all), 本片平均句长:avg(clauses(all)), 案例全片语速:facts.全片.每秒字数, 案例全片平均句长:facts.全片.平均句长}, 每段:rows,
          明显偏离:rows.filter(x => x.明显偏离).map(x => `第 ${x.段} 段：${x.明显偏离}`), 偏离怎么看:plan ? DEVIATION_NOTE : '还没用 workspace.read（what=numbers） 算每段字数参照，不标偏离', 说明:'要看某段全文并排，给 paragraph'};
      }
      const r = row(ourPara(paragraph));
      return {...outlineBlock(['creativeStrategy', 'script']), 段:r.段, 作用:r.作用, 统计:{本片:r.本片, 案例:r.案例}, ...(flag(r) ? {明显偏离:flag(r), 偏离怎么看:DEVIATION_NOTE} : {}), 本片口播:r._text, 案例原口播:r._case, 案例这段的句式:r._patterns, 总纲这段:{主旨:ourPara(paragraph).mainIdea, 事实:ourPara(paragraph).facts, 句式:ourPara(paragraph).sentencePattern}};
    }},

  {name:'compare_storyboard', description:'分镜对照（镜头合成方案）。不给 paragraph：全片画面占比表（全片和每段各题材实际占多少时长，和总纲画面组合那行、各段 visualMix 并排，标出偏得最多的段；收齐分镜后看一次）。给 paragraph：本片一段每镜的链（口播、要观众得到什么、参考的案例镜头）、案例那一镜怎么合成的（合成拆解）和本片这一镜的合成方案并排，加案例对应段每镜的截图；附统计：各题材几镜、占多少时长、同一画面最长连续多久，合成元素（底是视频、图片、纯色各几镜，平均每镜几层画面，有表情包、有大字、意思靠包装的镜头几个），都和案例对应段比，偏离明显的标出来（只标不拦）；这段的题材组合和总纲对不上的列为核心项。第 2 步对照自评用。',
    inputSchema:{type:'object', properties:{paragraph:{type:'integer', description:'本片第几段；不给就出全片画面占比表'}}},
    run: async ({paragraph = null}) => {
      // v2.9.21：不给 paragraph，出全片画面占比表（全片和每段实际占比，列在总纲画面组合那行和各段 visualMix 旁边，标出偏得最多的段）
      if (paragraph == null) { const o = outline(), sb0 = storyboard(); return {...outlineBlock(['pictureAndStoryboard']), ...filmMixTable({film:o.film, paragraphs:o.paragraphs, shots:ourShots(null), rowOf:id => sb0.shots[id]})}; }
      const c = theCase(), p = ourPara(paragraph), shots = ourShots(paragraph), sb = storyboard(), comps = await caseComposition();
      const rows = shots.map(s => { const r = sb.shots[s.id]; if (!r) return {镜:s.id, 秒:s.seconds, 口播:s.text.trim(), 分镜:'还没写'};
        if (r.plan) { const ref = caseRefs(r)[0], cc = comps?.shot(ref); return {镜:s.id, 秒:s.seconds, 口播:s.text.trim(), 要观众得到:r.audienceGets, 参考案例镜头:r.caseShot,
          案例那一镜怎么合成的:cc ? comps.describe(cc) : '（案例还没有合成拆解，看截图）', 本片合成方案:planView(r.plan),
          ...(cc ? {和案例骨架比:(() => { const d = skeletonDiff(r.plan, cc); return d.length ? `改了（${skeletonDirection(r.plan, cc)}）：${d.join('；')}｜原因：${r.plan.skeletonWhy || '还没写'}` : '保留了骨架'; })()} : {}), ...(r.realSource ? {真实来源要求:r.realSource} : {})}; }
        return r.mapping ? {镜:s.id, 秒:s.seconds, 口播:s.text.trim(), 要观众得到:r.audienceGets, 参考案例镜头:r.caseShot, 案例那一镜:r.mapping.case, 本片这一镜:r.mapping.ours, 为什么这样迁移:r.mapping.why, ...(r.realSource ? {真实来源要求:r.realSource} : {})}
          : {镜:s.id, 秒:s.seconds, 口播:s.text.trim(), 要观众得到:r.audienceGets, 参考案例镜头:r.caseShot, 映射逻辑:r.logic, 画面素材:(r.materials || r.layers || []).map(m => short(m.content, 80))}; });
      const total = shots.reduce((a, s) => a + s.seconds, 0) || 1;
      const cs = caseShotsOf(c, p.caseParagraphs || []), ctotal = cs.reduce((a, s) => a + s.seconds, 0) || 1;
      const ps = statsOf(shots.map(s => ({id:s.id, seconds:s.seconds, row:sb.shots[s.id]})), cs, p.visualMix || null, {caseComps:comps ? cs.map(x => ({comp:comps.shot(x.id)})).filter(x => x.comp) : null});
      const refsOutside = [...new Set(shots.flatMap(s => caseRefs(sb.shots[s.id])))].filter(id => !cs.some(x => x.id === id));
      const images = cs.map(s => ({file:caseFrame(c, (s.start + s.end) / 2, 360), label:`${s.id} ${s.seconds}s ${s.visualSystem}\n${s.asr}`}));
      logViewed(c.e.id, cs.map(s => s.id), 'compare_storyboard');
      const text = {...outlineBlock(['creativeStrategy', 'pictureAndStoryboard']), 段:paragraph, 对应案例段:p.caseParagraphs, 结构角色:p.role, 总纲给分镜画面的方向:p.visuals || p.pictureLogic || '', ...(p.visualMix ? {总纲的画面题材组合:p.visualMix.map(m => `${m.genre} ${Math.round(m.share * 100)}%`).join('、')} : {}), ...(ps.missing.length ? {还没写分镜的镜头:`${ps.missing.join('、')}（共 ${ps.missing.length} 镜，统计只算写了的；先用 read_storyboard 看是不是没存上）`} : {}), 本片分镜:rows,
        统计:{本片:ps.本片, 案例:ps.案例, 说明:'题材：案例按拆解的画面类型统计，本片按每镜底的题材统计；案例没有的题材单列为“本片新题材”', ...(ps.合成 ? {合成:ps.合成} : {})},
        ...(ps.core?.length ? {核心项_画面题材:ps.core} : {}),
        ...(ps.flags.length ? {明显偏离:ps.flags, 偏离怎么看:DEVIATION_NOTE} : {}),
        镜头数和镜长:{本片:`${shots.length} 镜，平均 ${r2(total / Math.max(1, shots.length))} 秒`, 案例:`${cs.length} 镜，平均 ${r2(ctotal / Math.max(1, cs.length))} 秒，实际换画面 ${cs.filter(s => !s.sameVisualAsPrevious).length} 次`},
        ...(refsOutside.length ? {引用了别段的案例镜头:refsOutside} : {}), 拼图:'案例对应段每镜中间一帧'};
      return withImages(text, sheets(images, `sb-p${paragraph}`, `案例 ${(p.caseParagraphs || []).join('+')}（本片第 ${paragraph} 段对照）`, 4, 360));
    }},

  {name:'compare_shot', description:'单镜画面对照：本片一镜现在的画面（开头、中间、结尾三帧，合成前）和它参考的案例镜头（同样三帧）上下并排，附这镜的分镜和案例那镜的口播、画面类型，以及这一段的统计（和案例对应段比，偏离明显的标出来）。第 3 步看生成或素材的画面时用。',
    inputSchema:{type:'object', properties:{shot_id:{type:'string'}, case_shot:{type:'string', description:'和案例哪一镜比，默认分镜里写的第一个参考镜头'}}, required:['shot_id']},
    run: async ({shot_id, case_shot = null}) => {
      const c = theCase(), s = ourShots(null).find(x => x.id === shot_id), comps = await caseComposition();
      if (!s) throw new Error(`没有镜头 ${shot_id}`);
      const row = storyboard().shots[shot_id], cid = case_shot || caseRefs(row)[0];
      const cs = c.v.shots.find(x => x.id === cid);
      if (!cs) throw new Error(`案例没有镜头 ${cid || '（分镜里没写参考镜头，给 case_shot）'}`);
      const ours = [0.1, 0.5, 0.9].map(f => ({file:visualFrame(s, f, 400), label:`本片 ${shot_id} ${Math.round(f * 100)}%`}));
      if (ours.some(x => !x.file)) return `${shot_id} 还没有画面（第 3 步出画面后再对照）`;
      const theirs = [cs.start + Math.min(0.15, cs.seconds * 0.1), (cs.start + cs.end) / 2, Math.max(cs.start, cs.end - 0.15)].map((t, i) => ({file:caseFrame(c, t, 400), label:`案例 ${cid} ${['开头', '中间', '结尾'][i]}`}));
      logViewed(c.e.id, [cid], 'compare_shot');
      const para = ourPara(s.paragraph), sb2 = storyboard(), own = ourShots(s.paragraph), ccs = caseShotsOf(c, para.caseParagraphs || []);
      // 合成统计：本片按实际搭出来的数（底、叠层、包装），案例按合成拆解数
      const ps = statsOf(own.map(x => ({id:x.id, seconds:x.seconds, row:sb2.shots[x.id]})), ccs, para.visualMix || null, {caseComps:comps ? ccs.map(x => ({comp:comps.shot(x.id)})).filter(x => x.comp) : null, ourComps:own.map(x => ({comp:actualComp(x.id, sb2.shots[x.id]?.plan)})).filter(x => x.comp)});
      const cc = comps?.shot(cid);
      return withImages({...outlineBlock(['pictureAndStoryboard']), 本片:{镜:shot_id, 口播:s.text.trim(), 分镜:row?.plan ? {链:{要观众得到:row.audienceGets, 参考案例镜头:row.caseShot}, 合成方案:planView(row.plan)} : (row || '还没写'), 实际搭了:actualAssembly(shot_id)},
        案例:{镜:cid, 口播:cs.asr, ...(cc ? {怎么合成的:comps.describe(cc)} : {画面类型:cs.visualSystem, 画面:cs.picture})},
        这一段的统计:{本片:ps.本片, 案例:ps.案例, ...(ps.合成 ? {合成:ps.合成} : {}), ...(ps.flags.length ? {明显偏离:ps.flags, 偏离怎么看:DEVIATION_NOTE} : {})}}, sheets([...ours, ...theirs], `shot-${shot_id}`, `上：本片 ${shot_id}　下：案例 ${cid}`, 3, 400));
    }},

  {name:'compare_visuals', description:'全片画面对照（第 3 步收尾自查，一两次看完全片）：按段拼图，每段一张，每镜一行——左边本片开头、中间、结尾三帧（合成前，含叠层），右边它参考的案例镜头开头、中间、结尾三帧；另给盲测图（每镜中间一帧，底部字幕带模糊、不标口播，意思靠包装的镜头不放）。文字列每镜口播和参考镜头。看哪些、怎么判你定；要改的镜头一次列出来、一起重做。段多时分两次看（paragraphs 给段号）。',
    inputSchema:{type:'object', properties:{paragraphs:{type:'array', items:{type:'integer'}, description:'看哪几段，不给就从第 1 段起尽量多给'}, blind:{type:'boolean', description:'要不要盲测图，默认要'}}},
    run: async ({paragraphs = null, blind = true}) => {
      const c = theCase(), sb = storyboard(), all = outline().paragraphs.map(p => Number(p.no)), want = (paragraphs?.length ? paragraphs.map(Number) : all).filter(no => all.includes(no));
      // 图片总量要控制住：一次最多 MAX_SHEETS 段（每段一张图，每帧缩到 W 宽），剩下的段写进返回，再调一次
      const MAX_SHEETS = 5, W = 200, take = want.slice(0, MAX_SHEETS), rest = want.slice(MAX_SHEETS), sheetsOut = [], rows = [], missing = [], blindImgs = [];
      for (const no of take) {
        const cells = [];
        for (const sh of ourShots(no)) {
          const cid = caseRefs(sb.shots[sh.id])[0], cs = cid && c.v.shots.find(x => x.id === cid);
          const ours = [0.1, 0.5, 0.9].map(fr => { const raw = visualFrame(sh, fr, W); return raw ? withLayers(sh, raw, fr, W) : null; });
          if (ours.some(x => !x)) { missing.push(sh.id); continue; }
          const theirs = cs ? [cs.start + Math.min(0.15, cs.seconds * 0.1), (cs.start + cs.end) / 2, Math.max(cs.start, cs.end - 0.15)].map(t => caseFrame(c, t, W)) : [];
          ours.forEach((file, i) => cells.push({file, label:`${sh.id} 本片${['开头', '中间', '结尾'][i]}`}));
          if (theirs.length) theirs.forEach((file, i) => cells.push({file, label:`案例 ${cid} ${['开头', '中间', '结尾'][i]}`}));
          else for (let i = 0; i < 3; i += 1) cells.push({file:ours[1], label:'（没写参考镜头）'});
          rows.push({镜:sh.id, 段:no, 口播:sh.text.trim(), 参考案例镜头:cid || '没写', ...(cs ? {案例口播:cs.asr} : {})});
          if (blind && planOf(sb.shots[sh.id])?.weight !== 'packaging') {
            const out = path.join(tmp(), `vis-blind-${sh.id}-${Date.now() % 1e6}.jpg`);
            spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', ours[1], '-filter_complex', '[0:v]split[a][b];[b]crop=iw:ih*0.24:0:ih*0.76,boxblur=24:4[m];[a][m]overlay=0:H*0.76', out]);
            blindImgs.push({file:fs.existsSync(out) ? out : ours[1], label:sh.id});
          }
        }
        if (cells.length) sheetsOut.push(...sheets(cells, `vis-p${no}`, `第 ${no} 段：每镜一行，左边本片开头/中间/结尾，右边参考的案例镜头开头/中间/结尾`, 6, W));
      }
      if (blind && blindImgs.length) sheetsOut.push(...sheets(blindImgs, 'vis-blind', '盲测：每镜中间一帧，底部字幕带模糊、不标口播——只看画面，能猜出这一镜在讲什么吗', 6, W));
      logViewed(c.e.id, rows.map(r => r.参考案例镜头).filter(x => x && x !== '没写'), 'compare_visuals');
      return withImages({...outlineBlock(['pictureAndStoryboard']), 看了:take.map(no => `第 ${no} 段`), ...(rest.length ? {还没看:`第 ${rest.join('、')} 段（再调一次，paragraphs 给这几段）`} : {}), ...(missing.length ? {还没有画面:missing} : {}), 每镜:rows,
        怎么用:'看完把要改的镜头一次列出来（哪一镜、哪里不对、照案例哪一镜改），一起重做；记一轮差距清单用 workspace.record（kind=review）（step 3）'}, sheetsOut);
    }},
  {name:'compare_packaging', description:'包装对照：本片一段每镜字落定时的样子（渲染前是包装预览：画面上叠大字和贴纸；渲染后是最新一版成片截图）和案例对应段每镜的包装样张并排，大字覆盖口播、每处几个字、贴纸数偏离明显的会标出来（只标不拦；全片有贴纸的镜头已到建议上限就不再标贴纸偏少），另把音效和贴纸的频率和案例并排（全片每分钟音效和贴纸、有音效 / 有贴纸的镜头占比，这一段和对应案例段的每 10 秒音效和贴纸，明显比案例密的标出来），再给全片有音效的镜头、有贴纸的镜头各几镜（整体建议各不超过全片镜头数的 1/3）和连着 3 镜以上都有贴纸的段落（都只提示），附每镜“原句 → 上屏词”两边对照和统计对照（有字镜头占比、每 10 秒新出几处字、每处几个字、大字覆盖口播、强度档、角色/颜色、样式、贴纸、音效）。第 4 步对照自评用（看包装预览，最后一次存包装之后要对照一轮，交付前编排器会查）；第 5 步合成后再用它看成片截图。',
    inputSchema:{type:'object', properties:{paragraph:{type:'integer', description:'本片第几段'}, version:{type:'string', description:'成片版本，默认最新'}}, required:['paragraph']},
    run: async ({paragraph, version = null}) => {
      const c = theCase(), p = ourPara(paragraph), shots = ourShots(paragraph), cs = caseShotsOf(c, p.caseParagraphs || []);
      // 只拿本次渲染出的版本对照；已有项目原来的成片不拿来比（那是上一版的情况，不给 Agent）
      const v = filmVersion(version), filmFile = v?.file || null, which = v ? `成片 ${v.version}` : null;
      const sb = storyboard();
      const refs = packagingRefs(c.e.id);
      const words = shots.map(s => { const pk = readState(`packaging/${s.id}.json`), m = pk?.input?.mapping; return {镜:s.id, 原句:s.text.trim(), ...(m ? {包装映射:`${refs?.roles?.[m.visual_role] || m.visual_role} · ${refs?.modes?.[m.mode] || m.mode} · 参考案例 ${m.case_shot}：${m.learned}`} : {}), 上屏:pk ? (pk.resolved?.elements || []).map(e => e.type === 'text' ? `${e.text}${pk.meta?.find(m => m.id === e.id) ? `（${pk.meta.find(m => m.id === e.id).role}/${pk.meta.find(m => m.id === e.id).level}）` : ''}` : `[贴纸 ${pk.resolved.emotions?.[e.id]?.emotion || ''}]`) : '还没定', ...(sb.shots[s.id]?.packagingIdea ? {分镜里的包装想法:sb.shots[s.id].packagingIdea} : {})}; });
      const caseWords = cs.map(s => ({镜:s.id, 原句:s.asr, 上屏:(s.keyText || []).map(k => `${k.text}（${k.color}）`), ...(c.cards[s.id]?.content ? {包装卡:c.cards[s.id].content} : {})}));
      const ourStats = await ourPackagingStats(shots), caseStats = await casePackagingStats(c, p.caseParagraphs || []);
      const caseStickers = caseStats.贴纸数 || 0, ourStickers = shots.reduce((a, s) => a + (readState(`packaging/${s.id}.json`)?.resolved?.elements || []).filter(e => e.type === 'sticker').length, 0);
      ourStats.贴纸数 = ourStickers;
      // 明显偏离：大字覆盖口播、每处几个字，和案例对应段比
      const flags = [];
      if (Math.abs(ourStats.大字覆盖口播 - caseStats.大字覆盖口播) >= 0.2 && (ourStats.大字覆盖口播 >= caseStats.大字覆盖口播 * 2 || ourStats.大字覆盖口播 <= caseStats.大字覆盖口播 * 0.5)) flags.push(`大字覆盖口播：本片 ${Math.round(ourStats.大字覆盖口播 * 100)}%，案例 ${Math.round(caseStats.大字覆盖口播 * 100)}%`);
      if (ourStats.每处几个字 && caseStats.每处几个字 && ((ourStats.每处几个字 >= caseStats.每处几个字 * 1.5 && ourStats.每处几个字 - caseStats.每处几个字 >= 2) || (ourStats.每处几个字 <= caseStats.每处几个字 * 0.6 && caseStats.每处几个字 - ourStats.每处几个字 >= 2))) flags.push(`每处几个字：本片 ${ourStats.每处几个字}，案例 ${caseStats.每处几个字}`);
      const ourSec = shots.reduce((a, s) => a + s.seconds, 0), caseSec = caseStats.秒 || 1, expect = caseStickers * ourSec / caseSec;
      const {counts:dc, ...density} = filmDensity(ourShots(null).map(s => s.id), id => readState(`packaging/${id}.json`));
      if (expect >= 1 && ourStickers <= expect * 0.5 && dc.sticker < dc.cap) flags.push(`贴纸偏少：本片 ${ourStickers} 张，按案例这段的密度约 ${Math.round(expect)} 张（贴纸意思不对就换一张，用 packaging.stickers 看候选）`);
      if (ourStickers >= Math.max(2, expect * 2)) flags.push(`贴纸偏多：本片 ${ourStickers} 张，按案例这段的密度约 ${Math.round(expect)} 张`);
      const text = {...outlineBlock(['packaging']), 段:paragraph, 对应案例段:p.caseParagraphs, 总纲给包装的方向:p.packaging, 本片用的:which || '还没渲染：用的是包装预览（画面上叠大字和贴纸的近似位置大小，不含动画）；渲染后再对照一次成片',
        音效和贴纸对照案例:frequencyVsCase({shots:ourShots(null), packagingOf:id => readState(`packaging/${id}.json`), paragraphs:outline().paragraphs || [], facts:await caseFacts(c.e.id), combine:combineFacts, only:paragraph}),
        全片音效和贴纸:density, 统计:{本片:ourStats, 案例:caseStats}, ...(flags.length ? {明显偏离:flags, 偏离怎么看:DEVIATION_NOTE} : {}), 原句到上屏词:{本片:words, 案例:caseWords}};
      const images = [];
      if (filmFile && fs.existsSync(filmFile)) for (const s of shots) images.push({file:frameAt(filmFile, settledTime(s), path.join(tmp(), `pk-${path.basename(filmFile, '.mp4').slice(-12)}-${s.id}.jpg`), 400), label:`本片 ${s.id}\n${s.text.trim()}`});
      else for (const s of shots.slice(0, 24)) { const f = settledFraction(s), base = visualFrame(s, f, 400); if (base) images.push({file:withPackaging(s, base, f, 400), label:`本片 ${s.id}（预览）\n${s.text.trim()}`}); }
      const caseImages = cs.map(s => ({file:caseSettled(c, s, 400), label:`案例 ${s.id}\n${s.asr}`}));
      // 逐镜并排（v2.7）：本片这一镜和包装映射里参考的那一镜案例样张左右放
      const pairs = [];
      for (const s of shots) {
        const ref = readState(`packaging/${s.id}.json`)?.input?.mapping?.case_shot, mine = images.find(x => x.label.startsWith(`本片 ${s.id}`)), caseShot = ref && c.v.shots.find(x => x.id === ref);
        if (!mine || !caseShot) continue;
        const sample = refs?.frame(ref);
        pairs.push(mine, {file:sample ? frameAt(sample, 0, path.join(tmp(), `pkref-${ref}-400.jpg`), 400) : caseSettled(c, caseShot, 400), label:`参考案例 ${ref}\n${caseShot.asr}`});
      }
      logViewed(c.e.id, [...cs.map(s => s.id), ...pairs.filter(x => x.label.startsWith('参考案例')).map(x => x.label.split(/\s/u)[1])], 'compare_packaging');
      return withImages(text, [...(pairs.length ? sheets(pairs, `pk-pairs-p${paragraph}`, `逐镜并排：本片（${which || '包装预览'}）｜包装映射参考的案例样张`, 2, 400) : []),
        ...(images.length && !pairs.length ? sheets(images, `pk-our-p${paragraph}`, `本片第 ${paragraph} 段（${which || '包装预览'}，字落定时）`) : []), ...sheets(caseImages, `pk-case-p${paragraph}`, `案例 ${(p.caseParagraphs || []).join('+')} 包装样张（没有样张的取镜尾）`)]);
    }},

  {name:'compare_film', description:'全片对照：不给 paragraph 出全片每段统计表（秒数、镜头数、平均镜长、大字覆盖口播，本片和案例对应段并排）；给 paragraph 再加这段成片每镜一张和案例对应段每镜一张的并排拼图。第 5 步对照自评用。',
    inputSchema:{type:'object', properties:{paragraph:{type:'integer'}, version:{type:'string'}}},
    run: async ({paragraph = null, version = null}) => {
      const c = theCase(), o = outline(), v = filmVersion(version);
      const rows = [];
      for (const p of o.paragraphs.filter(x => paragraph == null || x.no === paragraph)) {
        const shots = ourShots(p.no), cs = caseShotsOf(c, p.caseParagraphs || []), sec = shots.reduce((a, s) => a + s.seconds, 0), csec = cs.reduce((a, s) => a + s.seconds, 0);
        const ourPk = await ourPackagingStats(shots), casePk = await casePackagingStats(c, p.caseParagraphs || []);
        rows.push({段:p.no, 作用:p.role, 本片:{秒:r2(sec), 镜头:shots.length, 平均镜长:r2(sec / Math.max(1, shots.length)), 大字覆盖口播:ourPk.大字覆盖口播, 每10秒新出几处字:ourPk.每10秒新出几处字},
          案例:{段:(p.caseParagraphs || []).join('+'), 秒:r2(csec), 镜头:cs.length, 平均镜长:r2(csec / Math.max(1, cs.length)), 大字覆盖口播:casePk.大字覆盖口播, 每10秒新出几处字:casePk.每10秒新出几处字}});
      }
      const text = {...outlineBlock(BLOCKS.map(b => b.key)), 成片:v ? `${v.version}（${v.seconds} 秒）` : '还没有成片', 每段:rows};
      if (paragraph == null || !v) return text;
      const p = ourPara(paragraph), cs = caseShotsOf(c, p.caseParagraphs || []);
      const ours = ourShots(paragraph).map(s => ({file:frameAt(v.file, settledTime(s), path.join(tmp(), `film-${v.version}-${s.id}.jpg`), 360), label:`本片 ${s.id}\n${s.text.trim()}`}));
      const theirs = cs.map(s => ({file:caseFrame(c, (s.start + s.end) / 2, 360), label:`案例 ${s.id}\n${s.asr}`}));
      logViewed(c.e.id, cs.map(s => s.id), 'compare_film');
      return withImages(text, [...sheets(ours, `film-our-p${paragraph}`, `本片第 ${paragraph} 段（${v.version}）`, 4, 360), ...sheets(theirs, `film-case-p${paragraph}`, `案例 ${(p.caseParagraphs || []).join('+')}`, 4, 360)]);
    }},
].filter(t => !hideForDirector(t.name));
// v3.0 工具家族：对照只挂 compare，step 选对照哪一步（导演看不到的那几种照旧不挂）
{
  const routes = Object.fromEntries(Object.entries({
    outline:{service:'self', tool:'compare_outline', say:'总纲和案例总纲并排。'},
    script:{service:'self', tool:'compare_script', say:'本片每段口播和案例原口播并排，附字数、语速、句长对照。'},
    storyboard:{service:'self', tool:'compare_storyboard', say:'不给 paragraph 是全片画面占比表；给段号是这段每镜和案例对应镜头并排。'},
    shot:{service:'self', tool:'compare_shot', say:'一镜的画面和案例那一镜并排。'},
    visuals:{service:'self', tool:'compare_visuals', say:'全片画面和案例并排。'},
    packaging:{service:'self', tool:'compare_packaging', say:'包装预览（渲染前）或成片截图（渲染后），和案例样张并排，附每段统计对照。'},
    film:{service:'self', tool:'compare_film', say:'成片和案例逐段并排。'},
    packaging_stats:{service:'packaging', tool:'packaging_stats', say:'本片和案例的大字、贴纸、音效频率并排，全片和每段。'},
  }).filter(([, r]) => r.service !== 'self' || TOOLS.some(t => t.name === r.tool)));
  const fam = await family({name:'compare', key:'step', local:TOOLS, intro:'和案例对照（自评用）。step 选对照哪一样；参数说明里标了哪种用。第二轮自评起给 changed_only=true，只看上一轮改过的。', routes});
  // v3.1：自评第二轮起只对照上一轮改过的段或镜（changed_only）。改过哪些由代码按存稿记录算；会被局部改动带着变的全片统计照样附上
  fam.inputSchema.properties.changed_only = {type:'boolean', description:'true：只对照这一步上次自评之后改过的段（代码按存稿记录算），没改的不再看；全片统计照样附上'};
  const fullRun = fam.run;
  fam.run = async (args = {}) => {
    if (!args.changed_only) return fullRun(args);
    const {changed_only, ...rest} = args;
    return changedOnly(rest, fullRun);
  };
  TOOLS.push(fam);
}

/** 这一步上次自评之后改过哪些镜、哪几段（按存稿记录：分镜存稿、落画面、生成、存包装）。没自评过返回 null。 */
const STEP_OF = {outline:0, script:1, storyboard:2, shot:3, visuals:3, packaging:4, film:5};
const logLines = name => { const f = stateFile(name); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []; };
export function changedSinceReview(step) {
  const last = logLines('self-reviews.jsonl').filter(r => Number(r.step) === step).at(-1)?.at;
  if (!last) return null;
  const after = (name, f = () => true) => logLines(name).filter(e => e.at > last && f(e));
  const storyboard = after('docs.jsonl', e => e.name === 'storyboard').flatMap(e => e.shots || []);
  const visuals = [...after('visuals.jsonl'), ...after('generations.jsonl', e => e.status === 'done'), ...after('images.jsonl')].map(e => e.shotId).filter(Boolean);
  const packaging = after('packaging.jsonl').map(e => e.shotId).filter(Boolean);
  const shots = [...new Set(step === 2 ? storyboard : step === 3 ? visuals : step === 4 ? packaging : step === 5 ? [...storyboard, ...visuals, ...packaging] : [])];
  const paraOf = new Map((readState('shots.json')?.shots || []).map(s => [s.id, s.paragraph]));
  return {last, shots, paragraphs:[...new Set(shots.map(id => paraOf.get(id)).filter(p => p != null))].sort((a, b) => a - b)};
}
async function changedOnly(args, fullRun) {
  const step = args.step, no = STEP_OF[step];
  const ch = no == null || no < 2 ? null : changedSinceReview(no);
  if (!ch) return combine([{label:no == null || no < 2 ? '这一样不分段，照常全看' : '这一步还没有自评过，照常全看', value:await fullRun(args)}]);
  const when = ch.last.slice(11, 16), stats = step === 'storyboard' || step === 'visuals' || step === 'shot' ? {step:'storyboard'} : {step:'packaging_stats'};
  const statsPart = {label:'全片统计（局部改动会带着变，每轮照看）', value:await fullRun(stats)};
  if (!ch.paragraphs.length) return combine([{label:`上次自评（${when}）之后这一步没有改过`, value:'没改的不再对照。'}, statsPart]);
  const head = {label:`只对照上次自评（${when}）之后改过的：第 ${ch.paragraphs.join('、')} 段（${ch.shots.length} 镜：${ch.shots.slice(0, 12).join('、')}${ch.shots.length > 12 ? ' 等' : ''}）`, value:'没改的段不再看。'};
  const parts = step === 'visuals' ? [{label:'改过的段', value:await fullRun({...args, paragraphs:ch.paragraphs})}] : [];
  if (step === 'shot') for (const id of ch.shots.slice(0, 8)) parts.push({label:id, value:await fullRun({...args, shot_id:id})});
  else if (step !== 'visuals') for (const p of ch.paragraphs) parts.push({label:`第 ${p} 段`, value:await fullRun({...args, paragraph:p})});
  return combine([head, ...parts, statsPart]);
}
serve({name:'compare', tools:TOOLS});
