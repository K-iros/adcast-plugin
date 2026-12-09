// 分镜（v2.8 起升级成“镜头合成方案”）：每一镜写链（text、audienceGets、caseShot）和 plan——
//   案例那一镜怎么合成的从案例合成拆解里读（不用重抄），本片这一镜写 plan：effect 要达成的效果、device 看懂的那一招（和案例那一镜不一样写 deviceWhy）、
//   weight 意思主要靠什么讲、elements 画面原子和包装原子的元素列表（字段见 tools/lib/composition.mjs，和案例拆解同一套）、why 为什么这样合成；
//   realSource：这一镜需要真实来源时写要求。视频元素写来源（v2.9.38：素材写 clip、生成写 prompt，过关后代码直接交生成；写了真实来源要求的只能用素材），不写具体的字、样式、精确时间（第 4 步定）。
//   代码只查结构（compositionProblems），不判合成得好不好。
// 下面是 v2.3–v2.7 的旧格式（mapping），旧运行的报告、对照页还要读，留着：
//   链：text（口播）、audienceGets（要观众得到什么）、caseShot（参考的案例镜头）；
//   映射（结构化）：mapping.case 和 mapping.ours 用同一套字段——genre 画面题材大类（用词和案例拆解的画面类型一致）、scene 场景、
//     people 人物（有人物才写；要和前面某一镜是同一个人，写“同 shot_xxx 的人物”）、action 动作或事件、technique 表现手法；
//     ours 另写 composition 构图；最后 mapping.why 一句话说明为什么这样迁移；
//   realSource：这一镜需要真实来源时写要求，比如“不能生成，要用客户真实素材：……”；不需要就不写。
// 素材在第 3 步按画面设计召回后再定（素材库召回不到再生成）。
// 代码只查确定的事（A 部分）：链和映射字段齐不齐、案例那一镜的题材大类是不是案例拆解里的叫法、“同 shot_xxx”指的是前面已有的镜头、口播和切镜一致。
// 只提示、不拦：本片题材大类不在案例的叫法里。
import {compositionProblems, skeletonDiff, DEVICES as COMPOSITION_DEVICES, PICTURE_KINDS} from './composition.mjs';
import {normalize} from './anchor.mjs';
import {spokenForm} from './spoken.mjs';
import {fieldLimitProblems} from './field-limits.mjs';
export const STORYBOARD_FILE = 'docs/storyboard.json';
export const SOURCES = ['seedance', 'image_gen', 'library', 'code'];
export const SOURCE_NAME = {seedance:'Seedance 生成视频', image_gen:'图片生成', library:'素材库', code:'代码渲染'};
export const SEEDANCE_MAX_SECONDS = 15;
const strip = text => String(text || '').replace(/[\s，。、！？,.!?；;：:“”"']/gu, '');
export const caseRefs = row => String(row?.caseShot || '').split(/[,，、\s]+/u).filter(Boolean);
export const hasMustBeReal = text => { const t = String(text || '').replace(/[\s。；;，,、.—\-（）()]/gu, ''); return Boolean(t) && !/^(无|没有|不需要|暂无|none|null|n\/a)$/iu.test(t); };
/** 这一镜的合成方案（v2.8）；旧格式分镜返回 null。 */
export const planOf = row => (row?.plan && typeof row.plan === 'object' ? row.plan : null);
/** 这一镜底的题材：新格式取第一个底的 genre，旧格式取 mapping.ours.genre。统计、参考图都按它。 */
export const genreOf = row => { const p = planOf(row); const g = p ? (p.elements || []).find(e => e?.layer === '底' && PICTURE_KINDS.includes(e?.kind))?.genre : row?.mapping?.ours?.genre; return String(g || '').trim() || null; };
/** 这一镜画面写了什么（给生成提示词改写参照）：新格式取画面原子的内容和位置，旧格式取场景、动作、人物、构图。 */
export const designTextOf = row => { const p = planOf(row); if (p) return (p.elements || []).filter(e => PICTURE_KINDS.includes(e?.kind)).map(e => [e.content, e.position].filter(Boolean).join('，')).join('；'); const m = row?.mapping?.ours || {}; return [m.scene, m.action, m.people, m.composition].filter(Boolean).join('，'); };
/** 要和哪一镜是同一个人：“同 shot_xxx 的人物”（新格式在画面元素的内容里写，旧格式在 people 里）。 */
export const samePersonAs = row => { const p = planOf(row); const text = p ? (p.elements || []).map(e => e?.content || '').join(' ') : String(row?.mapping?.ours?.people || ''); return text.match(/同\s*(shot_\d{3})/u)?.[1] || null; };
/** 口播里一段字从第几个字起（去掉空白标点后比，要只出现一次）。 */
export function textPhraseIndex(text, phrase) {
  const t = normalize(text).text, find = p => { const starts = []; for (let i = t.indexOf(p); i >= 0; i = t.indexOf(p, i + 1)) starts.push(i); return starts; };
  const p = normalize(phrase).text;
  if (!p) return {index:-1, count:0};
  let starts = find(p);
  // v3.0（D10）：照写的找不到，按念法再找一次（at 写“2024年”、口播是“二零二四年”都认）
  if (!starts.length) { const q = normalize(spokenForm(phrase)).text; if (q && q !== p) starts = find(q); }
  return starts.length === 1 ? {index:starts[0], count:1} : {index:-1, count:starts.length};
}

function chainProblems(row, caseShots) {
  const missing = [];
  if (!String(row.audienceGets || '').trim()) missing.push('要观众得到什么（audienceGets）');
  const refs = caseRefs(row);
  if (!refs.length || !refs.every(id => /^s\d{3}$/u.test(id))) missing.push('参考的案例镜头 id（caseShot，和案例工具里的写法一样，几镜用逗号分开）');
  else if (caseShots && refs.some(id => !caseShots.has(id))) missing.push(`参考的案例镜头 ${refs.filter(id => !caseShots.has(id)).join('、')} 不存在`);
  return missing;
}
/** 新格式一镜的格式问题。caseComps：案例镜头 → 合成拆解（有就比：那一招不一样要写 deviceWhy；和那一镜的骨架不一样要写 skeletonWhy）。caseDevices 是旧参数，只比那一招。 */
function planRowProblems(row, {caseShots, order, caseDevices, caseComps}) {
  // v2.9.25：给下游看方向的几项有字数上限（tools/lib/field-limits.mjs），元素的 content 不限
  const out = [...chainProblems(row, caseShots), ...fieldLimitProblems(row)], p = planOf(row), ref = caseRefs(row)[0], cc = caseComps?.get(ref) || null;
  out.push(...compositionProblems(p, {side:'ours', shot:{text:row.text}, phraseIndex:textPhraseIndex}).map(x => `合成方案：${x}`));
  // v2.9.38：写了真实来源要求的镜头只能用素材，视频元素不能写 origin=生成（代码也不会交）
  if (hasMustBeReal(row.realSource) && (p?.elements || []).some(e => e?.origin === '生成')) out.push('这一镜写了真实来源要求，只能用客户素材：视频元素的 origin 不能写生成');
  const diff = p && cc ? skeletonDiff(p, cc) : [];
  if (diff.length && !String(p.skeletonWhy || '').trim()) out.push(`合成方案和案例 ${ref} 的骨架不一样（${diff.join('；')}），要在 plan.skeletonWhy 写原因`);
  const caseDevice = cc?.device || caseDevices?.get(ref);
  if (caseDevice && COMPOSITION_DEVICES.includes(p?.device) && p.device !== caseDevice && !String(p.deviceWhy || '').trim()) out.push(`本片这一镜的那一招（${p.device}）和案例那一镜（${caseDevice}）不一样，要在 plan.deviceWhy 写为什么`);
  const same = samePersonAs(row);
  if (same && order && !(order.has(same) && order.get(same) < order.get(row.shotId))) out.push(`“同 ${same} 的人物”要指前面已有的镜头`);
  return out;
}
/** v2.2 以前的分镜写的是 materials 或 layers，换成统一的画面素材读（报告、统计兼容旧运行）。 */
export function materialsOf(row) {
  if (Array.isArray(row?.materials)) return row.materials;
  const map = {generate:'seedance', footage:'library', recall:'library', card:'code', real:'code'};
  return (row?.layers || []).map(l => ({type:l.source === 'generate' ? 'video' : 'image', source:map[l.source] || l.source, content:l.content}));
}

const FIELDS = {genre:'题材大类', scene:'场景', action:'动作或事件', technique:'表现手法'};
// 让人看懂的那一招（v2.7）：五选一，本片这一镜要对得上案例那一镜；不一样要写 deviceWhy
export const DEVICES = ['比喻', '夸张', '反差', '证据', '代入'];
/** 一镜的格式问题。新格式（plan）按合成方案查；旧格式（mapping）照旧查。genres：案例拆解里的画面题材叫法（只旧格式用）；order：镜头顺序；caseDevices：案例镜头的那一招。 */
export function rowProblems(row, {caseShots = null, genres = null, order = null, caseDevices = null, caseComps = null} = {}) {
  if (planOf(row) || !row.mapping) return planRowProblems(row, {caseShots, order, caseDevices, caseComps});
  const missing = chainProblems(row, caseShots);
  const m = row.mapping || {};
  for (const side of ['case', 'ours']) for (const [k, name] of Object.entries(FIELDS)) if (!String(m[side]?.[k] || '').trim()) missing.push(`映射 ${side === 'case' ? '案例那一镜' : '本片这一镜'}的${name}（mapping.${side}.${k}）`);
  if (!String(m.ours?.composition || '').trim()) missing.push('本片这一镜的构图（mapping.ours.composition）');
  if (!String(m.ours?.firstLook || '').trim()) missing.push('观众第一眼看到什么、怎么就懂了（mapping.ours.firstLook）');
  for (const side of ['case', 'ours']) if (!DEVICES.includes(String(m[side]?.device || '').trim())) missing.push(`${side === 'case' ? '案例那一镜' : '本片这一镜'}让人看懂的那一招（mapping.${side}.device，${DEVICES.join(' / ')} 选一个）`);
  if (DEVICES.includes(m.case?.device) && DEVICES.includes(m.ours?.device) && m.case.device !== m.ours.device && !String(m.deviceWhy || '').trim()) missing.push(`本片这一镜的那一招（${m.ours.device}）和案例那一镜（${m.case.device}）不一样，要在 mapping.deviceWhy 写为什么`);
  if (!String(m.why || '').trim()) missing.push('一句话说明为什么这样迁移（mapping.why）');
  if (genres && m.case?.genre && !genres.has(String(m.case.genre).trim())) missing.push(`案例那一镜的题材大类要用案例拆解里的叫法（${[...genres].map(g => `「${g}」`).join('')}），写成了「${m.case.genre}」`);
  const same = samePersonAs(row);
  if (same && order && !(order.has(same) && order.get(same) < order.get(row.shotId))) missing.push(`“同 ${same} 的人物”要指前面已有的镜头`);
  return missing;
}

export function storyboardProblems({storyboard, shots, caseShots, genres = null, caseDevices = null, caseComps = null}) {
  const problems = [];
  if (!storyboard?.version) return ['还没有分镜：用 workspace.save_storyboard 存（每镜要有链和合成方案）'];
  if (!shots.length) return ['还没有切镜'];
  const order = new Map(shots.map((s, i) => [s.id, i]));
  for (const shot of shots) {
    const row = storyboard.shots?.[shot.id];
    if (!row) { problems.push(`${shot.id}：分镜里没有这一镜`); continue; }
    const missing = rowProblems({...row, shotId:shot.id}, {caseShots, genres, order, caseDevices, caseComps});
    if (strip(row.text) !== strip(shot.text)) missing.push(`口播和现在的切镜不一致（分镜「${String(row.text || '').trim()}」，切镜「${shot.text.trim()}」）`);
    if (missing.length) problems.push(`${shot.id}：缺 ${missing.join('、')}`);
  }
  return problems;
}

/** 提示（不拦）：现在没有。本片题材按画面实际是什么写，不和案例叫法比；案例没有的题材在 compare_storyboard 统计里单列“本片新题材”。留着这个口子给以后的提示。 */
export function storyboardHints() {
  return [];
}
