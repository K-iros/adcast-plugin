// 案例库工具：读主案例的全片策略、段落、镜头库（含拆解的意思和映射）、包装和样张；取任意镜头或任意时刻的截图；按意思搜相似镜头。
// 数据（都在 environment.json 的 cases 一节登记，加一个案例 = 登记一行）：
//   3050 的整片案例 case.json（每镜口播、画面、意思、映射、画面类型、上屏大字）、截图 frames/、原片逐帧抽帧（每秒 10 帧）；
//   案例蓝图 case-blueprint.json（全片说服路线、每段的脚本 / 切镜 / 画面逻辑 / 画风 / 包装策略，数字由代码量）；
//   代码量的原片实际画面切点 visual-cuts.json（scripts/measure-visual-cuts.mjs）。
// 映射逻辑不进案例库：导演和分镜画师看案例截图自己想明白“这句为什么配这个画面”，写进本片分镜。
// 两层：反结构化成果（全片策略、段落表、每镜意思和映射、节奏数字、包装策略、样张）默认先读，省时间；
//       原始材料（原片口播和逐字时间轴（识别结果，没校对，有错字）、原分镜、原视频按时间取帧、截一小段看动作节奏）——拿不准、觉得拆得不对、想自己理解时回原片看。
//       读原始材料的工具都要写 why（为什么去读），记进调用记录，事后看得出什么时候、为什么回了原片。
import {caseOutlineBlocks, asText} from './lib/outline-blocks.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {serve, withImages} from './lib/mcp.mjs';
import {family, alias, combine} from './lib/family.mjs';
import {env, task, readJson, writeJson, resolveFromRoot, RUN_DIR} from './lib/env.mjs';
import {frameAt, contactSheet} from './lib/media.mjs';
import {logViewed, logRefMiss, FILM_PRACTICE} from './lib/viewed.mjs';
import {caseMulti} from './lib/picture.mjs';
import {caseFacts, caseSfx, strip} from './lib/case-facts.mjs';
import {packagingRefs, recallRefs} from './lib/packaging-refs.mjs';
import {shotComposition, describeComposition, filterShots, ELEMENT_FILTERS, paragraphCompositionStats, caseSources} from './lib/case-composition.mjs';
import {skeletonOf} from './lib/composition.mjs';
import {caseVisualTypes, visualTypeNumbers} from './lib/visual-types.mjs';

const registry = () => env().cases || {};
function caseOf(caseId) {
  const id = String(caseId || task().caseId || Object.keys(registry())[0]); // 不给 case_id 时读本次任务的主案例（多案例登记后，不能默认读第一个）
  const entry = registry()[id];
  if (!entry) throw new Error(`没有登记案例 ${id}。有：${Object.keys(registry()).join('、')}`);
  const dir = resolveFromRoot(entry.dir);
  const value = readJson(path.join(dir, 'case.json'));
  if (!value) throw new Error(`案例 ${id} 的 case.json 读不到`);
  const spine = entry.blueprint ? readJson(resolveFromRoot(entry.blueprint)) : null;
  return {id, entry, dir, value, spine, cutsFile:entry.visualCuts ? resolveFromRoot(entry.visualCuts) : null, framesDir:entry.frames10fps ? resolveFromRoot(entry.frames10fps) : null, source:entry.source ? resolveFromRoot(entry.source) : null};
}
const cutsOf = c => (c.cutsFile ? readJson(c.cutsFile) : null);
const asrOf = c => c.entry.asr ? readJson(resolveFromRoot(c.entry.asr)) : null;
/** 时间范围：给 paragraph_id 就用这段的起止，否则用 from / to（秒）。 */
function rangeOf(c, {paragraph_id, from, to}) {
  if (paragraph_id) { const shots = shotsOfParagraph(c, paragraph_id); if (!shots.length) throw new Error(`没有段落 ${paragraph_id}`); return [shots[0].start, shots.at(-1).end]; }
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) throw new Error('给 paragraph_id，或 from / to（秒，to > from）');
  return [from, to];
}
const needWhy = why => { if (!String(why || '').trim()) throw new Error('读原始材料要写 why：为什么不够用拆解成果、想从原片看什么'); };
const shotById = (c, sid) => { const shot = c.value.shots.find(s => s.id === sid); if (!shot) throw new Error(`案例 ${c.id} 没有镜头 ${sid}（镜头 id 见 case_overview、case_paragraph）`); return shot; };
const paragraphOf = (c, pid) => {
  const card = (c.value.caseCard?.paragraphs || []).find(p => p.id === pid);
  const spine = (c.spine?.paragraphs || []).find(p => p.id === pid);
  if (!card && !spine) throw new Error(`案例 ${c.id} 没有段落 ${pid}`);
  return {card, spine};
};
const shotsOfParagraph = (c, pid) => c.value.shots.filter(s => s.paragraph === pid);
const shotAtTime = (c, t) => (c.value.shots.find(s => s.start <= t && t < s.end) || c.value.shots.at(-1)).id;
const round = n => Math.round(n * 100) / 100;

