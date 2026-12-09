// 镜头合成（v2.8）：案例的“合成拆解”和本片的“合成方案”共用这一份字段定义（拆解和生成同一套字段）。
// 一镜画面是一次合成：画面原子（视频、图片、纯色底）和包装原子（大字、表情包）按口播的时间叠在一张画布上。
// 不分“做法”或“组合类型”，只列元素；代码只查结构，不判合成得好不好。
//
// 一镜：{effect 这一镜在画面上达成的效果, device 看懂的那一招, weight 意思主要靠什么讲, elements 元素列表, why（本片写：为什么这样合成）}
// 元素：{kind 原子种类, layer 底 / 叠层, genre 题材（底必填）, content 内容, position 大概放哪多大（底写构图）, at 念到口播哪几个字时出现（空 = 镜头一开始就在）, replaces 依次接替前一个叠层画面（v2.9.31）, role 作用, sound 带不带音效}
//   案例那边另有：id、box（0–1000 的框）、from / to（秒）、source（code 代码填 / model 模型看截图补）、sfx（音效编号或类别）。
// 一镜里画面先后换，就按出现时间列几个底：第一个底一开始就在，后面的底各写 at；同一时刻只有一个底（实现上后面的底用铺满整屏的叠层接上）。
export const ATOM_KINDS = ['视频', '图片', '纯色底', '大字', '表情包'];
export const PICTURE_KINDS = ['视频', '图片', '纯色底'];
export const PACKAGING_KINDS = ['大字', '表情包'];
export const LAYERS = ['底', '叠层'];
/** 表意权重：和包装分类（packaging-taxonomy 的 visualRole）同一套词。 */
export const WEIGHTS = {visual:'画面', shared:'画面和包装', packaging:'包装'};
export const DEVICES = ['比喻', '夸张', '反差', '证据', '代入'];

import {limitNote} from './field-limits.mjs';
const str = description => ({type:'string', description});
/** 工具入参里一个元素的格式（本片合成方案用；案例拆解多几个数值字段，见文件头）。 */
export const ELEMENT_SCHEMA = {type:'object', properties:{
  kind:{type:'string', enum:ATOM_KINDS, description:'原子种类'}, layer:{type:'string', enum:LAYERS, description:'底，还是叠在上面（大字、表情包都是叠层）'},
  genre:str('底必填：画面题材大类（和案例拆解同一套叫法，案例没有的照实写），统计按它算；叠层画面可写可不写'),
  content:str('画面原子写画什么：场景、人物、动作；包装原子写讲什么、什么情绪'),
  position:str(`大概放哪、多大；底这一条写主画面的构图（主体在哪、景别、留白）——${limitNote('position')}`),
  at:str('念到这一镜口播里哪几个字时出现（要在这一镜口播里只出现一次）；一开始就在就不写'),
  replaces:{type:'boolean', description:'叠层画面才写：true = 依次接替，念到 at 时在同一位置换掉这一镜里前一个叠层画面（前一个同时消失，一次一张轮换、连切）；不写 = 和已在屏的同时在屏（对比、并列）'},
  origin:{type:'string', enum:['素材', '生成'], description:'视频、图片写来源：库里找到写“素材”给 clip；找不到、又没有真实来源要求，视频才写“生成”和 prompt（过关后代码直接交生成）'},
  clip:{type:'string', description:'首选素材 clipId'},
  alternates:{type:'array', maxItems:2, items:{type:'string'}},
  appearance:{type:'array', items:{type:'string'}, description:'origin 是生成、画面里要出现私有外观时：产品资料“外观素材”的编号（自动交生成时带上它的参考图）'},
  prompt:{type:'string', description:`origin 是生成时：生成这段视频的提示词——${limitNote('prompt')}`},
  role:str(`作用——${limitNote('role')}`), sound:{type:'boolean', description:'带不带音效（大字、表情包）'}, subject:{type:'boolean', description:'这一镜的主体（观众第一眼看的那个，比如表情包当主体）；不标就是底'}},
  required:['kind', 'layer', 'content', 'position', 'role']};

