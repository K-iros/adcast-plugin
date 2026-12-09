// 导演最后交出来的 JSON（交给 Codex 的 --output-schema），按这次跑的步骤范围出。成片、每镜状态、花费、差距清单由代码从本片状态里读，
// 不信 Agent 自己报的；这里只要 Agent 的说明：每一步交了什么、每轮差距和改了什么、还剩哪些差距、没做完的、环境缺什么。
const object = properties => ({type:'object', properties, required:Object.keys(properties), additionalProperties:false});
const str = {type:'string'}, int = {type:'integer'}, arr = items => ({type:'array', items});

export function schema({steps = [0, 1, 2, 3, 4, 5]} = {}) {
  const props = {
    summary:str,
    steps:arr(object({step:int, product:str, rounds:arr(object({round:int, gaps:arr(str), changed:arr(str)})), remainingGaps:arr(str)})),
  };
  if (steps.includes(4) || steps.includes(5)) props.filmVersion = str;
  if (steps.includes(5)) props.realContent = arr(object({what:str, how:str, checked:str}));
  props.unfinished = arr(str);
  props.notes = arr(str);
  return object(props);
}
