// 单测用的假大脑：不调模型，把收到的任务（开工材料 + 任务）原样交回，测开工材料里带了什么。
export function stopAll() {}
export async function run({prompt, instructions}) {
  return {failed:null, seconds:0.1, text:`【任务】\n${prompt}\n【说明】\n${String(instructions || '').slice(0, 200)}`};
}
