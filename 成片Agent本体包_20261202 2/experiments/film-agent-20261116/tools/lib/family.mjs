// 工具家族（v3.0）：同类工具合成一个名字，用一个参数（what、step、kind……）决定干哪件事，分派给原来那个工具的 run，结果原样交回。
// 原来的工具照旧定义（单测、内部互相调用都还在用），只是不再挂给 Agent：装配表 expose 只列家族工具。
// 调用日志记成实际干活的老工具名（另记 via 家族名），交付关口、报告都按老名字认，不用改。
// 家族工具的说明和参数由代码从老工具的定义拼出来：每种读法一句话（routes 里写），参数说明取老工具的，同一件事只写一处。
import {callTool, toolsOf, withImages, WITH_IMAGES} from './mcp.mjs';

/**
 * routes：{取值: {service, tool, say:'一句话说这种读法做什么', map?:args => args}}
 * key：用哪个参数分派（默认 what）；intro：家族一句话；extra：家族自己加的参数（不分派给老工具的不传下去）。
 */
export async function family({name, key = 'what', intro, routes, extra = {}, required = [], local = []}) {
  // service 写 'self' 的是同一个模块里的工具（模块还没 serve，不在 registry 里，直接从 local 取）
  const find = async r => (r.service === 'self' ? local : await toolsOf(r.service)).find(t => t.name === r.tool);
  const props = {}, notes = [], clashes = [];
  // 参数的“样子”（类型、结构、枚举、必填，不看说明）：同名参数在几种读法里样子不一样就是同名不同义，要用 rename 分开叫（v3.0.5，起因 workspace.read 的 paragraphs）
  const shape = def => JSON.stringify(def, (k, v) => (k === 'description' && typeof v === 'string' ? undefined : v));
  for (const [value, r] of Object.entries(routes)) {
    const old = await find(r);
    r.old = old;
    if (!old) throw new Error(`家族 ${name}：${r.service}.${r.tool} 不存在`);
    // rename：{给 Agent 看的名字: 老工具的参数名}，同名不同义的参数（比如 record 里 review 的 round 是第几轮、round 的 round 是轮名）分开叫
    const ren = r.rename || {}, back = Object.fromEntries(Object.entries(ren).map(([a, b]) => [b, a])), base = old.inputSchema || {type:'object', properties:{}};
    r.schema = {...base, properties:Object.fromEntries(Object.entries(base.properties || {}).map(([k, v]) => [back[k] || k, v])), required:(base.required || []).map(k => back[k] || k)};
    const own = Object.keys(r.schema.properties || {}), need = r.schema.required || [];
    // 每种读法只写一句做什么；哪些参数归它用写在参数说明的“（…用）”里，必填的写“（…必填）”，不在这里重复列
    notes.push(`- ${key}=${value}：${r.say}`);
    for (const p of need) (r.needs ||= []).push(p);
    for (const [p, def] of Object.entries(r.schema.properties || {})) {
      if (!props[p]) { props[p] = {...def, _for:[value], _shape:shape(def)}; continue; }
      if (shape(def) !== props[p]._shape) clashes.push(`${p}（${props[p]._for.join('、')} 和 ${value} 样子不一样）`);
      props[p]._for.push(value);
      // 同名参数在几种读法里意思不一样：说明合在一起，标明哪种读法
      if (def.description && def.description !== props[p].description) props[p].description = [props[p].description, def.description].filter(Boolean).join('；');
    }
  }
  if (clashes.length) throw new Error(`家族 ${name}：同名参数样子不一样，用 rename 分开叫：${clashes.join('；')}`);
  const mustFor = p => Object.entries(routes).filter(([, r]) => (r.needs || []).includes(p)).map(([v]) => v);
  const properties = {[key]:{type:'string', enum:Object.keys(routes), description:`做哪件事，见上面的列表`}, ...Object.fromEntries(Object.entries(props).map(([p, {_for, _shape, ...def}]) => { const must = mustFor(p), all = Object.keys(routes), rest = all.filter(v => !_for.includes(v)), who = _for.length === all.length ? '' : _for.length > all.length / 2 ? `除 ${rest.join('、')} 外都用` : `${_for.join('、')} 用`, req = must.length && must.length === _for.length ? (who ? '必填' : '都必填') : must.length ? `${must.join('、')} 必填` : '', tag = who || req ? `（${[who, req].filter(Boolean).join('，')}）` : ''; return [p, tag ? {...def, description:`${tag}${def.description || ''}`} : def]; })), ...extra};
  return {
    name,
    description:[intro, ...notes].join('\n'),
    inputSchema:{type:'object', properties, required:[key, ...required]},
    logAs:args => routes[args?.[key]]?.tool,
    run:async (args = {}) => {
      const r = routes[args[key]];
      if (!r) throw new Error(`${key} 只能是：${Object.keys(routes).join('、')}`);
      const allowed = new Set(Object.keys(r.schema.properties || {})), rest = Object.fromEntries(Object.entries(args).filter(([k]) => k !== key && allowed.has(k)));
      const named = Object.fromEntries(Object.entries(rest).map(([k, v]) => [(r.rename || {})[k] || k, v]));
      const input = r.map ? r.map(named, args) : named;
      return r.service === 'self' ? r.old.run(input) : callTool(r.service, r.tool, input);
    },
  };
}

/** 换个名字挂出去（一件事一个工具、只是改名并进家族的）：日志照记老名字。 */
export const alias = (tool, name, patch = {}) => ({...tool, name, logAs:() => tool.name, ...patch});

/** 几次调用的结果合成一个返回：文字按顺序接起来，图都带上。parts：[{label, value}]。 */
export function combine(parts) {
  const texts = [], images = [];
  for (const {label, value} of parts) {
    const head = label ? `## ${label}\n` : '';
    if (value && value[WITH_IMAGES]) { texts.push(`${head}${value.text}`); images.push(...value.images); }
    else texts.push(`${head}${typeof value === 'string' ? value : JSON.stringify(value, null, 1)}`);
  }
  return images.length ? withImages(texts.join('\n\n'), images) : texts.join('\n\n');
}
