// 子 Agent 开工带的案例材料（v2.9.41，按 11/23 案例拆解产物使用审计补）：纯函数，subagents.mjs 读好数据后调。
//   脚本写手：案例口播全文，每段前面带上案例卡里这段的作用、写法、句式（以前写手只拿到口播，每次开工都自己重拆一遍）。
//   分镜画师：案例的画面类型（叫法、长什么样、用在哪、时长占比按代码量）和案例的切镜（总纲的切镜加案例卡的切镜规律）。以前要自己调 case_overview 拿叫法。
//   v2.9.43：画面类型说明从 caseCard.visualTypes 取，没有就按 composition 兜底（lib/visual-types.mjs）。
//   v2.9.44（用户 11/24 定）：每类带上代表镜头号（visualTypes.referenceShots），再说一句想看样子用 case_frames 按镜头号取截图。
import {caseOutlineBlocks} from './outline-blocks.mjs';
import {caseVisualTypes} from './visual-types.mjs';

/** 案例口播全文和每段写法。caseValue：case.json。 */
export function caseTranscriptText(caseValue) {
  if (!caseValue?.shots) return '## 参考案例口播\n\n（案例没有逐镜口播）';
  const paras = [];
  for (const s of caseValue.shots) { const last = paras.at(-1); if (last && last.id === s.paragraph) last.text += s.asr || ''; else paras.push({id:s.paragraph, text:s.asr || ''}); }
  const cards = new Map((caseValue.caseCard?.paragraphs || []).map(p => [p.id, p]));
  const one = p => {
    const k = cards.get(p.id) || {}, pats = (k.sentencePatterns || []).filter(Boolean);
    return [`【${p.id}】${k.role ? `作用：${k.role}` : ''}`.trim(), ...(k.howWritten ? [`写法：${k.howWritten}`] : []),
      ...(pats.length ? [`句式：${pats.map((x, i) => `${i + 1}. ${x}`).join(' ')}`] : []), `口播：${p.text}`].join('\n');
  };
  return `## 参考案例口播和每段写法（口播是原片识别稿，有少量错字，按意思理解；【】里是段落编号；作用、写法、句式是案例拆解，学的是推进方式，不是要填的模板）\n\n${paras.map(one).join('\n\n')}`;
}

/** 案例的画面类型和切镜。share：代码量的画面题材组成（case_facts 全片，0–1）；film：案例蓝图的 film。 */
export function caseVisualsText({caseValue, share = {}, film = {}}) {
  if (!caseValue) return '';
  const pic = caseOutlineBlocks({film, rhythm:caseValue.caseCard?.rhythm}).find(b => b.key === 'pictureAndStoryboard')?.内容 || '';
  const cut = pic.split('\n').filter(l => /^切镜(规律（案例卡）)?：/u.test(l));
  const all = caseVisualTypes(caseValue), hasRefs = all.some(x => x.referenceShots.length), bare = t => String(t || '').trim().replace(/[。；;，,\s]+$/u, '');
  const types = all.map(x => `- ${x.name}${share[x.name] != null ? `（全片时长约 ${Math.round(share[x.name] * 100)}%）` : ''}：${bare(x.whatItLooksLike)}${x.usedFor ? `；用在：${bare(x.usedFor)}` : ''}${x.referenceShots.length ? `；代表镜头：${x.referenceShots.join('、')}` : ''}`);
  return ['## 案例的画面类型和切镜（分镜里底的 genre 用这些叫法；时长占比是代码按秒量的）', '', ...(types.length ? types : ['（案例没有画面类型说明）']),
    ...(hasRefs ? ['', '想看某类画面长什么样，用 case.read（what=frames） 按这些代表镜头号取截图（shot_ids 给镜头号，镜头多用 sheet=true，要写 why）。'] : []),
    ...(cut.length ? ['', ...cut.map(l => `- ${l}`)] : [])].join('\n');
}
