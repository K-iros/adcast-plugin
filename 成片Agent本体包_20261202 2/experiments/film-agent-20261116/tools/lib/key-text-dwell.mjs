// 关键大字停留下限（v2.9.39，用户 11/23 定）：“任何成片都只有一个最底线，比如 0.5 秒，只要满足这个数字就可以，不需要分案例计算”。
// 数放在装配表 limits.keyTextMinSeconds，不分案例、不分字数（案例量出的“每种字数在屏多久”只当参考，不当门槛）。
// 不够的由代码自己处理，不拒存：先把结束往后补到够；往后补会超出这一镜最后一帧，就把开始往前挪、停到镜尾；这一镜本身都不够长，就去掉这处字。
import {env} from './env.mjs';

export const DEFAULT_KEY_TEXT_MIN_SECONDS = 0.5;
export const keyTextMinSeconds = () => Number(env().limits?.keyTextMinSeconds) || DEFAULT_KEY_TEXT_MIN_SECONDS;

/** 就地改 texts（每项 {id, display, start, end}，帧）：补齐停留，放不下的去掉。返回每处做了什么（一句话一条）。total：这一镜的帧数。 */
export function fixKeyTextDwell(texts, total, {fps = 30, minSeconds = keyTextMinSeconds()} = {}) {
  const need = Math.ceil(minSeconds * fps - 1e-9), notes = [];
  for (let i = texts.length - 1; i >= 0; i -= 1) {
    const t = texts[i], have = t.end - t.start;
    if (have >= need) continue;
    const label = `「${t.display}」只停 ${(have / fps).toFixed(2)} 秒，不到 ${minSeconds} 秒`;
    if (total < need) { texts.splice(i, 1); notes.unshift(`${t.id} ${label}：这一镜只有 ${(total / fps).toFixed(2)} 秒，放不下，去掉这处字`); continue; }
    if (t.start + need <= total) { t.end = t.start + need; notes.unshift(`${t.id} ${label}：结束往后补到第 ${t.end} 帧，停够 ${minSeconds} 秒`); }
    else { t.end = total; t.start = total - need; notes.unshift(`${t.id} ${label}：往后补会超出这一镜，开始往前挪到第 ${t.start} 帧、停到镜尾`); }
  }
  return notes;
}