const blank = v => !String(v ?? '').trim();
/** 一镜合成的结构检查。side：'ours'（本片合成方案）/'case'（案例合成拆解，另查框和秒）。shot：{text}（本片，查 at 在口播里）或 {start, end}（案例，查秒）。返回问题清单。 */
export function compositionProblems(comp, {side = 'ours', shot = {}, phraseIndex = null} = {}) {
  const out = [];
  if (!comp || typeof comp !== 'object') return ['没有合成（effect、device、weight、elements）'];
  if (blank(comp.effect)) out.push('缺 effect（这一镜要达成的效果）');
  if (!DEVICES.includes(comp.device)) out.push(`device 要是 ${DEVICES.join(' / ')} 之一`);
  if (!(comp.weight in WEIGHTS)) out.push(`weight 要是 ${Object.keys(WEIGHTS).join(' / ')}（${Object.values(WEIGHTS).join(' / ')}）之一`);
  if (side === 'ours' && blank(comp.why)) out.push('缺 why（为什么这样合成）');
  const els = Array.isArray(comp.elements) ? comp.elements : [];
  if (!els.length) return [...out, '缺 elements（这一镜的元素列表）'];
  els.forEach((e, i) => {
    const tag = `元素 ${i + 1}${e?.kind ? `（${e.kind}）` : ''}`;
    if (!ATOM_KINDS.includes(e?.kind)) out.push(`${tag}：kind 要是 ${ATOM_KINDS.join('、')} 之一`);
    if (!LAYERS.includes(e?.layer)) out.push(`${tag}：layer 要是 底 或 叠层`);
    if (PACKAGING_KINDS.includes(e?.kind) && e?.layer === '底') out.push(`${tag}：大字、表情包只能是叠层`);
    if (blank(e?.content)) out.push(`${tag}：缺 content`);
    if (blank(e?.role)) out.push(`${tag}：缺 role（作用）`);
    if (e?.layer === '底' && blank(e?.genre)) out.push(`${tag}：底要写 genre（题材）`);
    if (side === 'case' && e?.box) { const b = e.box; if (![b.x, b.y, b.w, b.h].every(Number.isFinite) || b.x < 0 || b.y < 0 || b.w <= 0 || b.h <= 0 || b.x + b.w > 1000 || b.y + b.h > 1000) out.push(`${tag}：框要在 0–1000 里`); }
    if (side === 'case' && Number.isFinite(shot.start) && [e?.from, e?.to].some(t => Number.isFinite(t) && (t < shot.start - 0.05 || t > shot.end + 0.05))) out.push(`${tag}：出现时间要在镜头 ${shot.start}–${shot.end} 秒里`);
    if (side === 'ours' && e?.origin) {
      if (!['视频', '图片'].includes(e.kind)) out.push(`${tag}：origin（素材 / 生成）只给视频、图片元素写`);
      else if (e.origin === '生成' && e.kind !== '视频') out.push(`${tag}：origin 是生成只给视频元素写（图片的生成在第 3 步做）`);
      else if (e.origin === '生成' && blank(e.prompt)) out.push(`${tag}：origin 是生成，要写 prompt（生成这段视频的提示词）`);
      else if (e.origin === '素材' && blank(e.clip)) out.push(`${tag}：origin 是素材，要写 clip（召回到的素材 clipId）`);
    }
    if (e?.replaces) {
      if (e.layer !== '叠层' || !['视频', '图片'].includes(e.kind)) out.push(`${tag}：replaces（依次接替）只给叠层的视频、图片`);
      else if (side === 'ours' && blank(e.at)) out.push(`${tag}：依次接替要写 at（念到哪几个字时换上来）`);
      else if (!els.slice(0, i).some(x => x?.layer === '叠层' && ['视频', '图片'].includes(x?.kind))) out.push(`${tag}：依次接替的前面要有一个叠层画面（它接替的那个）`);
    }
    if (side === 'ours' && !blank(e?.at) && shot.text && phraseIndex) { const hit = phraseIndex(shot.text, e.at); if (hit.index < 0) out.push(`${tag}：at「${e.at}」在这一镜口播里${hit.count > 1 ? `出现了 ${hit.count} 次，多给几个字` : '找不到'}`); }
  });
  // 底：一开始就有一个；后面的底各有出现时间，按时间先后排、不重叠
  const bases = els.filter(e => e?.layer === '底' && PICTURE_KINDS.includes(e?.kind));
  if (!bases.length) out.push('没有底：镜头一开始就要有一个底（视频、图片或纯色底）');
  else {
    const startOf = e => (side === 'case' ? (Number.isFinite(e.from) ? e.from : shot.start) : (blank(e.at) ? -1 : (phraseIndex && shot.text ? phraseIndex(shot.text, e.at).index : 0)));
    const first = bases[0];
    if (side === 'ours' ? !blank(first.at) : (Number.isFinite(first.from) && Number.isFinite(shot.start) && first.from > shot.start + 0.15)) out.push('第一个底要一开始就在（不写 at）');
    if (side === 'ours' && bases.slice(1).some(e => blank(e.at))) out.push('一镜里有几个底时，后面的底要写 at（念到哪几个字时换）：同一时刻只有一个底');
    const times = bases.map(startOf);
    if (times.some((t, i) => i > 0 && !(t > times[i - 1]))) out.push('几个底要按出现时间先后排：同一时刻只有一个底');
  }
  return out;
}

