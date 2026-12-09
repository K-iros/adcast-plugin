// 画面构成和“像不像课件”的统计（纯代码，只算数、只标偏离，不拦）：分镜对照、单镜对照共用。
// 主画面四类：人物或实拍 / 生成场景 / 真实图片 / 整屏字卡。
//   本片按每镜的画面素材分：主画面是 Seedance 或图片生成 → 生成场景；素材库 → 人物或实拍（内容写到截图、资料这类 → 真实图片）；只有代码渲染 → 整屏字卡。
//   案例没有现成的分类，按画面性质（mediumHint）和画面描述粗分，可能不准，以截图为准。
// 三个数：整屏字卡占比（按时长）、同一主画面最长连续多久（秒、镜）、画面上的字（代码渲染素材里写的字数）。另给单画面、多画面各几镜。
const EVIDENCE = /截图|证据|证书|成绩单|喜报|报告|试卷|题页|题卡|资料|页面|海报|检测|成分|聊天|评论区|单据|票据|包装盒|说明书/u;
const TEXTCARD = /纯黑底|黑底.{0,6}字|文字过场|字卡|只有文字|纯文字/u;
const SAME = /沿用上一镜|同一张|同一个画面|同一画面|画面不变|继续上一镜|延续上一镜|接着上一镜/u;
import {materialsOf, genreOf, planOf} from './storyboard.mjs';
import {compositionStats, compositionFlags, PICTURE_KINDS} from './composition.mjs';
export const KINDS = ['人物或实拍', '生成场景', '真实图片', '整屏字卡'];
// 案例一镜是不是多个画面素材：写了画中画、分屏、拼贴、并列，或者写了“左/右侧放着截图、照片、卡片”这类第二张画面
const MULTI_WORDS = /画中画|分屏|拼贴|并列|左右两|上下两|前后对比/u, SIDE = /(左侧|右侧|左边|右边|一侧)/u, SECOND = /(截图|照片|卡|图片|海报|证书|试卷|成绩|肖像|人像|抠图)/u, PLACE = /(放|贴|配|出现|并排|叠)/u;
const spoken = text => Array.from(String(text || '')).filter(ch => /[\p{L}\p{N}]/u.test(ch)).length;
const r2 = n => Math.round(n * 100) / 100;

export function caseKind(s) {
  const t = [s.visualSystem, s.picture].join(' ');
  if (TEXTCARD.test(t)) return '整屏字卡';
  if (EVIDENCE.test(t)) return '真实图片';
  return s.mediumHint === '真实' ? '人物或实拍' : '生成场景';
}
export function ourKind(row) {
  const ms = materialsOf(row);
  if (!ms.length) return null;
  const main = ms.find(m => m.source !== 'code');
  if (!main) return '整屏字卡';
  if (main.source === 'seedance' || main.source === 'image_gen') return '生成场景';
  return EVIDENCE.test(String(main.content || '')) ? '真实图片' : '人物或实拍';
}
export const caseMulti = s => { const t = String(s.picture || ''); return MULTI_WORDS.test(t) || (SIDE.test(t) && SECOND.test(t) && PLACE.test(t)); };
const bigrams = t => { const a = Array.from(String(t || '').replace(/[^\p{L}\p{N}]/gu, '')); const s = new Set(); for (let i = 0; i + 1 < a.length; i += 1) s.add(a[i] + a[i + 1]); return s; };
// 先去掉两镜共同的开头（比如每镜都写的生成时长说明），再比剩下的描述像不像
const dropCommonPrefix = (a, b) => { const x = Array.from(String(a || '')), y = Array.from(String(b || '')); let i = 0; while (i < x.length && i < y.length && x[i] === y[i]) i += 1; return [x.slice(i).join(''), y.slice(i).join('')]; };
const similar = (a, b) => { const [p, q] = dropCommonPrefix(String(a || '').replace(/\d+(\.\d+)?/gu, ''), String(b || '').replace(/\d+(\.\d+)?/gu, '')); const x = bigrams(p), y = bigrams(q); if (!x.size || !y.size) return 0; let n = 0; for (const g of x) if (y.has(g)) n += 1; return n / (x.size + y.size - n); };
/** 本片相邻两镜是不是同一个主画面：都只有代码渲染（整屏字卡）；或者主画面来源相同，且内容写着沿用、或内容很像。 */
function sameMain(prev, cur) {
  if (ourKind(prev) === '整屏字卡' && ourKind(cur) === '整屏字卡') return true;
  const a = materialsOf(prev)[0], b = materialsOf(cur)[0];
  if (!a || !b) return false;
  return a.source === b.source && (SAME.test(String(b.content || '')) || similar(a.content, b.content) >= 0.6);
}
function longestRun(items, same) {
  let best = {秒:0, 镜:0}, cur = null;
  items.forEach((it, i) => {
    if (i > 0 && same(items[i - 1], it)) { cur.秒 += it.seconds; cur.镜 += 1; } else cur = {秒:it.seconds, 镜:1};
    if (cur.秒 > best.秒) best = {...cur};
  });
  return {秒:r2(best.秒), 镜:best.镜};
}

