// 格式不对的工具调用（v2.9.51）：模型写出来的函数调用格式不对时，agy 整条丢掉（回复里是“Malformed function call: call:default_api:<工具>{…}”），
// 工具服务根本收不到，也就回不了“哪里错”。11/24 测试片第 0 步，导演连着 3 次这样存总纲都没存上，以为工具坏了就直接交付。
// 大脑一轮结束后看这一轮：有工具的调用被丢、之后这个工具也没调成功的，就在同一会话里告诉它哪个工具没调上、怎么改，让它改了再调，不收这次交付。
const MALFORMED = /Malformed function call: call:(?:default_api:)?([A-Za-z0-9_]+)/gu;
/** 一段回复里被 agy 丢掉的工具调用（工具名，按出现先后）。 */
export const malformedNames = text => [...String(text || '').matchAll(MALFORMED)].map(m => m[1]);

/** 这一轮里被丢、之后没再调成功的工具。log：按先后记的 [{kind:'malformed', name} | {kind:'tool', name, ok}]。 */
export function unresolvedMalformed(log = []) {
  const out = [];
  log.forEach((e, i) => {
    if (e.kind !== 'malformed' || out.includes(e.name)) return;
    if (!log.slice(i + 1).some(x => x.kind === 'tool' && x.name === e.name && x.ok)) out.push(e.name);
  });
  return out;
}

// 常见几个大参数工具的具体改法；别的工具给通用改法。同一个工具连错 3 次（v2.9.52），改法再切小（SMALLER）
const SMALLER = {
  mcp_workspace_save_outline: '再切小：全片方向也分开存（part="film" 每次只给一两块，比如先 creativeStrategy 和 script，再 pictureAndStoryboard，再 packaging、music、truthRules），分段每次只存 1 段',
  mcp_workspace_save_storyboard: '再切小：每次只存 1 镜',
  mcp_workspace_check_storyboard: '再切小：每次只查 1 镜',
  mcp_shots_cut_shots: '再切小：每次只交 1 段的镜头（part="paragraphs"）',
  mcp_packaging_set_packaging_batch: '再切小：改用 set_packaging 一镜一镜存',
  mcp_footage_set_layers_batch: '再切小：改用 set_layers 一镜一镜交',
  // v3.0 家族工具
  mcp_packaging_save: '再切小：shots 每次只交 1 镜，no_text 单独交一次',
  mcp_footage_place: '再切小：items 每次只交 1 镜',
  mcp_generate_generate: '再切小：items 每次只交 1 个',
  mcp_subagents_start: '再切小：每次只派 1 件，task 写短',
  mcp_workspace_record: '再切小：差距清单每条写短，一次少记几条',
};
const SPECIFIC = {
  mcp_workspace_save_outline: '总纲分块存：先 part="film" 只存全片方向（film），再 part="paragraphs" 每次存 2–3 段（第一次写 total_paragraphs 总段数）；全片方向和每一段都齐了，代码整份检查、存成新版本',
  mcp_workspace_save_storyboard: '一次少交几镜：每次 2–3 镜，分几次存（按镜合并，结果一样）',
  mcp_workspace_check_storyboard: '一次少查几镜：每次 2–3 镜',
  mcp_shots_cut_shots: '按段分块交：part="paragraphs"，每次 1–2 段的镜头；所有段都交齐了代码再一起切',
  mcp_footage_set_layers_batch: '一次少交几镜：每次 2–3 镜',
  mcp_images_generate_images: '一次少交几张：每次 2–3 张',
  mcp_generate_generate_videos: '一次少交几个：每次 2–3 个',
  mcp_subagents_run_subagents: '一次少交几件，task 写短，开工材料代码会自动带',
  mcp_packaging_set_packaging_batch: '一次少交几镜，或者改用 set_packaging 一镜一镜存',
  mcp_subagents_start_subagents: '一次少派几件，task 写短，开工材料代码会自动带',
  // v3.0 家族工具
  mcp_packaging_save: '一次少交几镜：shots 每次 2–3 镜，字体包、不上字的镜头（no_text）可以分开交',
  mcp_footage_place: '一次少交几镜：items 每次 2–3 镜',
  mcp_generate_generate: '一次少交几个：items 每次 2–3 个（图、视频可以分开交）',
  mcp_subagents_start: '一次少派几件，task 写短，开工材料代码会自动带',
  mcp_workspace_record: '差距清单每条写短，一次少记几条',
};
/** 回给模型的那段话：哪个工具没调上、为什么、怎么改。smaller：同一个工具连错 3 次以上的，改法再切小。 */
export function malformedAdvice(names, {smaller = []} = {}) {
  const list = [...new Set(names)];
  return [`刚才那次调用格式坏了，没存上，工具没坏：你调 ${list.join('、')} 时写出来的调用格式不对，被 agy 整条丢掉了，工具没有执行，这次没存上、也没生效。请把内容分成小块重新调用。`,
    '常见原因：一次塞进的参数太长、嵌套太深，或者字符串值没加引号、值里有换行。改法：',
    ...list.map(n => `- ${n}：${smaller.includes(n) ? (SMALLER[n] || '再切小：一次只给一项') : (SPECIFIC[n] || '把参数拆小，一次少给几项，长文字写短')}`),
    '每个字符串值都加引号，值里不要换行。改好再调一次，看到工具返回成功再接着往下做；不要因为调不通就直接交付。'].join('\n');
}
