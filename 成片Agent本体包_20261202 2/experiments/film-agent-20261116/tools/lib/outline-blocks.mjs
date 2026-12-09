// 全片总纲按块（v2.9.16 起）：拆解和生成用同一套块，规格见 docs/01-strategy/全片总纲_拆解与生成同一套_v0.1.md。
// 每块只写方向和结论，细的留给各步骤和每段（用户 11/20 定）。v2.9.19 起长的原字段（说服路线、情绪曲线、讲述、切镜总则）不要了，没有短版就照实说没有。
// v2.9.17：脚本总纲、分镜与画面总纲按项分开写、有字数上限（用户 11/20 晚定，比第一版压到两成以内），字数由代码数，超了退回并说清哪一项太长；
// 案例这边只给这两块的短版，不再把说服路线、情绪曲线、讲述、切镜总则、画面组合的原文拼进总纲（原字段照旧从各自的工具读）。
// v2.9.32：包装总纲也只写方向，上限 200 字（用户 11/23 定，拆解那边 LIMITS.packaging 同一个数）；它不分项，整块数
export const LIMITS = {script:200, pictureAndStoryboard:400, packaging:200};
export const GROUP_MAX = 25; // 按结构的画面走法：每组一短句的上限
export const ITEMS = {
  script:[
    {key:'structure', name:'结构', what:'一行：段号加几个字的作用，用箭头串起来'},
    {key:'persuasionAndEmotion', name:'说服和情绪', what:'一句'},
    {key:'narration', name:'讲述口吻', what:'一句'},
    {key:'hookCloseRhythm', name:'钩子、收口和节奏', what:'一句'},
  ],
  pictureAndStoryboard:[
    {key:'strategy', name:'画面总策略', what:'一句'},
    {key:'structure', name:'按结构的画面走法', what:`分几组，每组 paragraphs 写段号、pictures 一短句（不超过 ${GROUP_MAX} 字：用什么画面、为了让观众信什么），各组按顺序、不重叠地盖满全部段`},
    {key:'mix', name:'画面组合', what:'代码按各段 visualMix 和秒数算好填上，不用写'},
    {key:'cutRule', name:'切镜', what:'一句，带平均每个画面几秒'},
    {key:'style', name:'画风', what:'一句'},
  ],
};
export const BLOCKS = [
  {key:'creativeStrategy', caseKey:'creativeStrategy', name:'全片创意策略', what:'一句话打法，再用几句话总结脚本、画面、包装怎么配合起来让人看下去、买单；只写综合结论，不重复下面各块'},
  {key:'script', caseKey:'scriptOutline', name:'脚本总纲', what:`四项，合计不超过 ${LIMITS.script} 字：${ITEMS.script.map(i => `${i.name}（${i.what}）`).join('；')}`},
  {key:'pictureAndStoryboard', caseKey:'pictureOutline', name:'分镜与画面总纲', what:`五项，合计不超过 ${LIMITS.pictureAndStoryboard} 字：${ITEMS.pictureAndStoryboard.map(i => `${i.name}（${i.what}）`).join('；')}`},
  {key:'packaging', caseKey:'packagingOutline', name:'包装总纲', what:`只写方向，不超过 ${LIMITS.packaging} 字：包装的整体性格；大字（多密、什么用途、样式倾向）；贴纸和音效（频率、用在哪类拍点）。具体的字、样式、位置留给包装那一步`},
  {key:'music', caseKey:'music', name:'配乐', what:'风格、起伏、和人声的响度关系'},
];
export const OWN = [
  {key:'truthRules', name:'真实性底线', what:'精简几条'},
  // v2.9.38：分镜画师各写一段、各自写生成提示词，跨段反复出现的人物和场景要先在总纲里定好样子，开工时带给每个画师，全片才一致
  {key:'recurring', name:'反复出现的人物和场景', what:'跨段反复出现的人物和场景，每个一句：谁或哪里、长什么样（年纪、衣着、发型；场景的陈设和光线）；生成画面都照这个写。没有就不写'},
  {key:'deviation', name:'和案例不一样的地方', what:'哪块和案例不一样、为什么'},
];
export const REQUIRED = ['creativeStrategy', 'script', 'pictureAndStoryboard', 'packaging', 'truthRules'];
const byKey = Object.fromEntries([...BLOCKS, ...OWN].map(b => [b.key, b]));