/** 一段的画面构成和三个数。ours：[{seconds, row}]（按镜头顺序）；theirs：案例这几段的镜头。 */
export function pictureStats(ours, theirs) {
  const share = pairs => { const tot = pairs.reduce((a, [, s]) => a + s, 0) || 1, o = Object.fromEntries(KINDS.map(k => [k, 0])); for (const [k, s] of pairs) if (k) o[k] += s; return Object.fromEntries(KINDS.map(k => [k, r2(o[k] / tot)])); };
  const count = kinds => Object.fromEntries(KINDS.map(k => [k, kinds.filter(x => x === k).length]));
  const ourKinds = ours.map(x => ourKind(x.row)), caseKinds = theirs.map(caseKind);
  const cardText = ours.flatMap(x => materialsOf(x.row).filter(m => m.source === 'code').map(m => String(m.content || '')));
  const cardShots = ours.filter(x => materialsOf(x.row).some(m => m.source === 'code')).length;
  const multi = ours.filter(x => materialsOf(x.row).length > 1).length;
  const ourStats = {各类几镜:count(ourKinds), 各类时长占比:share(ours.map((x, i) => [ourKinds[i], x.seconds])), 整屏字卡占比:share(ours.map((x, i) => [ourKinds[i], x.seconds]))['整屏字卡'],
    单画面和多画面:{单画面:ours.length - multi, 多画面:multi},
    同一主画面最长连续:longestRun(ours.map(x => ({...x.row, seconds:x.seconds})), (a, b) => sameMain(a, b)),
    画面上的字:{有代码渲染的镜头:cardShots, 每镜平均字数:cardShots ? Math.round(cardText.reduce((a, t) => a + spoken(t), 0) / cardShots) : 0, 写了提问或判断的素材:cardText.filter(t => /[？?]|吗[，。]|我的|你会|怎么办/u.test(t)).length}};
  const caseMultiN = theirs.filter(caseMulti).length;
  const caseStats = {各类几镜:count(caseKinds), 各类时长占比:share(theirs.map((s, i) => [caseKinds[i], s.seconds])), 整屏字卡占比:share(theirs.map((s, i) => [caseKinds[i], s.seconds]))['整屏字卡'],
    单画面和多画面:{单画面:theirs.length - caseMultiN, 多画面:caseMultiN, 说明:'按画面描述代码粗分'},
    同一主画面最长连续:longestRun(theirs.map(s => ({...s, seconds:s.seconds})), (a, b) => Boolean(b.sameVisualAsPrevious)),
    画面上的字:'案例的字算在包装层（大字），没有单独量画面上的字；用整屏字卡占比和截图对照'};
  const flags = [];
  for (const k of KINDS) if (Math.abs(ourStats.各类时长占比[k] - caseStats.各类时长占比[k]) >= 0.3) flags.push(`${k}：本片 ${Math.round(ourStats.各类时长占比[k] * 100)}%，案例 ${Math.round(caseStats.各类时长占比[k] * 100)}%`);
  if (ourStats.整屏字卡占比 - caseStats.整屏字卡占比 >= 0.2) flags.push(`整屏字卡明显多：本片 ${Math.round(ourStats.整屏字卡占比 * 100)}%，案例 ${Math.round(caseStats.整屏字卡占比 * 100)}%（把字全去掉还剩能看的画面吗？）`);
  if (ours.length && multi / ours.length - caseMultiN / Math.max(1, theirs.length) >= 0.3) flags.push(`多画面镜头明显多：本片 ${multi}/${ours.length} 镜，案例 ${caseMultiN}/${theirs.length} 镜（默认一镜一个画面素材）`);
  const a = ourStats.同一主画面最长连续, b = caseStats.同一主画面最长连续;
  if (a.秒 >= Math.max(b.秒 * 1.5, b.秒 + 4)) flags.push(`同一主画面连着撑太久：本片最长 ${a.秒} 秒、${a.镜} 镜，案例最长 ${b.秒} 秒、${b.镜} 镜（切镜时画面要变，不能只在同一张板上加字）`);
  if (ourStats.画面上的字.写了提问或判断的素材) flags.push(`代码渲染的素材里有 ${ourStats.画面上的字.写了提问或判断的素材} 处写了提问或判断：画面素材只放证据本身，提问、判断、强调交给包装`);
  return {本片:ourStats, 案例:caseStats, flags, core:[]};
}

