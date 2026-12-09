// 第 3 步照分镜自动落纯色底（v3.0，D13）：分镜过关的镜头里，第一个底是纯色底、这一镜还没有画面的，代码照分镜写的颜色落上（导演看结果、要改照常用 footage.place）。
// 颜色：元素的 content / position 里写了 #RRGGBB 就用它；写了颜色字就照字；都没写用黑色——11/23–24 两条测试片导演手动落的 39 处纯色底全是 #000000。
// 只落纯色底：素材的起点和缩放、生图的提示词和要画对的字、叠层的框，以往导演都按画面判断过（两条片子 12 处素材全改过起点或缩放），代码照默认做会改变效果，所以不自动落。
import {stepRange} from '../../runtime/assemble.mjs';
import {task, readState} from './env.mjs';
import {planOf} from './storyboard.mjs';

const WORDS = [[/黑/u, '#000000'], [/白/u, '#ffffff'], [/灰/u, '#808080'], [/红/u, '#c8102e'], [/黄/u, '#ffd400'], [/蓝/u, '#1f4e9e'], [/绿/u, '#1e8449'], [/紫/u, '#6c3483'], [/橙|橘/u, '#f39c12'], [/粉/u, '#f5b7c5']];
export function colorOf(el) {
  const t = `${el?.content || ''} ${el?.position || ''}`, hex = t.match(/#[0-9a-fA-F]{6}\b/u)?.[0];
  if (hex) return hex.toLowerCase();
  for (const [re, c] of WORDS) if (re.test(t)) return c;
  return '#000000';
}
/** 这几镜里要自动落纯色底的：任务做到第 3 步，第一个底是纯色底，这一镜还没有画面。 */
export function colorBases(storyboard, shotIds) {
  if (!stepRange(task()).includes(3)) return [];
  return shotIds.flatMap(id => {
    const els = planOf(storyboard.shots?.[id])?.elements || [], base = els.find(e => e?.layer === '底');
    if (base?.kind !== '纯色底' || readState(`visuals/${id}.json`)) return [];
    return [{shotId:id, color:colorOf(base), why:`分镜写的底是纯色底（${String(base.content || '').slice(0, 40)}），代码照分镜自动落`}];
  });
}