/** 字数：去掉空白后的字符数（标点、箭头、段号也算；对象、数组把里面的字都加起来）。和拆解那边（case-decompose-gemini-20261119/lib/outline.mjs 的 chars）同一个数法。 */
export const countChars = v => (typeof v === 'string' ? Array.from(v.replace(/\s/gu, '')).length : typeof v === 'number' ? String(v).length
  : Array.isArray(v) ? v.reduce((n, x) => n + countChars(x), 0) : v && typeof v === 'object' ? Object.values(v).reduce((n, x) => n + countChars(x), 0) : 0);

/** 任意值变成一段文字（对象取 text / summary，数组用分号连）。 */
export function asText(v) {
  if (v == null) return '';
  if (typeof v === 'string') return v.trim();
  if (Array.isArray(v)) return v.map(x => (x && typeof x === 'object' && x.step ? `${x.step}${x.paragraphIds ? `（${x.paragraphIds.join('、')}）` : ''}` : asText(x))).filter(Boolean).map(x => x.replace(/[。；;]+$/u, '')).join('；');
  if (typeof v === 'object') {
    if (v.oneLine && v.summary) return `${asText(v.oneLine)}\n${asText(v.summary)}`;
    if (v.text ?? v.summary ?? v.oneLine) return asText(v.text ?? v.summary ?? v.oneLine);
    if (v.paragraphs && (v.what || v.stage || v.pictures)) return `${[].concat(v.paragraphs).map(p => (typeof p === 'number' ? `第 ${p} 段` : p)).join('、')}：${[v.stage, v.what, v.pictures].filter(Boolean).map(asText).join('，')}`;
    if (v.type && v.share != null) return `${v.type} ${Math.round(Number(v.share) * (Number(v.share) <= 1 ? 100 : 1))}%`;
    return Object.values(v).map(asText).filter(Boolean).join('；');
  }
  return String(v);
}
const musicText = m => { if (!m) return ''; if (typeof m === 'string' || m.text) return asText(m); const b = m.bgm || {}; return b.present === false ? '没有配乐' : [`有配乐`, b.bpm ? `约 ${Math.round(b.bpm)} 拍每分钟` : '', b.belowVoiceDb ? `比人声低约 ${Math.round(b.belowVoiceDb)} dB` : ''].filter(Boolean).join('，'); };

/** 案例的包装总纲（v2.9.32）：蓝图 packagingOutline 的短版 text，加一行参照数（不带详细做法，那在 case_packaging）。
 *  v2.9.43：每分钟大字、有大字的镜头占比、每分钟贴纸从代码量的参照数（case_facts 全片，facts）取，蓝图里存的这三个数不读；大字强度照旧取蓝图的 intensityShare。 */
const pct = x => `${Math.round(Number(x) * 100)}%`;
const INTENSITY = {quiet:'安静', accent:'点缀', strong:'强'};
export function packagingOutlineText(po, facts = null) {
  if (!po) return '';
  if (typeof po === 'string') return po.trim();
  const f = facts || {};
  const ref = [
    f.每分钟大字 != null ? `每分钟大字 ${f.每分钟大字} 处` : '',
    f.有字镜头占比 != null ? `有大字的镜头 ${pct(f.有字镜头占比)}` : '',
    po.intensityShare ? `大字强度 ${Object.entries(INTENSITY).map(([k, n]) => `${n} ${pct(po.intensityShare[k] || 0)}`).join(' / ')}` : '',
    f.每分钟贴纸 != null ? `每分钟贴纸 ${f.每分钟贴纸} 张` : '',
  ].filter(Boolean);
  return [asText(po.text), ref.length ? `参照数（代码量的）：${ref.join('；')}` : ''].filter(Boolean).join('\n');
}

/** 按项写的块（脚本总纲四项、分镜与画面总纲五项）：一项一行，带项名；不认识的项照样列出来（不带项名）。字符串照原样。 */
export function blockText(key, v) {
  if (!ITEMS[key] || !v || typeof v !== 'object' || Array.isArray(v) || v.text) return asText(v);
  const known = ITEMS[key].filter(i => asText(v[i.key])).map(i => `${i.name}：${asText(v[i.key])}`);
  const other = Object.keys(v).filter(k => !ITEMS[key].some(i => i.key === k)).map(k => asText(v[k])).filter(Boolean);
  return [...known, ...other].join('\n');
}

