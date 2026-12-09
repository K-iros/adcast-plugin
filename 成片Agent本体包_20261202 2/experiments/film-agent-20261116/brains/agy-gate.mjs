// Antigravity 大脑的工具关口（agy 的 PreToolUse hook，brains/antigravity.mjs 每次会话写进工作目录的插件里）。
// 只放行：调这次会话登记的 MCP 工具服务、交结构化结果（finish）、读附图、读 agy 自己写的 MCP 工具说明和工具截图转存；
// 自带的终端、改文件、浏览器、网页、子 Agent 等一律拦下，拦的理由会交回给大脑。每次决定记一行到会话目录的 agy-gate.jsonl。
// v3.2：自带的网页搜索（search_web）只在配置写了 webSearch 时放行（装配表里登记了 webSearch:true 的角色，现在只有写手，查公开知识用）；
// 每次搜的词记进 searchLog（本片 state/web-searches.jsonl）。搜什么由角色说明管，代码不判断搜的内容。打开网页（read_url_content）照旧拦。
//   node brains/agy-gate.mjs <配置文件>   配置：{log, servers:[agy 里的服务名], images:[附图绝对路径], agyHome, webSearch, searchLog, agent}
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const main = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
const config = main ? (() => { try { return JSON.parse(fs.readFileSync(process.argv[2], 'utf8')); } catch { return {}; } })() : {};
const within = (file, dir) => Boolean(file && dir) && path.resolve(file).startsWith(`${path.resolve(dir)}${path.sep}`);

/** 网页搜索的搜索词：agy 的参数名按版本可能不同，常见几种都认，认不出就记 null（完整参数另记）。 */
export const searchQuery = args => { for (const k of ['query', 'Query', 'SearchQuery', 'searchQuery', 'q']) if (typeof args?.[k] === 'string' && args[k].trim()) return args[k].trim(); return null; };

export function decide(input, cfg = config) {
  const name = input?.toolCall?.name || '', args = input?.toolCall?.args || {}, servers = new Set(cfg.servers || []);
  if (name === 'finish') return {ok:true};
  if (name === 'search_web') return cfg.webSearch ? {ok:true, search:true} : {ok:false, why:'网页搜索这次关了：只有写手查公开知识时开，别的资料用 MCP 工具取'};
  if (name === 'call_mcp_tool') return servers.has(args.ServerName) ? {ok:true} : {ok:false, why:`没有登记 MCP 服务 ${args.ServerName}，这次能用的是：${[...servers].join('、')}`};
  // ACP 会话里 MCP 工具直接叫 mcp_<服务名>_<工具名>
  if (/^mcp_/u.test(name)) return [...servers].some(sv => name.startsWith(`mcp_${sv}_`)) ? {ok:true} : {ok:false, why:`${name} 不是这次登记的 MCP 服务的工具`};
  // v3.0：资料地图、本片文档、这份会话的步骤 skill 能直接读（只读），也能列目录
  if (name === 'list_dir') { const dir = args.DirectoryPath || args.Path || args.path || ''; return (cfg.readable || []).some(d => path.resolve(dir) === path.resolve(d) || within(dir, d)) ? {ok:true} : {ok:false, why:`${dir || '这个目录'} 不在能读的范围里：只能列资料地图、本片文档和步骤 skill 的目录`}; }
  if (name === 'read_file' || name === 'view_file') {
    const file = args.AbsolutePath || args.Path || args.path || '';
    if ((cfg.images || []).includes(file)) return {ok:true};
    if ((cfg.readable || []).some(d => within(file, d))) return {ok:true, skill:cfg.skills && within(file, cfg.skills) ? path.relative(cfg.skills, file).split(path.sep)[0] : null};
    if ([...servers].some(s => within(file, path.join(cfg.agyHome || '', 'mcp', s)))) return {ok:true};
    if (input?.conversationId && within(file, path.join(cfg.agyHome || '', 'brain', input.conversationId))) return {ok:true};
    return {ok:false, why:`${file} 不在这次能读的范围里：只能读附图、工具返回的截图、资料地图、本片文档和步骤 skill；别的资料用 MCP 工具取`};
  }
  return {ok:false, why:`${name} 这次关了：只能用 MCP 工具（call_mcp_tool）干活`};
}

if (main) {
  let raw = '';
  process.stdin.on('data', chunk => { raw += chunk; }).on('end', () => {
    let input = {}; try { input = JSON.parse(raw); } catch {}
    const d = decide(input);
    try { if (config.log) fs.appendFileSync(config.log, `${JSON.stringify({at:new Date().toISOString(), tool:input?.toolCall?.name, args:input?.toolCall?.args, ok:d.ok, why:d.why || null})}\n`); } catch {}
    // 读了哪份步骤 skill：记进本片 skill-reads.jsonl（报告的“读了哪些 skill”照旧）
    try { if (d.ok && d.skill && config.skillReads) fs.appendFileSync(config.skillReads, `${JSON.stringify({at:new Date().toISOString(), agent:config.agent || '导演', name:d.skill, how:'agy 自带 skill'})}\n`); } catch {}
    // v3.2：放行的网页搜索记下搜了什么词（只记，不判断）
    try { if (d.ok && d.search && config.searchLog) { const a = input?.toolCall?.args || {}; fs.mkdirSync(path.dirname(config.searchLog), {recursive:true}); fs.appendFileSync(config.searchLog, `${JSON.stringify({at:new Date().toISOString(), agent:config.agent || null, query:searchQuery(a), args:a})}\n`); } } catch {}
    process.stdout.write(JSON.stringify(d.ok ? {decision:'allow'} : {decision:'deny', reason:d.why}));
  });
}