// 核心项（v2.7）：这段主要用哪类画面（时长占比最高的题材）和案例对应段不一致
const topOf = o => Object.entries(o || {}).filter(([, v]) => v > 0).sort((x, y) => y[1] - x[1])[0] || null;
function mainPictureCore(ourShare, caseShare) {
  const mine = topOf(ourShare), theirs = topOf(caseShare);
  return mine && theirs && mine[0] !== theirs[0] ? [`这段主要用的画面和案例不一致：案例主要是「${theirs[0]}」（${Math.round(theirs[1] * 100)}%），本片主要是「${mine[0]}」（${Math.round(mine[1] * 100)}%）。这是核心项：改几镜的题材，确实该偏就回总纲写原因`] : [];
}

/** 核心项（v2.8）：这段分镜的题材组合和总纲写的对不上——总纲占两成以上的题材分镜里不到一半，或分镜用了总纲没写的题材占两成五以上。mix：总纲 visualMix。 */
export function outlineMixCore(ourShare, mix) {
  if (!Array.isArray(mix) || !mix.length) return [];
  const want = Object.fromEntries(mix.map(m => [String(m.genre).trim(), Number(m.share) || 0])), out = [], pct = v => `${Math.round(v * 100)}%`;
  for (const [g, v] of Object.entries(want)) if (v >= 0.2 && (ourShare[g] || 0) < v / 2) out.push(`总纲这段要「${g}」约 ${pct(v)}，分镜只有 ${pct(ourShare[g] || 0)}`);
  for (const [g, v] of Object.entries(ourShare)) if (!(g in want) && v >= 0.25) out.push(`分镜用了总纲这段没写的「${g}」，占 ${pct(v)}`);
  return out.length ? [`这段分镜的题材组合和总纲对不上：${out.join('；')}。这是核心项：照总纲改几镜的题材，确实该改就回总纲改 visualMix 并写原因`] : [];
}

/** 一段的统计用哪套：有镜头是旧格式分镜（写了画面素材、没有 mapping 也没有 plan）才用 pictureStats，其余都用 designStats。missing：这段还没写分镜的镜头。mix：总纲这段的画面题材组合（给了就加一条核心项对照）。
 *  caseComps：案例对应段每镜的合成拆解（给了就加合成统计：只数元素，和案例比，只标不拦）；ourComps：本片每镜实际搭出来的（不给就用分镜里的合成方案）。 */
export function paragraphStats(rows, caseShots, vocabulary = null, mix = null, {caseComps = null, ourComps = null} = {}) {
  const written = rows.filter(x => x.row), missing = rows.filter(x => !x.row).map(x => x.id).filter(Boolean);
  const old = written.length && !written.some(x => x.row.mapping || planOf(x.row));
  const stats = old ? pictureStats(written, caseShots) : designStats(written, caseShots, vocabulary);
  const mixCore = !old && written.length ? outlineMixCore(stats.本片.各题材时长占比, mix) : [];
  const comp = compositionPart(written, caseComps, ourComps);
  // 段落的元素组成和案例差得明显：当核心项（和“每段主要用哪类画面”一样处理：要么改，要么写原因；整段确实该偏，回总纲写原因）
  const compCore = comp?.明显偏离?.length ? [`这段的元素组成和案例对应段差得明显：${comp.明显偏离.join('；')}。这是核心项：照案例改几镜的搭法，要么在差距清单写原因；整段确实该偏，回总纲写原因`] : [];
  return {...stats, core:[...mixCore, ...(stats.core || []), ...compCore], missing, ...(comp ? {合成:comp} : {})};
}
/** 合成统计（v2.8）：本片按实际搭出来的数（没给就按分镜的合成方案），案例按合成拆解数。 */
function compositionPart(written, caseComps, ourComps) {
  const ours = ourComps || written.map(x => ({comp:planOf(x.row)})).filter(x => x.comp);
  if (!ours.length || !caseComps?.length) return null;
  const a = compositionStats(ours), b = compositionStats(caseComps);
  return {本片:a, 案例:b, ...(compositionFlags(a, b).length ? {明显偏离:compositionFlags(a, b)} : {}), 说明:`只数元素，不分类型；本片按${ourComps ? '实际搭出来的' : '分镜的合成方案'}数，案例按合成拆解数`};
}