/** 案例卡的切镜规律（caseCard.rhythm：怎么切、哪里快哪里慢），并进分镜与画面总纲的“切镜”那一项（v2.9.40：以前只在包装说明里，分镜画师看不到）。 */
export function rhythmText(rhythm) {
  if (!rhythm) return '';
  if (typeof rhythm === 'string') return rhythm.trim();
  const parts = [rhythm.cutRule && `怎么切：${asText(rhythm.cutRule)}`, rhythm.fastSlow && `快慢：${asText(rhythm.fastSlow)}`,
    ...Object.entries(rhythm).filter(([k, x]) => !['cutRule', 'fastSlow'].includes(k) && asText(x)).map(([, x]) => asText(x))].filter(Boolean);
  return parts.join('；');
}
/** 把切镜规律接在“切镜：”那一行后面（没有那一行就放最后）。 */
function withRhythm(text, rhythm) {
  const r = rhythmText(rhythm);
  if (!r) return text;
  const line = `切镜规律（案例卡）：${r}`, lines = String(text || '').split('\n').filter(Boolean), at = lines.findIndex(l => l.startsWith('切镜：'));
  if (at >= 0) lines.splice(at + 1, 0, line); else lines.push(line);
  return lines.join('\n');
}

/** 案例总纲（按块）。film：案例蓝图的 film；playbook：案例卡的打法；rhythm：案例卡的切镜规律；facts：参照数的全片（包装总纲那行数从这里取）。返回 [{key, 块, 内容, 来源}]。
 *  脚本总纲、分镜与画面总纲只给短版（scriptOutline、pictureOutline）；还没有短版就说没有，不拿原字段拼。切镜规律接在分镜与画面总纲的“切镜”后面。 */
export function caseOutlineBlocks({film = {}, playbook = null, rhythm = null, facts = null} = {}) {
  const SHORT = new Set(['scriptOutline', 'pictureOutline']);
  return BLOCKS.map(b => {
    const raw = b.key === 'music' ? musicText(film.music) : b.key === 'packaging' ? packagingOutlineText(film.packagingOutline, facts) : blockText(b.key, film[b.caseKey]);
    const v = b.key === 'pictureAndStoryboard' && raw ? withRhythm(raw, rhythm) : raw;
    if (b.key === 'pictureAndStoryboard' && !raw && rhythmText(rhythm)) return {key:b.key, 块:b.name, 内容:`（案例这块还没有短版）\n切镜规律（案例卡）：${rhythmText(rhythm)}`, 来源:'缺短版'};
    if (SHORT.has(b.caseKey)) return {key:b.key, 块:b.name, 内容:v || '（案例这块还没有短版）', 来源:v ? '案例总纲' : '缺短版'};
    if (b.key === 'creativeStrategy' && !v) return {key:b.key, 块:b.name, 内容:asText(playbook) || '（案例里没有）', 来源:'案例卡的打法（新字段还没补）'};
    return {key:b.key, 块:b.name, 内容:v || '（案例里没有）', 来源:'案例蓝图'};
  });
}

/** 本片总纲（按块）：没写的块照实说没写（v2.9.19 起不再拿老版本的说服路线、讲述、表现策略拼）。 */
export function ourOutlineBlocks(film = {}) {
  return [...BLOCKS, ...OWN].map(b => ({key:b.key, 块:b.name, 内容:blockText(b.key, film[b.key]) || '（没写）'}));
}

/** 某几块给某个人看（子 Agent 开工带上）：本片总纲的这几块，写成一段 Markdown（按项写的块一项一行）。 */
export function blocksMarkdown(film, keys, {title = '总纲里和这一步有关的几块'} = {}) {
  const rows = ourOutlineBlocks(film || {}).filter(r => keys.includes(r.key));
  const item = r => (r.内容.includes('\n') ? `- **${r.块}**\n${r.内容.split('\n').map(l => `  - ${l}`).join('\n')}` : `- **${r.块}**：${r.内容}`);
  return rows.length ? `## ${title}\n\n${rows.map(item).join('\n')}` : '';
}
/** 同上，给对照工具返回用的对象（键是块名）。 */
export function blocksObject(film, keys) { return Object.fromEntries(ourOutlineBlocks(film || {}).filter(r => keys.includes(r.key)).map(r => [r.块, r.内容])); }