/** 一镜的元素计数（统计用，案例和本片同一个算法）。 */
export function countElements(comp) {
  const els = comp?.elements || [], bases = els.filter(e => e.layer === '底' && PICTURE_KINDS.includes(e.kind));
  return {base:bases[0]?.kind || null, pictures:els.filter(e => PICTURE_KINDS.includes(e.kind)).length, baseChanges:Math.max(0, bases.length - 1),
    texts:els.filter(e => e.kind === '大字').length, stickers:els.filter(e => e.kind === '表情包').length, weight:comp?.weight || null, genre:bases[0]?.genre || null};
}

/** 一段的合成统计：底是视频、图片、纯色各几镜；平均每镜几层画面；有表情包、有大字的镜头几个；意思靠包装的镜头几个。list：[{comp}]，没有合成的镜头不算。 */
export function compositionStats(list) {
  const rows = list.map(x => countElements(x.comp)).filter(r => r.base);
  const n = rows.length, r2 = v => Math.round(v * 100) / 100;
  return {镜头:n, 底:Object.fromEntries(PICTURE_KINDS.map(k => [k, rows.filter(r => r.base === k).length])), 平均每镜画面层数:n ? r2(rows.reduce((a, r) => a + r.pictures, 0) / n) : 0,
    一镜里换底的镜头:rows.filter(r => r.baseChanges > 0).length, 有表情包的镜头:rows.filter(r => r.stickers).length, 有大字的镜头:rows.filter(r => r.texts).length, 意思靠包装的镜头:rows.filter(r => r.weight === 'packaging').length, 写了表意权重的镜头:rows.filter(r => r.weight).length};
}

/** 本片和案例对应段的合成统计比一比，差得明显的标出来（只标不拦）。 */
export function compositionFlags(ours, theirs) {
  const flags = [], share = (s, v) => (s.镜头 ? v / s.镜头 : 0), pct = v => `${Math.round(v * 100)}%`;
  if (!ours.镜头 || !theirs.镜头) return flags;
  for (const k of PICTURE_KINDS) { const a = share(ours, ours.底[k]), b = share(theirs, theirs.底[k]); if (Math.abs(a - b) >= 0.3) flags.push(`底是${k}的镜头：本片 ${pct(a)}，案例 ${pct(b)}`); }
  if (Math.abs(ours.平均每镜画面层数 - theirs.平均每镜画面层数) >= 0.6) flags.push(`平均每镜画面层数：本片 ${ours.平均每镜画面层数}，案例 ${theirs.平均每镜画面层数}`);
  for (const k of ['有表情包的镜头', '有大字的镜头']) { const a = share(ours, ours[k]), b = share(theirs, theirs[k]); if (Math.abs(a - b) >= 0.3) flags.push(`${k}：本片 ${pct(a)}，案例 ${pct(b)}`); }
  // 意思靠包装：只在写了表意权重的镜头里比（旧运行没写就不比）
  const known = (s, v) => (s.写了表意权重的镜头 ? v / s.写了表意权重的镜头 : null), ka = known(ours, ours.意思靠包装的镜头), kb = known(theirs, theirs.意思靠包装的镜头);
  if (ka != null && kb != null && Math.abs(ka - kb) >= 0.3) flags.push(`意思靠包装的镜头：本片 ${pct(ka)}，案例 ${pct(kb)}`);
  return flags;
}

