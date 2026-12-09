// Antigravity 大脑用的工具表处理（v2.9.1）：agy 一个会话直接给模型的工具定义有总量上限（实测约 1.8 万 token），超了会把一部分工具整个丢掉，
// 模型看不见也调不到。这里给工具表瘦身、估总量；brains/agy-mcp-proxy.mjs 交给 agy 的工具表用 compactTools，brains/antigravity.mjs 开工前用 estTokens 核总量。
export const COMPACT_ABOVE = Number(process.env.AGY_COMPACT_ABOVE || 250); // v2.9.13：工具变多后从 350 降到 250，导演全流程合计约 14.8k（agy 上限按 16k）
export const WAIT_TOOL = {name:'wait_job', description:'取“还在跑”的工具调用结果：job_id 填当时给的任务号；还没好会再说“还在跑”，就再调。拿到前别重复调原工具。', inputSchema:{type:'object', properties:{job_id:{type:'string'}}, required:['job_id']}};
export const HELP_TOOL = {name:'tool_help', description:'看一个工具的完整说明和每个参数怎么填（说明被缩短的工具，第一次用之前先看）。', inputSchema:{type:'object', properties:{name:{type:'string'}}, required:['name']}};
/** 估算 token：中日韩字一字一个，其余四个字符一个。 */
export const estTokens = s => { const t = String(s), cjk = (t.match(/[\u3000-\u9fff\uff00-\uffef]/gu) || []).length; return cjk + Math.ceil((t.length - cjk) / 4); };
/** 参数结构里的说明去掉，类型、枚举、必填、嵌套结构照留。 */
export const stripDesc = v => (Array.isArray(v) ? v.map(stripDesc) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k, x]) => !(k === 'description' && typeof x === 'string')).map(([k, x]) => [k, stripDesc(x)])) : v);
export const firstSentence = d => { const s = String(d || ''), i = s.search(/[。；]/u); return (i > 0 ? s.slice(0, i + 1) : s).slice(0, 120); };
/** 工具表瘦身：大工具留一句话说明和参数结构，完整定义存进 full。only（v3.0.2）：给了就只瘦身这几个名字（不看大小）。 */
export function compactTools(tools, full = {}, {only = null} = {}) {
  let any = false;
  const out = tools.map(t => {
    if (only ? !only.has(t.name) : estTokens(JSON.stringify(t)) <= COMPACT_ABOVE) return t;
    any = true; full[t.name] = t;
    return {...t, description:`${firstSentence(t.description)}（完整说明和每个参数怎么填：先调 tool_help，name 填 ${t.name}）`, inputSchema:stripDesc(t.inputSchema || {type:'object'})};
  });
  return any ? [...out, HELP_TOOL] : out;
}