// v2.9.40（案例拆解产物使用审计 11/23）：同一件事只给一份。
//   每镜的口播、画面、意思、映射、主画面类型只从 case.json 取；蓝图镜头库只读 case.json 没有的（第二类画面、节拍作用），照抄的 picture、frame、hd、asr、meaning、mapping、visual.primary 不读。
//   有合成拆解的镜头不再给“画面”（两份描述说的是同一件事，以合成拆解为准）。“提示”一次返回只放一次。
const TIP = '意思、映射、为什么有效、合成拆解里画面那一半是模型看截图写的，可能不全，以截图为准；合成拆解里标［代码填］的（大字、表情包的内容和时间）是原片测出来的';
/** 蓝图镜头库里这一镜：条目有 id 按 id 对；拆解那边去掉了 id 的，按段内顺序对（条数和这段镜头数一样才对）。 */
function libOf(c, s) {
  const paras = c.spine?.paragraphs || [], all = paras.flatMap(p => (Array.isArray(p.shotLibrary) ? p.shotLibrary : []));
  const byId = all.find(x => x?.id === s.id); if (byId || all.some(x => x?.id)) return byId || null;
  const lib = paras.find(p => p.id === s.paragraph)?.shotLibrary;
  if (lib && !Array.isArray(lib)) return lib[s.id] || null;
  const own = shotsOfParagraph(c, s.paragraph);
  return Array.isArray(lib) && lib.length === own.length ? lib[own.findIndex(x => x.id === s.id)] || null : null;
}
/** 蓝图镜头库里 case.json 没有的那几项（第二类画面、节拍作用）。 */
function libExtra(c, s) {
  const lib = libOf(c, s), second = lib?.visual?.secondary ? `${lib.visual.secondary}${lib.visual.secondaryWhat ? `：${lib.visual.secondaryWhat}` : ''}` : null;
  return second || lib?.role ? {...(second ? {第二类画面:second} : {}), ...(lib?.role ? {节拍作用:lib.role} : {})} : null;
}
/** 一镜的完整信息（case_shot）：案例拆解 + 合成拆解 + 蓝图镜头库里另有的。 */
function shotView(c, s) {
  const comp = shotComposition(c.id, s.id), extra = libExtra(c, s);
  return {id:s.id, paragraph:s.paragraph, start:s.start, end:s.end, seconds:s.seconds, 口播:s.asr, 和上一镜同画面:s.sameVisualAsPrevious,
    画面类型:s.visualSystem, ...(comp ? {} : {画面:s.picture}), 意思:s.coreMeaning, 映射:s.mappingStrategy, 为什么有效:s.whyItWorks, 制作方式:s.renderRoute,
    上屏大字:(s.keyText || []).map(k => `${k.text}（${k.color}）`), 其他包装:s.otherPackaging,
    ...(comp ? {合成拆解:describeComposition(comp)} : {}), ...(extra || {}), 提示:TIP};
}
/** 一段里每镜只给到这些（case_paragraph）：镜头号、口播、画面类型、一句效果（合成拆解的效果；没有合成拆解的给意思和画面）。合成细节在 case_skeleton。 */
function shotLine(c, s) {
  const comp = shotComposition(c.id, s.id);
  return {id:s.id, 口播:s.asr, 画面类型:s.visualSystem, ...(comp?.effect ? {效果:comp.effect} : {意思:s.coreMeaning, 画面:s.picture})};
}
/** 一镜的截图条（合成拆解时拼的，每秒约 4 帧、标秒）；没有就取镜头中间一帧。 */
const stripOf = (c, s) => { const f = path.join(caseSources(c.id).work, 'strips', `${s.id}.jpg`); return fs.existsSync(f) ? f : frameAt(frameFile(c, (s.start + s.end) / 2), 0, path.join(tmpDir(), `${c.id}-${Math.round((s.start + s.end) * 5)}-480.jpg`), 480); };

/** 截图：优先用原片逐帧抽帧（每秒 10 帧，能取任意时刻），没有就用每镜一张的截图。 */
function frameFile(c, seconds) {
  if (c.framesDir && fs.existsSync(c.framesDir)) {
    const index = Math.max(1, Math.round(seconds * 10) + 1);
    const file = path.join(c.framesDir, `f${String(index).padStart(5, '0')}.jpg`);
    if (fs.existsSync(file)) return file;
  }
  const shot = c.value.shots.find(s => s.start <= seconds && seconds < s.end) || c.value.shots.at(-1);
  return path.join(c.dir, shot.hd || shot.frame);
}
const tmpDir = () => path.join(RUN_DIR, 'tmp', 'case-frames');

function searchShots(c, query, limit = 12, paragraph = null) {
  const words = String(query).toLowerCase().split(/[\s,，、]+/u).filter(Boolean);
  const scored = c.value.shots.filter(s => !paragraph || s.paragraph === paragraph).map(s => {
    const head = [s.asr, s.coreMeaning, s.mappingStrategy, s.picture, s.whyItWorks, s.visualSystem, ...(s.keyText || []).map(k => k.text)].join(' ').toLowerCase();
    const score = words.reduce((sum, w) => sum + (head.includes(w) ? 1 : 0), 0);
    return {s, score};
  }).filter(x => !words.length || x.score > 0).sort((a, b) => b.score - a.score).slice(0, limit);
  return scored.map(({s, score}) => ({id:s.id, paragraph:s.paragraph, score, 口播:s.asr, 画面类型:s.visualSystem, ...(shotComposition(c.id, s.id) ? {} : {画面:s.picture}), 意思:s.coreMeaning, 映射:s.mappingStrategy}));
}

// 蓝图一段里读哪些（v2.9.40）：只读文字结论。段落作用、写法、句式从案例卡取；数字一律从代码量的参照数（case_facts）取，
// 蓝图里存的数（scriptStrategy 的字数和语速、cutStrategy 的秒数和画面数、packagingStrategy 的大字和贴纸密度、pictureLogic.systemShare）不读；
// 画风说明 style.text 不读（每类画面长什么样按画面类型看 case_overview 的画面组合）。蓝图以后新加的字段照样列在“蓝图其余”。
const SPINE_KNOWN = new Set(['id', 'role', 'roleId', 'mainIdea', 'emotion', 'scriptStrategy', 'cutStrategy', 'pictureLogic', 'style', 'packagingStrategy', 'shotLibrary']);
const FACT_KEYS = ['秒', '镜头数', '画面数', '平均每画面秒', '口播字数', '每秒字数', '平均句长', '句数', '画面题材组成', '有字镜头占比', '每10秒几处大字', '每处几个字', '大字平均在屏秒', '入场强度档', '贴纸数', '每10秒贴纸'];
const defined = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length) && !(typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length)));
/** 案例一段：作用、主旨、怎么写、怎么切、画面逻辑、包装策略、代码量的数、有代表性的镜头（只给镜头号和做法）加它们的截图拼图；
 *  layer=shots 时再加每镜一行（镜头号、口播、画面类型、一句效果）。case_paragraph 一段或几段共用。 */