/** 按项写的块：每项字数和合计（只数内容，不数项名）。 */
export function itemCounts(key, v) {
  const items = (ITEMS[key] || []).map(i => ({key:i.key, name:i.name, what:i.what, n:countChars(v?.[i.key])}));
  return {items, total:items.reduce((a, i) => a + i.n, 0)};
}

/** 存总纲时查全片层（只查结构和字数）：要的块写了；脚本总纲、分镜与画面总纲按项写齐、不超字数，超了说清超多少、哪一项太长；
 *  画面走法每组不超过上限、各组按顺序不重叠地盖满全部段（paragraphs 给了才查，和拆解那边同一套规矩）。 */
export function filmProblems(film, paragraphs = null) {
  const out = [];
  if (!film || typeof film !== 'object') return ['film 要写：全片按块写方向'];
  for (const k of REQUIRED) if (!asText(film[k])) out.push(`全片少了「${byKey[k].name}」（film.${k}：${byKey[k].what}）`);
  const pk = countChars(film.packaging);
  if (pk > LIMITS.packaging) out.push(`「包装总纲」${pk} 字，上限 ${LIMITS.packaging} 字，超了 ${pk - LIMITS.packaging} 字。总纲只写方向（整体性格、大字多密和用途、贴纸音效的频率和拍点），具体的字、样式、位置留给包装那一步`);
  for (const key of Object.keys(ITEMS)) {
    const v = film[key], b = byKey[key];
    if (!asText(v)) continue;
    if (typeof v !== 'object' || Array.isArray(v)) { out.push(`「${b.name}」要按项分开写（film.${key} 写成对象：${ITEMS[key].map(i => `${i.key} ${i.name}`).join('、')}）`); continue; }
    const miss = ITEMS[key].filter(i => !asText(v[i.key]) && !(key === 'pictureAndStoryboard' && i.key === 'mix')); // v3.0：画面组合那行代码按各段 visualMix 和秒数算好填上，不用写
    if (miss.length) out.push(`「${b.name}」少了：${miss.map(i => `${i.name}（${i.key}，${i.what}）`).join('、')}`);
    const {items, total} = itemCounts(key, v), max = LIMITS[key];
    if (total > max) {
      const top = [...items].sort((a, c) => c.n - a.n)[0];
      out.push(`「${b.name}」${total} 字，上限 ${max} 字，超了 ${total - max} 字。各项：${items.map(i => `${i.name} ${i.n}`).join('、')}。最长的是「${top.name}」（${top.n} 字，该写成：${top.what}），先压它；总纲只写方向和结论，细的留给每段和后面各步`);
    }
    if (key === 'pictureAndStoryboard') {
      const groups = Array.isArray(v.structure) ? v.structure : [];
      if (!groups.length || groups.some(g => !g || typeof g !== 'object' || !Array.isArray(g.paragraphs) || !g.paragraphs.length || !asText(g.pictures))) out.push(`「按结构的画面走法」要写成几组，每组 {paragraphs:[段号], pictures:一短句}`);
      groups.forEach((g, i) => { const n = countChars(g?.pictures ?? g); if (n > GROUP_MAX) out.push(`「按结构的画面走法」第 ${i + 1} 组${Array.isArray(g?.paragraphs) ? `（第 ${g.paragraphs.join('、')} 段）` : ''} ${n} 字，每组不超过 ${GROUP_MAX} 字：${asText(g?.pictures ?? g)}`); });
      if (Array.isArray(paragraphs) && paragraphs.length) {
        const want = paragraphs.map(p => Number(p.no)), got = groups.flatMap(g => (Array.isArray(g?.paragraphs) ? g.paragraphs.map(Number) : []));
        if (got.join() !== want.join()) out.push(`「按结构的画面走法」各组要按顺序、不重叠地盖满全部段（${want.join('、')}），现在是 ${got.join('、') || '没有段号'}`);
      }
    }
  }
  return out;
}
/** 没有字数上限的块写得太长只提示（不拦）。 */
export function filmHints(film) {
  return [...BLOCKS, ...OWN].filter(b => !LIMITS[b.key] && asText(film?.[b.key]).length > 500).map(b => `「${b.name}」写了 ${asText(film[b.key]).length} 字：总纲只写方向和结论，几句话到一小段，细的留给各步骤和每段`);
}