// ---- v2.3：分镜只定画面要什么，按题材大类统计（本片 mapping.ours.genre，案例 visualSystem，叫法一致）----
/** 一段的题材组成、同一画面最长连续、需要真实来源的镜头，和案例对应段并排；偏离明显的标出来。ours：[{seconds, row}]。 */
export function designStats(ours, theirs, vocabulary = null) {
  const share = pairs => { const tot = pairs.reduce((a, [, s]) => a + s, 0) || 1, o = {}; for (const [k, s] of pairs) if (k) o[k] = (o[k] || 0) + s; return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, r2(v / tot)])); };
  const count = list => list.reduce((m, k) => (k ? ((m[k] = (m[k] || 0) + 1), m) : m), {});
  const g = x => genreOf(x.row);
  const sceneOf = row => (planOf(row) ? (planOf(row).elements || []).find(e => e?.layer === '底' && PICTURE_KINDS.includes(e?.kind))?.content : row?.mapping?.ours?.scene) || '';
  const sameDesign = (a, b) => { const x = genreOf(a), y = genreOf(b); return Boolean(x && y && x === y && (SAME.test(String(sceneOf(b))) || similar(sceneOf(a), sceneOf(b)) >= 0.6)); };
  const ourStats = {各题材几镜:count(ours.map(g)), 各题材时长占比:share(ours.map(x => [g(x), x.seconds])),
    同一画面最长连续:longestRun(ours.map(x => ({...x.row, seconds:x.seconds})), sameDesign), 需要真实来源的镜头:ours.filter(x => String(x.row?.realSource || '').trim()).length};
  // 本片新题材：整条案例都没有的题材（vocabulary 是案例全部画面类型叫法；没给就按这几镜案例比）
  const known = vocabulary ? new Set(vocabulary) : new Set(theirs.map(s => s.visualSystem));
  const fresh = Object.fromEntries(Object.entries(ourStats.各题材时长占比).filter(([k]) => !known.has(k)));
  if (Object.keys(fresh).length) ourStats.本片新题材 = fresh;
  const caseStats = {各题材几镜:count(theirs.map(s => s.visualSystem)), 各题材时长占比:share(theirs.map(s => [s.visualSystem, s.seconds])),
    同一画面最长连续:longestRun(theirs.map(s => ({...s, seconds:s.seconds})), (a, b) => Boolean(b.sameVisualAsPrevious))}; // 镜头分类型（截图资料、单画面多画面）v2.8 起不出现，元素怎么搭看合成统计
  const flags = [];
  for (const [k, v] of Object.entries(caseStats.各题材时长占比)) if (v >= 0.2 && !ourStats.各题材时长占比[k]) flags.push(`案例这段用了「${k}」（占 ${Math.round(v * 100)}%），本片这段没有`);
  if (Object.keys(fresh).length) flags.push(`本片新题材（案例没有这类画面）：${Object.entries(fresh).map(([k, v]) => `「${k}」${Math.round(v * 100)}%`).join('、')}；确认它和案例这段画面起的作用对得上`);
  for (const [k, v] of Object.entries(ourStats.各题材时长占比)) if (!(k in fresh) && v - (caseStats.各题材时长占比[k] || 0) >= 0.3) flags.push(`本片「${k}」明显多：本片 ${Math.round(v * 100)}%，案例 ${Math.round((caseStats.各题材时长占比[k] || 0) * 100)}%`);
  const a = ourStats.同一画面最长连续, b = caseStats.同一画面最长连续;
  if (a.秒 >= Math.max(b.秒 * 1.5, b.秒 + 4)) flags.push(`同一画面连着撑太久：本片最长 ${a.秒} 秒、${a.镜} 镜，案例最长 ${b.秒} 秒、${b.镜} 镜（切镜时画面要变）`);
  return {本片:ourStats, 案例:caseStats, flags, core:mainPictureCore(ourStats.各题材时长占比, caseStats.各题材时长占比)};
}