async function paragraphView(case_id, paragraph_id, {frames = true, layer = 'shots'} = {}) {
      const c = caseOf(case_id), {card, spine} = paragraphOf(c, paragraph_id), shots = shotsOfParagraph(c, paragraph_id);
      const cut = cutsOf(c)?.paragraphs?.find(p => p.id === paragraph_id) || null, fact = strip((await caseFacts(c.id)).段[paragraph_id] || {});
      // 有代表性的镜头：拆解里每条画面做法举的例子镜头（没有就取这段换画面的头几镜）
      const rules = (spine?.pictureLogic?.rules || []).map(r => (typeof r === 'string' ? {rule:r, examples:[]} : r));
      let picks = [...new Set(rules.flatMap(r => r.examples || []))].filter(id => c.value.shots.some(x => x.id === id));
      if (!picks.length) picks = shots.filter(x => !x.sameVisualAsPrevious).slice(0, 6).map(x => x.id);
      picks = picks.slice(0, 8);
      const pl = spine?.pictureLogic || {}, ps = spine?.packagingStrategy || {}, ss = spine?.scriptStrategy || {};
      const rest = spine ? Object.fromEntries(Object.entries(spine).filter(([k]) => !SPINE_KNOWN.has(k))) : {};
      const text = defined({id:paragraph_id, 作用:card?.role ?? spine?.role, 镜头范围:shots.length ? `${shots[0].id}–${shots.at(-1).id}（${shots.length} 镜）` : null,
        主旨:spine?.mainIdea, 情绪:spine?.emotion,
        怎么写:defined({写法:card?.howWritten, 句式:card?.sentencePatterns, 为什么有效:card?.whyItWorks, 一句话:ss.how}),
        怎么切:spine?.cutStrategy?.how,
        画面逻辑:defined({画什么:pl.content, 画风:pl.style, 连续性:pl.continuity, 服务什么:pl.serve}),
        画面类型:[...new Set(shots.map(s => s.visualSystem).filter(Boolean))], 画面类型说明:'每类画面长什么样、用在哪，看 case_overview 的画面组合',
        包装策略:defined({做法:ps.how, 图文配合:ps.textPicture, 表意权重占比:ps.visualRoleShare, 配合方式占比:ps.modeShare, 必须有字的占比:ps.mustTextShare}),
        这段的数:{...Object.fromEntries(FACT_KEYS.filter(k => k in fact).map(k => [k, fact[k]])), 说明:'代码量的（和 case_facts 同一份），是参照不是目标；更多项用 case_facts 查'},
        代码量的画面切点:cut ? {...cut, 说明:'标注的镜头是按口播断的；原片实际换画面的次数和时间以这里为准（ffmpeg 硬切 + 3050 渐变检测）'} : '（没量）',
        ...(paragraphCompositionStats(c.id, [paragraph_id]) ? {合成统计:{...paragraphCompositionStats(c.id, [paragraph_id]), 说明:'按每镜合成拆解数元素：底是什么各几镜、平均每镜几层画面、有表情包和大字的镜头、意思靠包装的镜头'}} : {}),
        画面组成:(() => { const multi = shots.filter(caseMulti); return {单画面:shots.length - multi.length, 多画面:multi.length, 多画面的镜头:multi.map(x => x.id), 说明:'一镜用了几个画面素材（不算大字、表情包这些包装），按画面描述代码粗分，以截图为准'}; })(),
        有代表性的镜头:rules.length ? rules.map(r => ({做法:r.rule, 例子镜头:(r.examples || []).filter(id => picks.includes(id))})) : {例子镜头:picks, 说明:'拆解没写画面做法，取的是这段换画面的头几镜'},
        ...(Object.keys(rest).length ? {蓝图其余:rest} : {}),
        ...(layer === 'paragraph' ? {} : {镜头:shots.map(s => shotLine(c, s))}),
        提示:TIP,
        用法:layer === 'paragraph' ? '这是段落层（不带逐镜）；要每镜一行给 layer=shots，一镜的全部拆解用 case_shot' : '每镜的合成细节（元素、层、先后、谁是主体）和每镜截图条用 case_skeleton（一次最多 12 镜，整段截图也看这个）；一镜的全部拆解用 case_shot'});
      if (!frames || !picks.length) return text;
      const images = picks.map(id => { const x = shotById(c, id); return {file:frameAt(frameFile(c, (x.start + x.end) / 2), 0, path.join(tmpDir(), `${c.id}-${Math.round((x.start + x.end) * 5)}-360.jpg`), 360), label:`${id} ${x.visualSystem}\n${x.asr}`}; });
      logViewed(c.id, picks, 'case_paragraph');
      return withImages(text, [{file:contactSheet(images, path.join(tmpDir(), `para-${paragraph_id}-${Date.now() % 1e6}.jpg`), {cols:4, width:360, title:`案例 ${c.id} ${paragraph_id} 有代表性的镜头`})}]);
}

