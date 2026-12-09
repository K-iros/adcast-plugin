// Windows 降级烟测的导演交付 JSON：只记做了什么、库状态和下一步，不假装成片。
const object = properties => ({type:'object', properties, required:Object.keys(properties), additionalProperties:false});
const str = {type:'string'};
const arr = items => ({type:'array', items});

export function schema() {
  return object({
    summary: str,
    actions: arr(object({tool:str, action:str, ok:{type:'boolean'}, note:str})),
    library: object({materials:{type:'integer'}, characters:{type:'integer'}, selected_character_id:{type:['string', 'null']}}),
    next: arr(str),
  });
}
