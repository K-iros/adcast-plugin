// 分镜合成方案里给下游“看方向、当标签”的几项字数上限（v2.9.25）。字数和总纲同一个数法：去掉空白，标点也算。
// 为什么是这些数：
//   - 一镜一般两三秒，观众在这一镜只接得住一个点；这几项讲的就是这一个点，一句话（约二三十个字）说得清，写成大段只会冲淡要点；
//   - 这几项给后面的人看方向、当标签用，不进生成提示词；写分镜的每个字都要模型一个个写出来，字越多越慢。
// 不限：元素的 content（画什么、讲什么）——后面生图、生成视频照它写提示词，宁可写全；口播 text 照稿子。
import {countChars} from './outline-blocks.mjs';

export const FIELD_LIMITS = {
  audienceGets:{max:30, name:'要观众得到什么（audienceGets）', what:'这一镜让观众得到的一个点，一句'},
  effect:{max:40, name:'要达成的效果（plan.effect）', what:'观众第一眼看到什么、怎么懂，一句'},
  why:{max:40, name:'为什么这样合成（plan.why）', what:'一句'},
  skeletonWhy:{max:40, name:'改骨架的原因（plan.skeletonWhy）', what:'一句'},
  deviceWhy:{max:40, name:'换那一招的原因（plan.deviceWhy）', what:'一句'},
  realSource:{max:50, name:'真实来源要求（realSource）', what:'用什么、不能用什么，一两句'},
  note:{max:50, name:'备注（note）', what:'一两句'},
  role:{max:20, name:'元素作用（elements[].role）', what:'一个短语'},
  position:{max:30, name:'元素放哪多大（elements[].position）', what:'一个短语；底写构图'},
  // 生成视频的提示词（v2.9.38，分镜画师写、过关后代码直接交）：主体、动作、机位景别、场景、光线色调、画风各一短语就写得清；
  // 不开口、不出字、不露正脸、原创这些工具会自动加，不用写。比导演以前写的中位数略长一点，写短写准，也不把画师的输出撑大
  prompt:{max:120, name:'生成提示词（elements[].prompt）', what:'主体、动作、机位景别、场景、光线色调、画风，各一短语'},
};
/** 参数说明用：“一句，不超过 N 字” */
export const limitNote = key => `${FIELD_LIMITS[key].what}，不超过 ${FIELD_LIMITS[key].max} 字（代码数，超了存不进）`;

/** 一镜分镜里超长的项：返回问题清单（每条写清哪一项、几个字、上限多少）。 */
export function fieldLimitProblems(row) {
  const out = [], p = row?.plan || {};
  const check = (key, value, where = '') => { const n = countChars(String(value ?? '')); const l = FIELD_LIMITS[key]; if (n > l.max) out.push(`${where}${l.name} ${n} 字，上限 ${l.max} 字（${l.what}）`); };
  check('audienceGets', row?.audienceGets); check('realSource', row?.realSource); check('note', row?.note);
  for (const k of ['effect', 'why', 'skeletonWhy', 'deviceWhy']) check(k, p[k]);
  (p.elements || []).forEach((e, i) => { check('role', e?.role, `第 ${i + 1} 个元素：`); check('position', e?.position, `第 ${i + 1} 个元素：`); if (e?.prompt) check('prompt', e.prompt, `第 ${i + 1} 个元素：`); });
  return out;
}