export const TOOLS = [
  {name:'list_cases', description:'列出能用的案例：编号、标题、行业、时长、镜头数、段落数。',
    inputSchema:{type:'object', properties:{}},
    run: () => Object.keys(registry()).map(id => { const c = caseOf(id);
      return {id, 标题:c.value.title, 行业:c.value.industry, 时长秒:c.value.duration, 镜头:c.value.shots.length, 段落:(c.value.caseCard?.paragraphs || []).length, 每秒字数:c.value.spokenCharsPerSecond, 说明:c.entry.note || ''}; })},

  {name:'case_overview', description:'看一条案例的全片：案例总纲（按块：全片创意策略、脚本总纲、分镜与画面总纲、包装总纲、配乐，和本片总纲同一套，脚本和画面两块是短版；分镜与画面总纲的“切镜”带上案例的切镜规律）、画面组合（各类画面长什么样、用在哪、时长占比按代码量）、全片包装规律、配乐，以及段落目录（每段作用、主旨、秒数、镜头、画面题材组成、贴纸数范围、有没有段落总结卡）。开工先看这个。',
    inputSchema:{type:'object', properties:{case_id:{type:'string'}}},
    run: async ({case_id}) => {
      const c = caseOf(case_id), v = c.value, facts = await caseFacts(c.id);
      // v2.9.19：案例总纲按块（和本片总纲同一套），脚本总纲、分镜与画面总纲只给短版；说服路线、情绪曲线、讲述、切镜总则这些长的原字段不要了（用户 11/20 定），
      // 蓝图里的画面组合明细（pictureMix）不带（画面类型说明从案例卡带出）。全片蓝图里别的字段（以后新加的）照样列在“全片蓝图细节”
      const FOLDED = new Set(['creativeStrategy', 'scriptOutline', 'pictureOutline', 'packagingOutline', 'music', 'outlineChars', 'outlineSource', 'persuasionRoute', 'emotionCurve', 'narration', 'cutRule', 'pictureMix', 'visualCombination']);
      const rest = c.spine?.film ? Object.fromEntries(Object.entries(c.spine.film).filter(([k]) => !FOLDED.has(k))) : null;
      // v2.9.40：总纲有这一块时，案例卡的打法、讲述只作兜底，不再并列给（打法本来就是“全片创意策略”缺短版时的兜底；讲述对应脚本总纲的“讲述口吻”）
      const film = c.spine?.film || {}, share = facts.全片?.画面题材组成 || {}, typeNums = visualTypeNumbers(v, (cutsOf(c)?.cuts || []).map(x => x.seconds));
      return {id:c.id, 标题:v.title, 产品:v.product, 时长秒:v.duration, 每秒字数:v.spokenCharsPerSecond,
        案例总纲:caseOutlineBlocks({film, playbook:v.caseCard?.playbook, rhythm:v.caseCard?.rhythm, facts:facts.全片}).map(({key, ...r}) => r),
        ...(!asText(film.scriptOutline?.narration) && v.caseCard?.voice ? {讲述_兜底:v.caseCard.voice} : {}),
        ...(rest && Object.keys(rest).length ? {全片蓝图细节:rest} : {}),
        // 画面类型说明照旧整段带出（每种画面长什么样、用在哪，Agent 靠它知道各类画面的样子；用户 11/20 定保留）。
        // v2.9.43：说明从 caseCard.visualTypes 取（没有就按 composition 兜底），数全是代码量的：时长占比用参照数，平均每画面秒、有大字的镜头占比按每镜和画面切点现算
        画面组合:caseVisualTypes(v).map(x => defined({类型:x.name, 长什么样:x.whatItLooksLike, 用在:x.usedFor, 为什么好用:x.whyItWorks, 画风:x.styleText, 代表镜头:x.referenceShots,
          时长占比:share[x.name] != null ? `${Math.round(share[x.name] * 100)}%` : null, 平均每画面秒:typeNums[x.name]?.平均每画面秒, 有大字的镜头占比:typeNums[x.name] ? `${Math.round(typeNums[x.name].有大字的镜头占比 * 100)}%` : null})),
        画面组合说明:'时长占比是代码按每镜秒数量的（和 case_facts 的画面题材组成同一份）；平均每画面秒按代码量的画面切点算',
        配乐:v.audio?.bgm || null,
        段落:(v.caseCard?.paragraphs || []).map(p => { const sp = (c.spine?.paragraphs || []).find(x => x.id === p.id); const shots = shotsOfParagraph(c, p.id);
          const f = facts.段[p.id] || {};
          return {id:p.id, 作用:p.role, 主旨:sp?.mainIdea?.beats?.map(b => b.idea) || null, 镜头:`${p.fromShot}–${p.toShot}（${shots.length} 镜）`, 秒数:round(shots.reduce((sum, s) => sum + s.seconds, 0)), 画面题材组成:f.画面题材组成, 贴纸数:f.贴纸数}; }),
        说明:'画面类型的叫法（画面组合里的“类型”）就是分镜映射里题材大类要用的词；每段更多原子数用 case_facts 查'};
    }},

  {name:'case_paragraph', description:'看案例的一段：作用和主旨、怎么写（写法、句式）、怎么切、画面逻辑（画什么、画风、人物场景连续性）、这段用了哪几类画面、包装策略、代码量的数（秒数、画面数、字数、大字和贴纸多密）、画面切点、合成统计；有代表性的镜头（每条画面做法配上例子镜头号），带一张这些镜头的截图拼图（frames=false 不要图）。layer=shots（默认，导演默认 paragraph）再加每镜一行：镜头号、口播、画面类型、一句效果；每镜的合成细节用 case_skeleton，一镜的全部拆解用 case_shot。定总纲只要到段，用 layer=paragraph。',
    inputSchema:{type:'object', properties:{case_id:{type:'string'}, paragraph_id:{type:'string', description:'段落 id，见 what=overview 的段落目录'}, paragraph_ids:{type:'array', items:{type:'string'}, description:'要看好几段就一次给全，每段的内容和截图拼图都带上；和 paragraph_id 二选一'}, frames:{type:'boolean', description:'带不带代表镜头的截图拼图，默认带'},
      layer:{type:'string', enum:['paragraph', 'shots'], description:'paragraph 只要段落层（不带逐镜）；shots 再加每镜一行。不给：导演默认 paragraph，其他人默认 shots'}}},
    run: async ({case_id, paragraph_id = null, paragraph_ids = null, frames = true, layer = null}) => {
      const ids = paragraph_ids?.length ? [...new Set(paragraph_ids)] : paragraph_id ? [paragraph_id] : [];
      if (!ids.length) throw new Error('要给 paragraph_id，或者 paragraph_ids 一次给几段');
      // v2.9.40：第 0 步导演定总纲只写到段，逐镜细节第 2 步才用；导演不指定就只给段落层
      const opts = {frames, layer:layer || (process.env.AGENT_NAME === '导演' ? 'paragraph' : 'shots')};
      if (ids.length === 1) return paragraphView(case_id, ids[0], opts);
      // v2.9.26：一次看好几段——每段内容按段排，截图拼图一段一张；“提示”整次只放一次（v2.9.40）
      const parts = await Promise.all(ids.map(id => paragraphView(case_id, id, opts)));
      const bodies = parts.map(p => (p && p.text ? JSON.parse(p.text) : p)).map(({提示, ...b}) => b);
      return withImages({段落:bodies, 提示:TIP}, parts.flatMap(p => p?.images || []));
    }},

  {name:'case_shot', description:'看案例的一镜：口播、时间、画面、意思、原拆解的映射和理由、上屏大字、蓝图镜头库，以及这一镜的合成拆解（效果、看懂的那一招、表意权重、元素逐条：底和叠层画面、大字、表情包，各在哪、什么时候出、起什么作用、带不带音效），附截图条。合成拆解和本片分镜的合成方案是同一套字段。',
    inputSchema:{type:'object', properties:{case_id:{type:'string'}, shot_id:{type:'string'}}, required:['shot_id']},
    run: ({case_id, shot_id}) => { const c = caseOf(case_id), s = shotById(c, shot_id); logViewed(c.id, [s.id], 'case_shot'); return withImages(shotView(c, s), [{file:stripOf(c, s), label:`${s.id} 截图条`}]); }},

  {name:'case_skeleton', description:'案例镜头的骨架，写分镜时照它起稿：每镜的元素种类和层（底 / 叠层）、出现的先后、一镜里几个底、有没有大字和表情包、谁是主体（观众第一眼看的那个，比如表情包当主体）；再给一份本片合成方案格式的起稿——元素照案例那一镜排好，内容空着，“案例这一项”写着案例里这个元素是什么、放哪、起什么作用。把内容换成本片这句话，再按需要增删改；和骨架不一样的地方要在 plan.skeletonWhy 写原因（save_storyboard 会查）。附每镜截图条。',
    inputSchema:{type:'object', properties:{case_id:{type:'string'}, shot_ids:{type:'array', items:{type:'string'}, description:'案例镜头，一次最多 12 镜'}}, required:['shot_ids']},
    run: ({case_id, shot_ids}) => {
      const c = caseOf(case_id), ids = shot_ids.slice(0, 12), rows = [], images = [];
      for (const id of ids) {
        const s = shotById(c, id), comp = shotComposition(c.id, s.id);
        if (!comp) { rows.push({镜:s.id, 说明:'这一镜还没有合成拆解（先跑 scripts/case-composition.mjs）'}); continue; }
        const k = skeletonOf(comp);
        rows.push({镜:s.id, 口播:s.asr, 效果:comp.effect, 那一招:comp.device, 表意权重:comp.weight, 骨架:{先后:k.先后, 底几个:k.底几个, 大字:k.大字, 表情包:k.表情包, 主体:k.主体, ...(k.延续自上一镜 ? {延续自上一镜:k.延续自上一镜, 延续怎么算:k.延续怎么算} : {})}, 起稿:{device:comp.device, weight:comp.weight, elements:k.起稿}});
        images.push({file:stripOf(c, s), label:`${s.id} 截图条`});
      }
      logViewed(c.id, ids, 'case_skeleton');
      return withImages({骨架:rows, 用法:'每镜照所引那一镜的起稿写：内容换成本片这句话，再按需要增删改；和骨架不一样（元素种类和层、几个底、有没有大字和表情包、谁是主体）要在 plan.skeletonWhy 写原因。标“延续自上一镜”的是上一镜就在屏、一直留到这一镜的元素，本片可以接着带，也可以不带'}, images);
    }},

  {name:'case_frames', description:'【原始材料】看原片画面（返回截图，你能直接看）。要写 why。三种取法：shot_ids 每镜取 per_shot 张（1 = 镜头中间；3 = 开头、中间、结尾）；times 取原片任意秒数；sheet=true 把所有截图拼成一张对照图（镜头多时省上下文）。一次最多 24 张。',
    inputSchema:{type:'object', properties:{why:{type:'string', description:'为什么要看原片这几帧'}, case_id:{type:'string'}, shot_ids:{type:'array', items:{type:'string'}}, per_shot:{type:'integer', description:'1 或 3，默认 1'}, times:{type:'array', items:{type:'number'}}, sheet:{type:'boolean'}, width:{type:'integer', description:'每张宽度（像素），不给用默认'}}, required:['why']},
    run: ({why, case_id, shot_ids = [], per_shot = 1, times = [], sheet = false, width = 640}) => {
      needWhy(why);
      const c = caseOf(case_id), picks = [];
      for (const sid of shot_ids) {
        const s = shotById(c, sid);
        const at = per_shot >= 3 ? [s.start + Math.min(0.15, s.seconds * 0.1), (s.start + s.end) / 2, Math.max(s.start, s.end - 0.15)] : [(s.start + s.end) / 2];
        at.forEach((t, i) => picks.push({t, label:`${sid}${at.length > 1 ? `-${i + 1}` : ''} ${t.toFixed(1)}s「${s.asr}」`}));
      }
      for (const t of times) picks.push({t, label:`${t.toFixed(1)}s`});
      if (!picks.length) throw new Error('给 shot_ids 或 times');
      if (picks.length > 24) throw new Error(`一次最多 24 张，这次 ${picks.length} 张；分几次取或用 sheet=true`);
      const files = picks.map(p => ({file:frameAt(frameFile(c, p.t), 0, path.join(tmpDir(), `${c.id}-${Math.round(p.t * 10)}-${width}.jpg`), sheet ? 360 : width), label:p.label}));
      logViewed(c.id, picks.map(p => shotAtTime(c, p.t)), 'case_frames');
      if (sheet) {
        const out = contactSheet(files, path.join(tmpDir(), `sheet-${Date.now()}.jpg`), {cols:4, width:360, title:`案例 ${c.id}`});
        return withImages(`对照图，共 ${files.length} 张`, [{file:out}]);
      }
      return withImages(`共 ${files.length} 张`, files);
    }},

  {name:'case_transcript', description:'【原始材料】原片完整口播和逐字时间轴（原片识别结果，错字照原文）：按段（paragraph_id）或时间范围（from / to 秒）取；按原分镜的口播段分句（每句起止秒），每字起止秒（chars=true 时）、这范围里标注的镜头边界和代码量的实际画面切点。要写 why。',
    inputSchema:{type:'object', properties:{why:{type:'string'}, case_id:{type:'string'}, paragraph_id:{type:'string'}, from:{type:'number'}, to:{type:'number'}, chars:{type:'boolean', description:'带每个字的时间，默认 false'}}, required:['why']},
    run: ({why, case_id, paragraph_id, from, to, chars = false}) => {
      needWhy(why);
      const c = caseOf(case_id), [a, b] = rangeOf(c, {paragraph_id, from, to}), asr = asrOf(c);
      if (!asr) throw new Error('这条案例没有登记原片识别结果（cases.<id>.asr）');
      const list = asr.characters.filter(ch => ch.startMs / 1000 >= a - 0.05 && ch.startMs / 1000 < b);
      // 识别结果标点很少、语速连贯停顿很短，按停顿断不开；句子按原分镜的口播段给（每段起止秒），要更细看逐字时间（chars=true）
      const sentences = c.value.shots.filter(x => x.end > a && x.start < b).map(x => ({text:x.asr, start:x.start, end:x.end}));
      return {范围:[a, b], 口播:list.map(ch => ch.character).join(''), 句:sentences.map(x => ({text:x.text, start:+x.start.toFixed(2), end:+x.end.toFixed(2)})),
        标注镜头边界:c.value.shots.filter(s => s.start >= a - 0.05 && s.start < b).map(s => ({id:s.id, start:s.start, 口播:s.asr})),
        实际画面切点:(cutsOf(c)?.cuts || []).filter(x => x.seconds >= a && x.seconds < b),
        ...(chars ? {逐字:list.map(ch => ({字:ch.character, start:ch.startMs / 1000, end:ch.endMs / 1000}))} : {})};
    }},
  {name:'case_raw_shots', description:'【原始材料】原分镜：每镜起止秒、口播、和上一镜是否同一画面，以及代码量出的实际画面切点（不带任何分析）。按段或时间范围取。要写 why。',
    inputSchema:{type:'object', properties:{why:{type:'string'}, case_id:{type:'string'}, paragraph_id:{type:'string'}, from:{type:'number'}, to:{type:'number'}}, required:['why']},
    run: ({why, case_id, paragraph_id, from, to}) => {
      needWhy(why);
      const c = caseOf(case_id), [a, b] = rangeOf(c, {paragraph_id, from, to});
      return {范围:[a, b], 镜头:c.value.shots.filter(s => s.end > a && s.start < b).map(s => ({id:s.id, paragraph:s.paragraph, start:s.start, end:s.end, 口播:s.asr, 和上一镜同画面:s.sameVisualAsPrevious})),
        实际画面切点:(cutsOf(c)?.cuts || []).filter(x => x.seconds >= a && x.seconds < b)};
    }},
  {name:'case_clip', description:'【原始材料】截原片一小段看动作和节奏：从 from 到 to 秒，按 fps（每秒几帧，默认 5，最多 10）取连续帧拼成一张对照图，每格标秒数和那一刻的口播，实际画面切点处标“切”。一次最多 30 帧。要写 why。',
    inputSchema:{type:'object', properties:{why:{type:'string'}, case_id:{type:'string'}, from:{type:'number'}, to:{type:'number'}, fps:{type:'number'}}, required:['why', 'from', 'to']},
    run: ({why, case_id, from, to, fps = 5}) => {
      needWhy(why);
      const c = caseOf(case_id), step = 1 / Math.min(10, Math.max(1, fps)), times = [];
      for (let t = from; t < to - 1e-6; t += step) times.push(+t.toFixed(2));
      if (!times.length || times.length > 30) throw new Error(`这一段要取 ${times.length} 帧：缩短范围或降低 fps（一次最多 30 帧）`);
      const cuts = (cutsOf(c)?.cuts || []).map(x => x.seconds), asr = asrOf(c);
      const spoken = t => asr ? asr.characters.filter(ch => ch.startMs / 1000 <= t && ch.startMs / 1000 > t - 0.6).map(ch => ch.character).join('') : '';
      const images = times.map(t => ({file:frameAt(frameFile(c, t), 0, path.join(tmpDir(), `${c.id}-${Math.round(t * 10)}-320.jpg`), 320), label:`${t.toFixed(1)}s${cuts.some(x => Math.abs(x - t) < step / 2 + 0.01) ? ' 切' : ''} ${spoken(t)}`}));
      const out = contactSheet(images, path.join(tmpDir(), `clip-${Date.now()}.jpg`), {cols:6, width:320, title:`案例 ${c.id} ${from}–${to} 秒（每秒 ${Math.round(1 / step)} 帧）`});
      logViewed(c.id, times.map(t => shotAtTime(c, t)), 'case_clip');
      return withImages(`${times.length} 帧，实际画面切点：${cuts.filter(x => x >= from && x < to).join('、') || '无'}`, [{file:out}]);
    }},
  {name:'case_packaging', description:'看案例的包装（反结构化成果）。不给段号：全片包装规律，加上当前案例量出来的参照——挑词的规律（多少原样取自口播）、按字数的字号、每种字数至少停多久、不同用途用什么样式、强度档按重拍和铺垫的分布、有字镜头占比、贴纸多密多大。给段号：这段的包装策略和强度档、每镜“原句 → 上屏词”（带颜色样子）、这镜用的样式和用途、包装卡，以及字落定时的样张。数字都是参照，不是目标。',
    inputSchema:{type:'object', properties:{case_id:{type:'string'}, paragraph_id:{type:'string'}, samples:{type:'integer', description:'带几张样张，默认 4，最多 8'}}},
    run: async ({case_id, paragraph_id, samples = 4}) => {
      const facts = await caseFacts(caseOf(case_id).id), ff = facts.全片;
      const c = caseOf(case_id), cards = readJson(path.join(c.dir, 'packaging-cards.json')) || {}, assets = readJson(path.join(c.dir, 'packaging-assets.json'))?.shots || [];
      const pk = c.value.caseCard?.packaging || {}, kt = pk.keyText || {}, po = c.spine?.film?.packagingOutline || {};
      // v2.9.40：空的包装卡（{}）不带，只带有内容的
      const cardOf = sid => { const k = cards[sid] || {}, row = Object.fromEntries([['内容', k.content], ['位置', k.space], ['样子', k.appearance], ['动效', k.motion]].filter(([, x]) => x != null && x !== '' && !(Array.isArray(x) && !x.length))); return Object.keys(row).length ? row : null; };
      const stylesOf = sid => { const a = assets.find(x => x.shotId === sid); return (a?.bindings || []).filter(b => b.group === 'textStyles').map(b => ({样式:b.id, 用途:b.use})); };
      const looksOf = sid => (assets.find(x => x.shotId === sid)?.candidates || []).filter(x => x.group === 'textStyles').map(x => `${x.sample}：${x.description}`);
      const styleUses = {};
      for (const a of assets) for (const b of a.bindings || []) if (b.group === 'textStyles') (styleUses[b.id] ||= {样式:b.id, 用在:[], 用途:[]}).用在.push(a.shotId), styleUses[b.id].用途.push(b.use);
      const film = {口播覆盖与频率:'各段的数用 case.read（what=facts） 查', 大字:{挑什么:kt.wordChoice, 多密:kt.frequency, 样子:kt.look, 位置:kt.position, 动效:kt.motion}, 字幕:pk.subtitle, 梗图:pk.memes, 音效:pk.sound};
      const reference = {说明:'当前案例量出来的参照（和 case.read（what=facts） 同一份），不是目标：偏离案例本身不算差距，观众能感觉到（明显太密、太空、太小、读不完）才算；本片材料不同造成的偏离写清原因即可',
        挑词:ff.包装参照?.挑词 || null, 每处几个字:ff.每处几个字, 按字数的字号:ff.字号, 每种字数在屏多久:ff.包装参照?.每种字数在屏多久 || null, 叠字和撤字:ff.包装参照?.叠字和撤字 || null,
        强度档按重拍和铺垫:ff.包装参照?.强度档按重拍和铺垫 || null, 强度档全片:ff.包装参照?.强度档全片 || null, 有字镜头占比:ff.有字镜头占比, 每分钟几处大字:ff.每分钟大字, 每分钟几张贴纸:ff.每分钟贴纸, 贴纸大小:ff.包装参照?.贴纸大小 || null,
        大字颜色:ff.大字颜色, 大字位置:ff.大字位置, 大字入场:ff.大字入场,
        不同用途的样式:Object.values(styleUses).map(x => ({样式:x.样式, 用在:x.用在, 用途:[...new Set(x.用途)]}))};
      if (!paragraph_id) return {全片包装:film, 参照:reference};
      const {spine} = paragraphOf(c, paragraph_id), shots = shotsOfParagraph(c, paragraph_id);
      const picks = shots.filter(s => fs.existsSync(path.join(c.dir, 'sample-frames/settled', `${s.id}.jpg`))).slice(0, Math.min(8, samples));
      const sfx = caseSfx(c.id), sfxOf = s => (sfx || []).filter(x => x.秒 >= s.start - 0.05 && x.秒 < s.end).map(x => `${x.秒}s ${x.声音?.名字 || x.声音?.类别 || ''}（跟着${(x.跟着 || []).join('、')}）`);
      const text = {段:paragraph_id, 包装策略:spine?.packagingStrategy || null, 音效标注:sfx ? '每镜写了哪几处有音效、什么声音、跟着什么出来（保守：判不准的不算）' : '这个案例还没做音效标注，没有逐镜的音效',
        每镜原句到上屏词:shots.map(s => ({id:s.id, 原句:s.asr, 上屏:(s.keyText || []).map(k => `${k.text}（${k.color}）`), 样子:looksOf(s.id), 样式和用途:stylesOf(s.id), ...(sfx ? {音效:sfxOf(s)} : {}), ...(cardOf(s.id) ? {包装卡:cardOf(s.id)} : {})})),
        这段的数:(({段, 作用, 起止秒, 秒, 大字处数, 每10秒几处大字, 每处几个字, 大字平均在屏秒, 大字覆盖口播, 有字镜头占比, 和别的字同屏的大字占比, 大字颜色, 大字位置, 大字入场, 字号, 入场强度档, 贴纸数, 每10秒贴纸, 贴纸是什么, 贴纸框高中位, 音效}) => ({段, 秒, 大字处数, 每10秒几处大字, 每处几个字, 大字平均在屏秒, 大字覆盖口播, 有字镜头占比, 和别的字同屏的大字占比, 大字颜色, 大字位置, 大字入场, 字号, 入场强度档, 贴纸数, 每10秒贴纸, 贴纸是什么, 贴纸框高中位, 音效}))(facts.段[paragraph_id] || {}), 说明:reference.说明};
      logViewed(c.id, picks.map(s => s.id), 'case_packaging');
      return picks.length ? withImages(text, picks.map(s => ({file:frameAt(path.join(c.dir, 'sample-frames/settled', `${s.id}.jpg`), 0, path.join(tmpDir(), `settled-${s.id}.jpg`), 480), label:`样张 ${s.id}「${s.asr}」`}))) : text;
    }},

  {name:'case_packaging_refs', description:'包装逐镜参考：按图文配合方式召回案例里同类的有字镜头（案例每一镜都标过表意权重、图文配合方式、每处字的用途和节拍），返回每镜排版完成那一帧的样张和它的包装做法：原句、拎的哪类词、几个字、位置区、布局、字号档、样式和用途、入场强度、主色、贴纸、音效。先看本片这一镜的实际画面，定表意权重（packaging 字为主 / shared 图文共担 / visual 画面为主）和图文配合方式（card 纯字卡 / backdrop 画面当底字当主角 / character 人物演字点题 / annotate 资料当证据字做标注 / walkthrough 步骤讲解字逐步标注 / action-closeup 动作特写字说意义），再用这个工具找；给 case_paragraphs（本片这段对应的案例段）会优先给同段的。set_packaging 的包装映射要引用这里看过的一镜。',
    inputSchema:{type:'object', properties:{case_id:{type:'string'}, mode:{type:'string', enum:['card', 'backdrop', 'character', 'annotate', 'walkthrough', 'action-closeup']}, visual_role:{type:'string', enum:['packaging', 'shared', 'visual']},
      case_paragraphs:{type:'array', items:{type:'string'}, description:'本片这段对应的案例段号（总纲里这段的 caseParagraphs）'}, limit:{type:'integer', description:'几镜，默认 4，最多 8'}}, required:['mode']},
    run: ({case_id, mode, visual_role = null, case_paragraphs = [], limit = 4}) => {
      const c = caseOf(case_id), refs = packagingRefs(c.id);
      if (!refs) throw new Error(`案例 ${c.id} 还没有包装分类标注（cases.${c.id}.packagingRefs）`);
      const {note, picks} = recallRefs(refs, {mode, visualRole:visual_role, paragraphs:case_paragraphs, limit});
      const assets = readJson(path.join(c.dir, 'packaging-assets.json'))?.shots || [], tl = readJson(path.join(c.dir, 'timing', 'keytext-timeline.json')) || {}, sfx = caseSfx(c.id);
      const rows = picks.map(f => {
        const s = c.value.shots.find(x => x.id === f.id), l = refs.labels[f.id] || {}, sample = refs.samples[f.id];
        const styles = (assets.find(x => x.shotId === f.id)?.bindings || []).filter(b => b.group === 'textStyles').map(b => `${b.id}（${b.use}）`);
        return {镜:f.id, 段:f.paragraph, 秒:f.seconds, 原句:s?.asr || '', 上屏:(l.texts || []).map(t => `${t.text}〔${refs.uses[t.use] || t.use}·${refs.beats[t.beat] || t.beat}〕`),
          画面在干什么:l.pictureDoing || '', 字在干什么:l.textDoing || '', 表意权重:refs.roles[f.visualRole] || f.visualRole, 配合方式:refs.modes[f.mode] || f.mode, 节拍:refs.beats[f.priority] || f.priority,
          做法:{拎的词:(f.uses || []).map(u => refs.uses[u] || u), 每处几个字:f.charsPerItem, 同屏几处:f.onScreenTogether, 位置区:f.zone, 布局:f.layout, 字号档:f.sizeTier, 主字框高:f.mainBoxH, 样式和用途:styles,
            入场强度:f.entranceStrength, 入场:f.entranceKinds, 主色:f.hueMain, 跟上一镜沿用:Boolean(f.carriedAll),
            贴纸:(tl.stickers || []).filter(x => s && x.start >= s.start - 0.05 && x.start < s.end).map(x => x.what), 音效:sfx ? sfx.filter(x => s && x.秒 >= s.start - 0.05 && x.秒 < s.end).map(x => `${x.声音?.名字 || x.声音?.类别}（跟着${(x.跟着 || []).join('、')}）`) : '案例没做音效标注'},
          ...(sample ? {样张库:`入选「${sample.group}」：${sample.why}`} : {})};
      });
      const images = picks.map(f => ({file:refs.frame(f.id) || path.join(c.dir, 'frames', 'hd', `${f.id}.jpg`), label:`${f.id}（${f.paragraph}）${(refs.labels[f.id]?.mainText || '')}`})).filter(x => fs.existsSync(x.file))
        .map((x, i) => ({file:frameAt(x.file, 0, path.join(tmpDir(), `pkgref-${picks[i]?.id || i}-480.jpg`), 480), label:x.label}));
      logViewed(c.id, picks.map(f => f.id), 'case_packaging_refs');
      // v2.9.45：这种配合方式案例里一镜都没有（梗图为主的案例常这样），记一笔；映射可以引用“全片包装做法”
      if (!picks.length) { logRefMiss(c.id, mode);
        return {配合方式:refs.modes[mode] || mode, ...(note ? {说明:note} : {}), 同类镜头:[], 找不到同类镜头:`案例里没有这种配合方式的有字镜头。set_packaging 的 mapping.case_shot 写「${FILM_PRACTICE}」，learned 写照案例全片包装做法学了什么（看 case_packaging 不给段号的全片包装规律，或给对应段号看这段每镜的原句到上屏词和贴纸）`}; }
      const text = {配合方式:refs.modes[mode] || mode, ...(note ? {说明:note} : {}), 同类镜头:rows, 用法:'挑一镜照着做本片这一镜：拎同一类词、差不多的字数、同一位置区和字号档、同样的入场强度；set_packaging 的 mapping 写参考哪一镜、学了它什么'};
      return images.length ? withImages(text, [{file:contactSheet(images, path.join(tmpDir(), `pkgrefs-${Date.now()}.jpg`), {cols:Math.min(4, images.length), width:480, title:`案例同类镜头：${refs.modes[mode] || mode}（排版完成那一帧）`})}]) : text;
    }},
  {name:'case_facts', description:'查案例的原子数据：原片测量和已有拆解由代码算好存着，只给事实、不加判断，别的工具里的案例参照数也都从这里来。每段：起止秒、秒数、镜头数、画面数（代码量的实际切点）、平均每画面秒、口播字数、每秒字数、平均句长、画面题材组成和顺序、单画面和多画面、截图资料这类镜头、亮度色调（亮度、饱和度、主色调、暗帧占比）、大字处数（原片逐格读出，出现一次算一处）、每 10 秒几处大字、每处几个字、大字平均在屏秒、大字覆盖口播、有字镜头占比、和别的字同屏的比例、大字颜色、位置、入场方式、字号（按字数分档）、入场强度档、贴纸数、每 10 秒贴纸、每张贴纸是什么和什么时候出、贴纸大小、配乐响度、主要表现手法、包装做法。全片另有每分钟大字、每分钟贴纸、配乐节奏、包装参照（挑词、每种字数在屏多久、叠字和撤字、强度档分布、贴纸大小）和各段参照范围。给 paragraph_ids 只看那几段，给 items 只要那几项。数字是参照，不是目标。',
    inputSchema:{type:'object', properties:{case_id:{type:'string'}, paragraph_ids:{type:'array', items:{type:'string'}}, items:{type:'array', items:{type:'string'}, description:'只要哪几项，比如 贴纸数、贴纸是什么、每10秒几处大字、画面题材顺序、亮度色调'}}},
    run: async ({case_id, paragraph_ids = null, items = null}) => {
      const c = caseOf(case_id), f = await caseFacts(c.id);
      const pick = row => (items?.length ? Object.fromEntries(['段', '作用', ...items].filter(k => k in row).map(k => [k, row[k]])) : row);
      const withComp = row => { const st = paragraphCompositionStats(c.id, [row.段]); return st ? {...row, 合成统计:st} : row; };
      const rows = Object.values(f.段).filter(p => !paragraph_ids || paragraph_ids.includes(p.段)).map(strip).map(withComp).map(pick);
      return {说明:f.说明, 来源:f.来源, ...(paragraph_ids ? {} : {全片:items?.length ? Object.fromEntries(items.filter(k => k in f.全片).map(k => [k, f.全片[k]])) : f.全片}), 段:rows};
    }},
  {name:'search_case_shots', description:'按意思在案例镜头里搜（口播、画面、意思、映射都搜），返回最相关的镜头。query 用空格分开几个词，比如“人物 背书 证据”“演示 步骤”“焦虑 压迫”。也可以按合成里的元素筛（has：有表情包、底是纯色、叠了第二张画面、一镜里换底、有大字，几项同时满足），找案例里搭法相近的镜头；只按元素筛时 query 可以不给。',
    inputSchema:{type:'object', properties:{case_id:{type:'string'}, query:{type:'string'}, has:{type:'array', items:{type:'string', enum:Object.keys(ELEMENT_FILTERS)}}, paragraph_id:{type:'string'}, limit:{type:'integer'}}},
    run: ({case_id, query = '', has = [], paragraph_id = null, limit = 12}) => {
      const c = caseOf(case_id);
      if (!String(query).trim() && !has.length) throw new Error('给 query，或 has（按元素筛）');
      let rows = searchShots(c, query, has.length ? c.value.shots.length : limit, paragraph_id);
      if (has.length) { const ok = new Set(filterShots(c.id, has)); if (!ok.size && !shotComposition(c.id, c.value.shots[0]?.id)) throw new Error('这个案例还没有合成拆解，不能按元素筛'); rows = rows.filter(r => ok.has(r.id)).slice(0, limit); }
      return rows.map(r => { const comp = shotComposition(c.id, r.id); return comp ? {...r, 合成:describeComposition(comp)} : r; });
    }},

];
// v3.0 工具家族：读案例只挂这一个，what 选读哪样，其余参数沿用原来那个工具的
TOOLS.push(await family({name:'read', local:TOOLS, intro:'读案例。what 选读哪样；参数说明里标了哪种读法用。', routes:{
  overview:{service:'self', tool:'case_overview', say:'全片：总纲、画面组合、包装规律、段落目录。'},
  paragraphs:{service:'self', tool:'case_paragraph', say:'一段或几段：作用主旨、写法、画面逻辑、量的数、代表截图。'},
  shot:{service:'self', tool:'case_shot', say:'一镜的拆解和合成拆解，附截图。'},
  skeleton:{service:'self', tool:'case_skeleton', say:'几镜的骨架和起稿，附截图。'},
  facts:{service:'self', tool:'case_facts', say:'每段和全片代码量的数（只给数）。'},
  numbers:{service:'planner', tool:'case_numbers', say:'每段量出来的数和各段参照范围。'},
  packaging:{service:'self', tool:'case_packaging', say:'包装：不给段号是全片规律，给段号是这段每镜上屏词和样张。'},
  packaging_refs:{service:'self', tool:'case_packaging_refs', say:'按图文配合方式召回同类有字镜头的样张和做法。'},
  search:{service:'self', tool:'search_case_shots', say:'按意思或合成元素搜案例镜头。'},
  frames:{service:'self', tool:'case_frames', say:'原片截图（按镜头、按秒数或拼图）。'},
  clip:{service:'self', tool:'case_clip', say:'原片一小段连续帧。'},
  transcript:{service:'self', tool:'case_transcript', say:'原片逐字口播和时间轴。'},
  raw_shots:{service:'self', tool:'case_raw_shots', say:'原片原分镜和实际画面切点。'},
}}));
serve({name:'case', tools:TOOLS});