// ---- 案例骨架（v2.8 第二轮）：分镜从所引案例那一镜的骨架起稿，改了骨架要写原因 ----
export const SUBJECT_AREA = 0.15; // 叠在上面的画面或表情包，框占画面一成半以上算主体（主案例纹理底上的表情包主体占 0.18–0.33）
const areaOf = b => (b && [b.w, b.h].every(Number.isFinite) ? (b.w * b.h) / 1e6 : 0);
/** 一镜的主体：本片看 subject 标记；案例看框：纯色底时取最大的那个元素，否则取占画面一成半以上的叠层画面或表情包；都没有就是底。返回原子种类或“底”。 */
export function subjectOf(comp, side = 'case') {
  const els = comp?.elements || [];
  if (side === 'ours') { const s = els.find(e => e?.subject); return s ? (s.layer === '底' ? '底' : s.kind) : '底'; }
  const base = els.find(e => e.layer === '底' && PICTURE_KINDS.includes(e.kind));
  const pool = els.filter(e => e.layer === '叠层' && (base?.kind === '纯色底' ? true : ['图片', '视频', '表情包'].includes(e.kind)) && areaOf(e.box) >= (base?.kind === '纯色底' ? 0 : SUBJECT_AREA));
  const top = pool.sort((a, b) => areaOf(b.box) - areaOf(a.box))[0];
  return top ? top.kind : '底';
}
const kindsOf = comp => [...new Set((comp?.elements || []).map(e => `${e.layer === '底' ? '底' : '叠'}·${e.kind}`))].sort();
/** 案例那一镜的骨架：元素种类和层、几个底、大字和表情包几个、谁是主体、出现的先后；再给一份本片方案格式的起稿（内容空着）。
 *  v2.9.46：从上一镜延续过来的元素（carried）也列出来、标“延续自上一镜”（以前不列，骨架上看着像这一镜没有）；数大字、表情包和定主体只数这一镜新出的，
 *  本片这一镜可以接着带、也可以不带，比骨架时不算差别。 */
