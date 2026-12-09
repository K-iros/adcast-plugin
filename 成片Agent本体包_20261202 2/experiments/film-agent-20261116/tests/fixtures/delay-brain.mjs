// 单测用的假大脑：任务里写了 DELAY=<毫秒> 就等这么久再交回，写了 FAIL 就交回失败；不调模型。
export function stopAll() {}
export async function run({prompt}) {
  const ms = Number(String(prompt).match(/DELAY=(\d+)/u)?.[1] || 100);
  await new Promise(r => setTimeout(r, ms));
  if (/FAIL/u.test(prompt)) return {failed:'假失败', seconds:ms / 1000, text:''};
  return {failed:null, seconds:ms / 1000, text:`做完了（等了 ${ms} 毫秒）`};
}
