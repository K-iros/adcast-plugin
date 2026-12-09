// 重做次数（纯函数，生成工具和单测共用）：一镜第一次生成成功之后再生成，算一次重做；全片重做合计有上限。
/** 全片已经用掉的重做次数：每镜成功生成的次数减一，加起来。 */
export const filmRedosUsed = histories => histories.reduce((a, h) => a + Math.max(0, (h || []).length - 1), 0);

/** 给这批要提交的镜头分配重做名额：没生成过的不算重做；算重做的按顺序占名额，名额用完的标上拒绝原因（不提交、不花钱）。 */
export function allocateRedos(items, historyOf, max) {
  const used = filmRedosUsed(Object.values(historyOf));
  let left = Math.max(0, max - used);
  return items.map(item => {
    if (!(historyOf[item.slot || item.shot_id] || []).length) return item; // slot：同一镜的主画面和叠层视频分开算
    if (left > 0) { left -= 1; return item; }
    return {...item, _filmRedoRefused:`全片重做合计已经用到上限 ${max} 次（之前用了 ${used} 次，这批前面的镜头占了剩下的），${item.shot_id} 不能再重做。还能：保留现有那版、换素材（footage.place（kind=clip））`};
  });
}