const own = comp => ({...comp, elements:(comp?.elements || []).filter(e => !e.carried)});
const carriedOnly = comp => ({...comp, elements:(comp?.elements || []).filter(e => e.carried)});
const CARRIED_NOTE = '延续自上一镜（本片可以接着带，也可以不带）';
// 叠层画面是依次接替还是同时在屏（v2.9.31）：按案例里这两张各自在屏的时间定——前一张消失了下一张才出现（允许 SEQ_SLACK 秒的误差）是依次接替，时间叠在一起是同时在屏。
// 骨架和起稿照案例标，案例同时在屏的起稿照旧同时在屏（左右、上下对比这类），不改成接替。
const SEQ_SLACK = 0.1;
export function overlaySequence(els) {
  const seq = new Map(); let prev = null;
  for (const e of els) {
    if (e.layer !== '叠层' || !['图片', '视频'].includes(e.kind)) continue;
    if (prev && Number.isFinite(prev.to) && Number.isFinite(e.from)) seq.set(e, prev.to <= e.from + SEQ_SLACK ? '依次接替' : '同时在屏');
    prev = e;
  }
  return seq;
}
export function skeletonOf(caseComp) {
  const c = own(caseComp), els = [...(caseComp?.elements || [])].sort((a, b) => (a.from ?? 0) - (b.from ?? 0)), carried = els.filter(e => e.carried);
  const subject = subjectOf(c, 'case'), n = countElements(c), seq = overlaySequence(els.filter(e => !e.carried));
  let marked = false;
  const draft = els.map(e => { const isSubject = !marked && !e.carried && subject !== '底' && e.kind === subject && e.layer === '叠层'; if (isSubject) marked = true;
    return {kind:e.kind, layer:e.layer, ...(e.layer === '底' ? {genre:''} : {}), content:'', position:'', ...(e.layer === '底' && els.indexOf(e) > 0 ? {at:''} : {}), ...(seq.get(e) === '依次接替' ? {at:'', replaces:true} : {}), role:'', ...(isSubject ? {subject:true} : {}),
      案例这一项:`${e.content}｜${e.position || ''}｜作用：${e.role || ''}${seq.get(e) ? `｜${seq.get(e)}` : ''}${e.carried ? `｜${CARRIED_NOTE}` : ''}`, ...(e.carried ? {延续自上一镜:true} : {})}; });
  return {底几个:n.baseChanges + (n.base ? 1 : 0), 元素:kindsOf(c), 大字:n.texts, 表情包:n.stickers, 主体:subject, 先后:els.map(e => `${e.layer === '底' ? '底' : '叠'}·${e.kind}${e.carried ? '（延续自上一镜）' : seq.get(e) ? `（${seq.get(e) === '依次接替' ? '接替上一张' : '和上一张同时在屏'}）` : ''}`).join(' → '),
    ...(carried.length ? {延续自上一镜:carried.map(e => `${e.kind}「${e.content}」`), 延续怎么算:'大字、表情包的个数只数这一镜新出的；延续过来的本片可以接着带，也可以不带'} : {}), 起稿:draft};
}
/** 本片方案和案例骨架的差别（只比结构：元素种类和层、几个底、大字几处、表情包几个、谁是主体）。返回差别清单，空 = 保留了骨架。 */
export function skeletonDiff(plan, caseComp) {
  if (!plan || !caseComp) return [];
  const sk = skeletonOf(caseComp), ours = countElements(plan), out = [], extraOk = countElements(carriedOnly(caseComp));
  const oursBases = ours.baseChanges + (ours.base ? 1 : 0), ok = kindsOf(plan), ck = sk.元素, carriedKinds = kindsOf(carriedOnly(caseComp));
  const extra = ok.filter(k => !ck.includes(k) && !carriedKinds.includes(k)), missing = ck.filter(k => !ok.includes(k));
  if (missing.length) out.push(`案例有、本片没有：${missing.join('、')}`);
  if (extra.length) out.push(`本片多了：${extra.join('、')}`);
  if (oursBases !== sk.底几个) out.push(`底的个数：案例 ${sk.底几个} 个，本片 ${oursBases} 个`);
  // 延续过来的（extraOk）带不带都行：少于这一镜新出的、或多于新出的加延续的，才算差别
  const more = (k, n) => (n ? `（另有 ${n} ${k === '表情包' ? '个' : '处'}延续自上一镜）` : '');
  if (ours.stickers < sk.表情包 || ours.stickers > sk.表情包 + extraOk.stickers) out.push(!ours.stickers ? '案例有表情包，本片没有' : !(sk.表情包 + extraOk.stickers) ? '本片加了表情包，案例没有' : `表情包：案例 ${sk.表情包} 个${more('表情包', extraOk.stickers)}，本片 ${ours.stickers} 个`);
  if (ours.texts < sk.大字 || ours.texts > sk.大字 + extraOk.texts) out.push(!ours.texts ? '案例有大字，本片没有' : !(sk.大字 + extraOk.texts) ? '本片加了大字，案例没有' : `大字：案例 ${sk.大字} 处${more('大字', extraOk.texts)}，本片 ${ours.texts} 处`);
  const os = subjectOf(plan, 'ours');
  if (os !== sk.主体) out.push(`主体：案例是${sk.主体}，本片是${os}`);
  return out;
}
/** 改骨架的方向：按元素总数（底、叠层画面、大字、表情包）比——少了是“往少改”，多了是“往多改”，一样多但种类或主体变了是“换了样”；保留骨架返回 null。 */
export function skeletonDirection(plan, caseComp) {
  if (!skeletonDiff(plan, caseComp).length) return null;
  const total = c => { const n = countElements(c); return n.pictures + n.texts + n.stickers; };
  const a = total(plan), b = total(own(caseComp));
  return a < b ? '往少改' : a > b ? '往多改' : '换了样';
}
