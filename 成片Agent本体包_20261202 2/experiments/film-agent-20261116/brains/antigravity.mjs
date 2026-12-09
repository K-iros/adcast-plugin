// 大脑适配器：Antigravity（agy 自带的 ACP 服务，Gemini 4）。接口和 brains/codex.mjs 一样：run() 跑一次，返回最后交出的结果；stopAll() 停掉在跑的。
// 用在哪由装配表定：子 Agent 写 brain: "antigravity"（可再写 model），或任务单写 brain；不写就是本机 Codex。
//
// 走 `agy acp`（Agent Client Protocol，stdio JSON-RPC），一次 run() 起一个 agy 进程、开一个会话：
//   - 工具只对这个会话生效：session/new 带上这次的 MCP 工具服务（agy 里叫 mcp_<服务名>_<工具名>），不碰用户全局的 mcp_config.json；
//   - 关掉自带工具：工作目录 = 会话目录下的 workspace/，git init（agy 找规则和 skill 只找到这里，读不到仓库根的 AGENTS.md、.agents/）；
//     workspace/.agents/plugins/film-agent/hooks.json 的 PreToolUse 交给 brains/agy-gate.mjs：只放行这次登记的 MCP 工具和 agy 自己转存的工具截图，
//     终端、读写文件、浏览器、网页、子 Agent 一律拦下（拦下后理由交回模型，它接着用 MCP 工具做）；权限请求只批 MCP 工具；加 --sandbox，不加载自带 skill。
//     v3.2：装配表里登记了 webSearch:true 的子 Agent（现在只有写手）放开自带的网页搜索 search_web，每次搜的词记进本片 state/web-searches.jsonl（见 agy-gate.mjs）。
//     不用 --dangerously-skip-permissions。
//   - 长调用：agy 单次 MCP 调用 3 分钟硬上限（进度通知也续不了），每个服务套一层 brains/agy-mcp-proxy.mjs：超过两分半先交回“还在跑”和任务号，
//     模型用同一服务的 wait_job 取结果。代理顺便把每次交回的结果记下来（ACP 事件里没有工具结果），这里按服务和工具名补进 events.jsonl。
//   - 附图直接放进提示（ACP 收图）。
// 事件：ACP 原始消息存 acp-events.jsonl，再翻成和 Codex 一样的 events.jsonl / timeline.jsonl（thread.started、reasoning、agent_message、
// mcp_tool_call、error，最后 turn.completed 带用量），timing、报告、Studio 页面照常读。
// 用量对齐 Codex 口径：input_tokens = 输入 + 缓存命中，cached_input_tokens = 缓存命中，output_tokens 含思考，reasoning_output_tokens = thoughtTokens。
// 网络断了（v2.9.2，v2.9.22 补认法）：一轮以 agy 的网络报错结束（v2.9.22 起也认不带 API error 的“There was a network issue … please try again”，带不带 ⚠ 都认，只看最后一条、没交出结果才算）、或 ACP 错误是网络错误，就等网络恢复（brains/net-probe.mjs 探测，最多 15 分钟），在同一个会话里接着做，
// 最多续 NET_RESUMES 次，不算交付、不占 JSON 重试次数；续了几次、等了多久写进 timeline（network.resumed）和返回值 network。agy 进程自己崩了由编排器自动续跑。
// 出错（登录、额度、模型不可用、超时、停在非正常原因）都写进 failed 交回调用方，不静默卡住；超过 STALL_MINUTES 分钟 agy 没有任何消息也停下报错。
// 结构化交付：ACP 没有 json-schema 约束，说明里给 schema、在最后一段回复里解析 JSON（并查 schema 顶层必填字段）；不合格就在同一会话里再要一次，最多 SCHEMA_RETRIES 次。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {compactTools, estTokens, WAIT_TOOL, HELP_TOOL} from './agy-tools.mjs';
import {decide} from './agy-gate.mjs';
import {NETWORK_ERROR, SERVICE_BUSY, isNetworkOnly, turnBrokeByNetwork, busyBackoffSeconds, splitNetworkWarnings, waitForNetwork} from './net-probe.mjs';
import {malformedNames, unresolvedMalformed, malformedAdvice} from './agy-malformed.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const GATE = path.join(ROOT, 'brains', 'agy-gate.mjs');
const PROXY = path.join(ROOT, 'brains', 'agy-mcp-proxy.mjs');
const AGY_HOME = path.join(os.homedir(), '.gemini', 'antigravity-cli');
const q = s => `"${String(s).replace(/(["\\$`])/gu, '\\$1')}"`;
const STALL_MINUTES = Number(process.env.AGY_STALL_MINUTES || 20), SCHEMA_RETRIES = 2;
// 一个会话里，因为工具调用格式不对被 agy 丢掉而回去改的最多次数（v2.9.51；v2.9.52 起一发现就打断这一轮，改成 6 次）；同一个工具连错几次改法再切小
const MALFORMED_ASKS = 6, MALFORMED_SMALLER_AFTER = 3;
// 交付以后编排器在同一会话里接着追问的最多次数（v2.9.52，交付关口没过先在同一会话里补）
const FOLLOW_UPS = 2;
const NET_RESUMES = Number(process.env.AGY_NET_RESUMES || 10);  // 一个会话里 ACP 报网络错误最多续几次
const MSG_NET_RESUMES = Number(process.env.AGY_MSG_NET_RESUMES || 3);  // v2.9.22：一轮“正常结束”但最后一句是网络报错、也没交出结果的，最多续几次（超了照旧报错交回）
// agy 一个会话直接给模型的工具定义有总量上限（实测约 1.8 万估算 token），超了会整个丢掉一部分工具；开工前按这个数卡，留余量
const TOOL_BUDGET = Number(process.env.AGY_TOOL_BUDGET || 16000);

// v2.9.25：完整定义合计不超过上限的这个比例就不瘦身——模型直接看到每个工具的完整用法，不用再调 tool_help 来回问；留一成半到两成五给模型自己的上下文和图
const FULL_SHARE = Number(process.env.AGY_FULL_SHARE || 0.75);
// v3.0.2：整套完整给时，agy 还会按会话总量把最大的工具整个丢掉、模型看不见（实测导演 19 个工具：合计约 11.9k 丢最大的 3 个，约 8.3k 还丢 1 个，约 6.6k 全在；
// 丢的门槛随工具里中英文比例浮动，按这批实测约 7.9k–8.3k）。合计超过 FULL_SAFE 就从最大的开始瘦身（一句话说明 + 完整参数结构，用法由 tool_help 交回），直到不超过；
// 子 Agent 的工具表都在线内，不受影响。改工具后用 scripts/agy-tool-check.mjs 真起 agy 核一遍。
// v3.2：安全线从 7000 提到 7200（门槛实测 7900–8300，余量约 700），导演的 workspace.read 不用再瘦身。
const FULL_SAFE = Number(process.env.AGY_FULL_SAFE || 7200);
/** 这次开放给模型的工具清单（和代理交给 agy 的一样：大工具瘦身、加 wait_job），算定义总量。
 *  preferFull（v2.9.25）：完整定义合计不超过 TOOL_BUDGET × FULL_SHARE 就整套不瘦身（返回 compact:false，代理也照此不瘦身）；不给照旧总是瘦身。 */
export function toolInventory(servers, {preferFull = false, noWait = false} = {}) {
  const names = [], problems = [], lists = [];
  let total = 0;
  for (const s of servers) {
    const env = {...process.env, ...Object.fromEntries(Object.entries(s.env || {}).filter(([, v]) => v != null))};
    const r = spawnSync(s.command, s.args, {input:`${JSON.stringify({jsonrpc:'2.0', id:1, method:'tools/list', params:{}})}\n`, env, encoding:'utf8', timeout:30_000});
    let tools = null;
    try { tools = JSON.parse(String(r.stdout).split('\n').find(l => l.includes('"id":1'))).result.tools; } catch {}
    if (!tools) { problems.push(`工具服务 ${s.name} 列不出工具：${String(r.stderr || r.error?.message || '').slice(0, 200)}`); continue; }
    lists.push({server:s.name, tools});
  }
  const waitTool = hasUnifiedWait(servers) || noWait ? [] : [WAIT_TOOL];
  const fullTotal = lists.reduce((a, l) => a + [...l.tools, ...waitTool].reduce((b, t) => b + estTokens(JSON.stringify(t)), 0), 0);
  // 整套给但超过安全线：从最大的工具开始瘦身，直到合计不超过 FULL_SAFE（每个服务第一次瘦身多一个 tool_help）。
  // v3.0.5：完整定义超过 TOOL_BUDGET × FULL_SHARE 也先这样瘦身最大的几个；只瘦身大的降不到安全线、完整定义又超过那条线，才全部瘦身（老做法）
  let compact = !preferFull, compactOnly = null;
  if (!compact && fullTotal > FULL_SAFE) {
    const est = t => estTokens(JSON.stringify(t)), help = est(HELP_TOOL);
    const cands = lists.flatMap(l => l.tools.map(t => ({server:l.server, name:t.name, size:est(t), save:est(t) - est(compactTools([t], {}, {only:new Set([t.name])})[0])}))).sort((a, b) => b.size - a.size);
    let sum = fullTotal; compactOnly = {};
    for (const c of cands) {
      if (sum <= FULL_SAFE) break;
      if (c.save <= help) continue;
      sum -= c.save; if (!compactOnly[c.server]) sum += help;
      (compactOnly[c.server] ||= []).push(c.name);
    }
    if (sum > FULL_SAFE && fullTotal > TOOL_BUDGET * FULL_SHARE) { compact = true; compactOnly = null; }
  }
  for (const l of lists) {
    const only = compactOnly?.[l.server] ? new Set(compactOnly[l.server]) : null;
    for (const t of [...(compact ? compactTools(l.tools, {}) : only ? compactTools(l.tools, {}, {only}) : l.tools), ...waitTool]) { names.push(`mcp_${l.server}_${t.name}`); total += estTokens(JSON.stringify(t)); }
  }
  return {names, total, problems, compact, fullTotal, compactOnly};
}
/** schema 顶层必填字段缺哪些。 */
export const missingRequired = (value, schema) => (schema?.required || []).filter(k => !(value && typeof value === 'object' && k in value));

const LIVE = new Set();
export function stopAll(signal = 'SIGTERM') { for (const pid of LIVE) { try { process.kill(-pid, signal); } catch {} } }

/** 工作目录：git init 截住向上找规则；插件里只放工具关口（MCP 服务由 session/new 带上）。 */
// v3.0：步骤 skill 用 agy 自带的 skill 机制（工作区 .agents/skills/<名>/SKILL.md，开工只注入名字和说明，用到哪步读哪份）。
// 单份正文超过 SKILL_MAX 字节就按“## ”小节拆，后面几节放 references/，SKILL.md 末尾写明去哪读。
export const SKILL_MAX = 24_000;
export function installSkills(workspace, skills = []) {
  const root = path.join(workspace, '.agents', 'skills');
  fs.rmSync(root, {recursive:true, force:true});
  for (const sk of skills) {
    const dir = path.join(root, sk.name), head = `---\nname: ${sk.name}\ndescription: ${String(`${sk.title || sk.name}。${sk.when || ''}`).replace(/\n/gu, ' ')}\n---\n\n`;
    fs.mkdirSync(dir, {recursive:true});
    const parts = [];
    let cur = '';
    for (const sec of String(sk.body).split(/(?=^## )/mu)) {
      if (cur && Buffer.byteLength(head + cur + sec) > SKILL_MAX - 600) { parts.push(cur); cur = ''; }
      cur += sec;
    }
    parts.push(cur);
    const refs = parts.slice(1).map((t, i) => { const f = path.join('references', `part-${i + 2}.md`); fs.mkdirSync(path.join(dir, 'references'), {recursive:true}); fs.writeFileSync(path.join(dir, f), t); return f; });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `${head}${parts[0]}${refs.length ? `\n\n（这份 skill 后面几节在同一文件夹：${refs.map(f => `\`${f}\``).join('、')}，用到时读。）\n` : ''}`);
  }
  return root;
}
/** v3.2：这个会话开不开 agy 自带的网页搜索——装配表里这个子 Agent 登记了 webSearch:true 才开（现在只有写手 script-writer，查公开知识用）。
 *  角色名取 agentName，没给就取工具服务的 AGENT_NAME（子 Agent 是“名字#序号”）；装配表取 AGENT_ENV_FILE。导演、审片和别的子 Agent 都不开。 */
export function webSearchOn(servers = [], agentName = null) {
  const who = String(agentName || servers.find(sv => sv.env?.AGENT_NAME)?.env?.AGENT_NAME || ''), role = who.split('#')[0];
  const envFile = servers.find(sv => sv.env?.AGENT_ENV_FILE)?.env?.AGENT_ENV_FILE;
  if (!role || !envFile) return false;
  try { return JSON.parse(fs.readFileSync(envFile, 'utf8')).subagents?.[role]?.webSearch === true; } catch { return false; }
}
export function prepareWorkspace({workspace, runDir, servers, skills = [], agentName = null}) {
  fs.mkdirSync(workspace, {recursive:true});
  if (!fs.existsSync(path.join(workspace, '.git'))) {
    const r = spawnSync('git', ['init', '-q'], {cwd:workspace, encoding:'utf8'});
    if (r.status !== 0) throw new Error(`工作目录 git init 失败：${r.stderr || r.error?.message}`);
  }
  const plugin = path.join(workspace, '.agents', 'plugins', 'film-agent');
  fs.mkdirSync(plugin, {recursive:true});
  fs.writeFileSync(path.join(plugin, 'plugin.json'), JSON.stringify({name:'film-agent'}, null, 1));
  const gateConfig = path.join(workspace, '.agents', 'agy-gate.json');
  // v3.0：能直接读的地方（只读）：这份会话的步骤 skill、本片资料地图、本片存的文档。读 skill 的记进本片 skill-reads.jsonl
  const filmDir = servers.find(sv => sv.env?.AGENT_FILM_DIR)?.env?.AGENT_FILM_DIR || runDir;
  const skillsDir = installSkills(workspace, skills);
  fs.writeFileSync(gateConfig, JSON.stringify({log:path.join(runDir, 'agy-gate.jsonl'), servers:servers.map(s => s.name), images:[], agyHome:AGY_HOME,
    readable:[skillsDir, path.join(filmDir, '资料'), path.join(filmDir, 'state', 'docs')], skills:skillsDir, skillReads:path.join(filmDir, 'state', 'skill-reads.jsonl'), agent:agentName || '导演',
    ...(webSearchOn(servers, agentName) ? {webSearch:true, searchLog:path.join(filmDir, 'state', 'web-searches.jsonl')} : {})}, null, 1));
  fs.writeFileSync(path.join(plugin, 'hooks.json'), JSON.stringify({'film-agent-gate':{PreToolUse:[{matcher:'*', hooks:[{type:'command', command:`${q(process.execPath)} ${q(GATE)} ${q(gateConfig)}`, timeout:20}]}]}}, null, 1));
  return gateConfig;
}

/** session/new 的 mcpServers：每个服务套一层代理，环境变量写成 ACP 的 [{name, value}]。 */
/** v3.0：会话里挂了统一等待（subagents 服务开放 wait）就不再给每个服务加 wait_job，长调用结果进信箱由 wait 收。 */
export const hasUnifiedWait = servers => servers.some(s => s.name === 'subagents' && (s.expose || []).includes('wait'));
export function acpServers(servers, runDir, {compact = true, compactOnly = null, noWait = false} = {}) {
  const unified = hasUnifiedWait(servers);
  return servers.map(s => ({name:s.name, command:process.execPath, args:[PROXY, s.command, ...s.args],
    env:Object.entries({...(s.env || {}), ...(compact ? {} : {AGY_COMPACT_ABOVE:'1000000000'}), ...(!compact && compactOnly?.[s.name]?.length ? {AGY_COMPACT_TOOLS:compactOnly[s.name].join(',')} : {}), AGY_PROXY_WAIT:unified ? '0' : noWait ? 'off' : '1', AGY_PROXY_SERVER:s.name, AGY_PROXY_LOG:path.join(runDir, 'mcp-results.jsonl'), AGY_PROXY_DIR:runDir}).filter(([, v]) => v != null).map(([name, value]) => ({name, value:String(value)}))}));
}

/** ACP 用量 → Codex 口径。 */
export const codexUsage = u => (u ? {input_tokens:(u.inputTokens || 0) + (u.cachedReadTokens || 0), cached_input_tokens:u.cachedReadTokens || 0, output_tokens:u.outputTokens || 0, reasoning_output_tokens:u.thoughtTokens || 0} : null);

/** mcp_<服务名>_<工具名> → {server, tool}；服务名取登记过的里面最长能对上的。 */
export function splitTool(name, serverNames) {
  const hit = serverNames.filter(s => String(name).startsWith(`mcp_${s}_`)).sort((a, b) => b.length - a.length)[0];
  return hit ? {server:hit, tool:String(name).slice(`mcp_${hit}_`.length)} : null;
}

/** 代理记下的结果：按服务和工具名取最早一条还没用过的。 */
function takeResult(state) {
  return (server, tool) => {
    if (!state.resultsFile || !fs.existsSync(state.resultsFile)) return null;
    const rows = fs.readFileSync(state.resultsFile, 'utf8').split('\n').filter(Boolean);
    for (let i = 0; i < rows.length; i += 1) {
      if (state.usedResults.has(i)) continue;
      let r; try { r = JSON.parse(rows[i]); } catch { continue; }
      if (r.server === server && r.tool === tool) { state.usedResults.add(i); return r; }
    }
    return null;
  };
}

/** 收尾时把攒着的思考、回复各落成一条。 */
export function flush(state, which = ['thought', 'message']) {
  const out = [];
  if (which.includes('thought') && state.thought.trim()) { out.push({type:'item.completed', item:{id:`thought_${++state.seq}`, type:'reasoning', text:state.thought.trim()}}); state.thought = ''; }
  if (which.includes('message') && state.message.trim()) {
    (state.turnMsgs = state.turnMsgs || []).push({text:state.message, tools:state.turnTools || 0});
    // v2.9.51：agy 丢掉的格式不对的工具调用，按先后记进这一轮的日志（之后这个工具调成功了就算改好了）
    for (const name of malformedNames(state.message)) (state.turnLog = state.turnLog || []).push({kind:'malformed', name});
    // agy 插进回复的网络报错行（⚠ API error … EOF 之类）单独记成错误条目，不混进正文，也不当成交付的话
    const {body, warnings} = splitNetworkWarnings(state.message);
    for (const w of warnings) out.push({type:'item.completed', item:{id:`net_${++state.seq}`, type:'error', message:`网络断了（agy 自己在重试）：${w.replace(/^⚠\s*/u, '')}`}});
    if (body) { out.push({type:'item.completed', item:{id:`msg_${++state.seq}`, type:'agent_message', text:body}}); state.lastMessage = body; }
    state.message = '';
  }
  return out;
}

/** 调用失败、代理那边又没记下工具的结果时，交回给模型的话（原因在 tool_call_update 的 content 里）。
 *  11/26 以前只写“agy 没给原因”，模型要自己猜（五条测试片 22 次，18 次是漏 toolSummary）。
 *  2026-11-30 复核：只有原因明确是参数校验没过，才说“没送到工具、没花钱、补上重调”；MCP 服务中途崩了、连接断了也会走到这里，
 *  那时生成可能已经交出去了，模型直接重调会重复花钱，所以只转述原因、先查再决定。 */
const PARAM_CHECK = /invalid arguments|missing property|toolSummary|\brequired\b|schema|must (?:be|have|match)|is not (?:valid|allowed|of type)|additional propert|expected .{0,40}(?:type|string|number|array|object)/iu;
export function agyRefusalText(update) {
  const why = (Array.isArray(update?.content) ? update.content : []).map(c => c?.content?.text || c?.text || '').filter(Boolean).join('\n').trim();
  if (why && PARAM_CHECK.test(why)) {
    const fix = /toolSummary/u.test(why) ? 'toolSummary 是 agy 要求每次调工具都带的一句话说明（写这次调用做什么），补上它，其余参数原样重调。' : '按上面说的补齐或改对参数，重调一次。';
    return `这次调用被 agy 在参数校验时退回了，没有送到工具，什么都没存、没花钱：${why.slice(0, 600)}\n${fix}`;
  }
  return `工具调用没成功，${why ? `agy 的原话：${why.slice(0, 600)}` : 'agy 没给原因'}\n`
    + '不确定这次是不是已经到了工具那边（服务中途断了也会这样）：先查一下要存的存上没有、要交的交出去没有（生成类用 subagents.wait 收结果、看这一镜的画面变了没有），确认没成再重调，别直接重调重复花钱。';
}

/** 一条 session/update → 0 到几条 Codex 格式的事件。 */
export function translate(update, state) {
  const kind = update?.sessionUpdate, out = [];
  if (kind === 'agent_thought_chunk') { out.push(...flush(state, ['message'])); state.thought += update.content?.text || ''; return out; }
  if (kind === 'agent_message_chunk') { out.push(...flush(state, ['thought'])); state.message += update.content?.text || ''; state.turnText = (state.turnText || '') + (update.content?.text || ''); return out; }
  if (kind !== 'tool_call' && kind !== 'tool_call_update') return out;
  out.push(...flush(state));
  const id = update.toolCallId, name = update.name || state.calls[id]?.name, mcp = splitTool(name, state.servers);
  const args = Object.fromEntries(Object.entries(update.args || update.rawInput || state.calls[id]?.args || {}).filter(([k]) => k !== 'toolSummary'));
  if (kind === 'tool_call') { if (!state.calls[id]) state.turnTools = (state.turnTools || 0) + 1; state.calls[id] = {name, args}; }
  const done = ['completed', 'failed'].includes(update.status);
  if (mcp) {
    const base = {id, type:'mcp_tool_call', server:mcp.server, tool:mcp.tool, arguments:args};
    if (!state.started.has(id)) { state.started.add(id); out.push({type:'item.started', item:{...base, status:'in_progress'}}); }
    if (done && !state.finished.has(id)) {
      state.finished.add(id);
      const r = state.take(mcp.server, mcp.tool), failed = update.status === 'failed' || Boolean(r?.isError);
      (state.turnLog = state.turnLog || []).push({kind:'tool', name, ok:!failed});
      if (!failed && state.malStreak?.[name]) state.malStreak[name] = 0;
      const content = r?.content || [{type:'text', text:failed ? agyRefusalText(update) : ''}];
      out.push({type:'item.completed', item:{...base, status:failed ? 'failed' : 'completed', result:{content}, error:failed ? {message:String(content.find(c => c.type === 'text')?.text || 'MCP 工具调用失败')} : null}});
    }
    return out;
  }
  if (done && update.status === 'failed' && !state.finished.has(id)) {
    state.finished.add(id);
    out.push({type:'item.completed', item:{id, type:'error', message:`拦下了自带工具 ${name}（这次只开放 film-agent 的 MCP 工具）`}});
  }
  return out;
}

/** 最后一段回复里的 JSON（交结构化结果时用；ACP 没有 json-schema 约束，靠说明 + 解析）。 */
export function parseJson(text) {
  const s = String(text || '').trim(), fenced = /```(?:json)?\s*([\s\S]*?)```/u.exec(s);
  for (const c of [fenced?.[1], s, s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)]) { if (!c) continue; try { return JSON.parse(c); } catch {} }
  return null;
}

const mimeOf = f => (/\.png$/iu.test(f) ? 'image/png' : /\.webp$/iu.test(f) ? 'image/webp' : 'image/jpeg');

/** agy 来要权限时批不批（v3.0.5）：这次登记的 MCP 工具批；agy 自带的只读（read_file、view_file、list_dir）照关口同一个判断批——
 *  资料地图、本片文档不在会话工作目录里，agy 读之前会来要权限，原来一律拒，读不到还把同一批调用一起取消（20261125-1201 导演开工 40 秒就交了“环境权限限制”）。 */
export function permissionOk(toolCall, serverNames, gateCfg) {
  if (splitTool(toolCall?.name, serverNames)) return true;
  // v3.2：网页搜索（search_web）也照关口同一个判断：开了的角色批，别的拒
  if (!['read_file', 'view_file', 'list_dir', 'search_web'].includes(toolCall?.name)) return false;
  return Boolean(gateCfg) && decide({toolCall:{name:toolCall.name, args:toolCall.args || toolCall.rawInput || {}}}, gateCfg).ok;
}

export function run({brain, effort, instructions, prompt, servers, schema = null, runDir, timeoutMs, images = [], followUp = null, skills = [], agentName = null, selfCheckOnly = process.env.FILM_AGENT_SELFCHECK_ONLY === '1', noWait = false}) {
  const workspace = path.join(runDir, 'workspace');
  fs.mkdirSync(runDir, {recursive:true});
  const gateFile = prepareWorkspace({workspace, runDir, servers, skills, agentName});
  const gateCfg = () => { try { return JSON.parse(fs.readFileSync(gateFile, 'utf8')); } catch { return null; } };
  const files = images.map(f => path.resolve(f)).filter(f => fs.existsSync(f));
  // 开工自检（代码）：工具都列得出来、定义总量在 agy 的上限以内，否则直接当环境错误交回，不起会话
  const inventory = toolInventory(servers, {preferFull:true, noWait});
  fs.writeFileSync(path.join(runDir, 'tool-inventory.json'), JSON.stringify({total:inventory.total, fullTotal:inventory.fullTotal, compact:inventory.compact, compactOnly:inventory.compactOnly, budget:TOOL_BUDGET, names:inventory.names, problems:inventory.problems}, null, 1));
  if (inventory.problems.length || inventory.total > TOOL_BUDGET) {
    const why = inventory.problems.length ? inventory.problems.join('；')
      : `这次挂的工具定义合计约 ${inventory.total}（估算 token），超过 agy 单会话能直接给模型的量（留余量按 ${TOOL_BUDGET} 算），会有工具被丢掉、模型看不见`;
    return Promise.resolve({text:'', result:null, usage:null, failed:`环境错误：${why}`, session:null, seconds:0});
  }
  const names = servers.map(s => s.name);
  const unified = hasUnifiedWait(servers), film = servers.find(sv => sv.env?.AGENT_FILM_DIR)?.env?.AGENT_FILM_DIR || runDir, readable = [path.join(film, '资料'), path.join(film, 'state', 'docs')];
  const tools = `\n\n# 工具怎么调\n\n这次只能用我们的 MCP 工具干活，工具名是 mcp_<服务名>_<工具名>（文中说的“workspace.save_outline”就是 mcp_workspace_save_outline），服务有：${names.join('、')}。每次调工具都要带 toolSummary（一句话写这次调用做什么）：参数很长的时候（比如存分镜）也别漏，漏了整次调用会被退回、什么都没存。${gateCfg()?.webSearch ? '终端、写文件、浏览器、打开网页这些自带工具都关了，调了会被拦下；自带的网页搜索（search_web）这次开着，只照你的角色说明查。' : '终端、写文件、浏览器、网页这些自带工具都关了，调了会被拦下。'}${unified ? '工具调用超过两分半会先交回“还在跑”和任务号，做完后用 subagents.wait 收结果，拿到前不要重复调原工具。' : noWait ? '工具都会等做完再交回。' : '工具调用超过两分半会先交回“还在跑”和任务号，用同一个服务的 wait_job 取结果，拿到前不要重复调原工具。'}\n\n能直接读（只读，用 read_file，目录用 list_dir）的只有：步骤 skill${readable.length ? `、资料地图和本片文档（${readable.join('、')}）` : ''}；工具返回的截图和大段文字被系统转存成文件时（返回里写着“Resource offloaded to file …”），也用 read_file 读那个文件，图就能看到——截图是你判断的依据，必须读，不要为了不转存去改工具参数。\n`;
  const deliver = schema ? `\n\n# 交结果\n\n做完最后只回一段 JSON（可以放在 \`\`\`json 代码块里），符合下面的 JSON Schema：\n\`\`\`json\n${JSON.stringify(schema)}\n\`\`\`\n` : '';
  const full = `${instructions.trim()}${tools}\n---\n\n${prompt.trim()}\n${files.length ? `\n（附了 ${files.length} 张图，就在这条消息里。）\n` : ''}${deliver}`;
  fs.writeFileSync(path.join(runDir, 'prompt.md'), full);
  if (schema) fs.writeFileSync(path.join(runDir, 'output-schema.json'), JSON.stringify(schema, null, 1));
  const args = ['acp', '--sandbox', '--include-default-customizations=false'];
  fs.writeFileSync(path.join(runDir, 'brain-command.json'), JSON.stringify({binary:brain.binary, args, cwd:workspace, model:brain.model, servers:names, images:files}, null, 1));
  const started = Date.now();
  return new Promise(resolve => {
    const child = spawn(brain.binary, args, {cwd:workspace, stdio:['pipe', 'pipe', 'pipe'], detached:true});
    LIVE.add(child.pid);
    const raw = fs.createWriteStream(path.join(runDir, 'acp-events.jsonl')), events = fs.createWriteStream(path.join(runDir, 'events.jsonl'));
    const errors = fs.createWriteStream(path.join(runDir, 'stderr.txt')), timeline = fs.createWriteStream(path.join(runDir, 'timeline.jsonl'));
    const emit = list => { for (const e of list) { events.write(`${JSON.stringify(e)}\n`); timeline.write(`${JSON.stringify({at:Date.now(), ...e})}\n`); } };
    timeline.write(`${JSON.stringify({at:started, type:'run.started'})}\n`);
    const state = {thought:'', message:'', lastMessage:'', turnText:'', waitingNet:false, seq:0, calls:{}, started:new Set(), finished:new Set(), servers:names, resultsFile:path.join(runDir, 'mcp-results.jsonl'), usedResults:new Set()};
    const net = {resumes:0, waitedSeconds:0};
    state.take = takeResult(state);
    let id = 0, pending = '', failed = null, usage = null, session = null, finished = false, lastActivity = Date.now(), result = null;
    const addUsage = u => { if (!u) return; usage = usage ? Object.fromEntries(Object.keys(usage).map(k => [k, (usage[k] || 0) + (u[k] || 0)])) : u; };
    const waits = new Map();
    const send = msg => { try { child.stdin.write(`${JSON.stringify(msg)}\n`); } catch {} };
    const call = (method, params) => new Promise(res => { const i = ++id; waits.set(i, res); send({jsonrpc:'2.0', id:i, method, params}); });
    const finish = reason => {
      if (finished) return; finished = true;
      if (reason && !failed) failed = reason;
      clearTimeout(timer); clearInterval(watchdog); emit(flush(state));
      if (!usage) emit([{type:'turn.completed', usage:null, partial:true}]);
      try { process.kill(-child.pid, 'SIGTERM'); } catch {}
    };
    child.stdout.on('data', chunk => {
      pending += chunk;
      const lines = pending.split('\n'); pending = lines.pop();
      lastActivity = Date.now();
      for (const line of lines) {
        if (!line.trim()) continue;
        raw.write(`${line}\n`);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.id != null && !m.method && waits.has(m.id)) { const w = waits.get(m.id); waits.delete(m.id); w(m); continue; }
        if (m.method === 'session/update') {
          const u = m.params?.update || {};
          emit(translate(u, state));
          // v2.9.52：一看到 agy 丢掉格式坏的调用，马上打断这一轮（同一会话里补一句改法，见下面主循环），不等它照原样再错几次
          if (u.sessionUpdate === 'agent_message_chunk') {
            state.malBuf = (state.malBuf || '') + (u.content?.text || '');
            const names = malformedNames(state.malBuf);
            if (names.length > (state.malSeen || 0)) {
              const fresh = names.slice(state.malSeen || 0); state.malSeen = names.length;
              if (state.inMainTurn && session && (state.malAsks || 0) < MALFORMED_ASKS) {
                state.malCancel = [...new Set([...(state.malCancel || []), ...fresh])];
                if (!state.malCancelSent) { state.malCancelSent = true; send({jsonrpc:'2.0', method:'session/cancel', params:{sessionId:session}}); emit([{type:'item.completed', item:{id:`malformed_${++state.seq}`, type:'error', message:`工具调用格式坏了、被 agy 丢掉（${fresh.join('、')}），马上打断这一轮补提示`}}]); }
              }
            }
          }
          continue;
        }
        if (m.method === 'session/request_permission') {  // 批这次登记的 MCP 工具和关口放行的只读；别的拒（关口一般已先拦下）
          const tc = m.params?.toolCall || {}, ok = permissionOk(tc, names, gateCfg()), opts = m.params?.options || [];
          const pick = opts.find(o => (ok ? o.kind === 'allow_once' : o.kind === 'reject_once')) || opts.find(o => (ok ? /allow/u : /reject/u).test(o.kind));
          fs.appendFileSync(path.join(runDir, 'agy-gate.jsonl'), `${JSON.stringify({at:new Date().toISOString(), permission:tc.name, ok})}\n`);
          send({jsonrpc:'2.0', id:m.id, result:{outcome:pick ? {outcome:'selected', optionId:pick.optionId} : {outcome:'cancelled'}}});
          continue;
        }
        if (m.method && m.id != null) send({jsonrpc:'2.0', id:m.id, error:{code:-32601, message:'这个客户端不提供读写文件和终端'}});
      }
    });
    child.stderr.pipe(errors);
    child.on('error', error => finish(`agy 没起来：${error.message}`));
    child.on('close', code => {
      LIVE.delete(child.pid);
      if (!finished) finish(`agy 提前退出（退出码 ${code}）`);
      const text = state.lastMessage;
      if (schema && !failed && !result) failed = '最后没有按要求的格式交结果';
      events.end(); raw.end(); errors.end(); timeline.end(`${JSON.stringify({at:Date.now(), type:'run.finished', failed})}\n`);
      resolve({text, result, usage, failed, session, seconds:Math.round((Date.now() - started) / 1000), network:{...net}});
    });
    const watchdog = setInterval(() => {
      if (finished || state.waitingNet || Date.now() - lastActivity <= STALL_MINUTES * 60_000) return;  // 等网络恢复的时候不算没动静
      if (session) send({jsonrpc:'2.0', method:'session/cancel', params:{sessionId:session}});
      finish(`agy 超过 ${STALL_MINUTES} 分钟没有任何动静，已停止`);
    }, 60_000);
    const timer = setTimeout(() => { if (session) send({jsonrpc:'2.0', method:'session/cancel', params:{sessionId:session}}); setTimeout(() => finish(`超过 ${Math.round(timeoutMs / 60000)} 分钟没做完，已停止`), 5000); }, timeoutMs);
    (async () => {
      const init = await call('initialize', {protocolVersion:1, clientCapabilities:{fs:{readTextFile:false, writeTextFile:false}, terminal:false}, clientInfo:{name:'film-agent', version:'1'}});
      if (init.error) return finish(`agy 初始化失败：${init.error.message}`);
      const s = await call('session/new', {cwd:workspace, mcpServers:acpServers(servers, runDir, {compact:inventory.compact, compactOnly:inventory.compactOnly, noWait})});
      if (s.error || !s.result?.sessionId) return finish(`agy 开会话失败：${s.error?.message || '没有会话号'}（没登录的话在终端跑 agy 登录一次）`);
      session = s.result.sessionId; emit([{type:'thread.started', thread_id:session, model:brain.model}]);
      if (brain.model) {
        const ids = (s.result.models?.availableModels || []).map(x => x.modelId);
        if (ids.length && !ids.includes(brain.model)) return finish(`agy 没有模型 ${brain.model}（能用：${ids.filter(x => /gemini-4/u.test(x)).join('、')}）`);
        const sm = await call('session/set_model', {sessionId:session, modelId:brain.model});
        if (sm.error) return finish(`agy 换模型 ${brain.model} 失败：${sm.error.message}`);
      }
      // 发一轮，网络断了就在同一个会话里续：这一轮以 agy 的网络报错结束（回复最后一行是 ⚠ API error / stream was interrupted 之类），
      // 或者 ACP 返回的错误是网络错误，都不算交付、不占 JSON 重试次数：先等网络恢复（探测，最多 15 分钟），再发 continueText 接着做；最多续 NET_RESUMES 次。
      const promptTurn = async (ask, {continueText, selfCheck = false, delivered = () => false} = {}) => {
        for (;;) {
          state.turnText = ''; state.turnMsgs = []; state.turnTools = 0; state.turnLog = []; state.malBuf = ''; state.malSeen = 0; state.malCancel = null; state.malCancelSent = false;
          const r = await call('session/prompt', {sessionId:session, prompt:ask});
          emit(flush(state));
          const errText = r.error ? `${r.error.message || ''} ${r.error.data ? JSON.stringify(r.error.data) : ''}` : '';
          const lastLine = String(state.turnText || '').trim().split('\n').filter(Boolean).at(-1) || '';
          // v2.9.22：ACP 报错按网络字眼认；正常结束的，最后一句是网络报错、这一轮又没交出结果，也当断网（不收工、不让导演重派）
          const soft = !r.error && turnBrokeByNetwork({messages:state.turnMsgs, tools:state.turnTools, delivered:delivered()});
          const broke = r.error ? NETWORK_ERROR.test(errText) : soft;
          if (!r.error) { const u = codexUsage(r.result?.usage); addUsage(u); emit([{type:'turn.completed', usage:u, stop_reason:r.result?.stopReason || null, ...(selfCheck ? {selfCheck:true} : {}), ...(broke ? {network:true} : {})}]); }
          if (!broke) return {r};
          const why = (r.error ? errText : (state.turnMsgs.at(-1)?.text || lastLine).trim().split('\n').at(-1)).replace(/^⚠\s*/u, '').slice(0, 200);
          if (net.resumes >= NET_RESUMES) return {fail:`网络问题：网络断了已经续了 ${NET_RESUMES} 次，还是断（最后一次：${why}）`};
          if (soft && (net.softResumes || 0) >= MSG_NET_RESUMES) return {fail:`网络问题：回复里报网络断了，已经在同一会话续了 ${MSG_NET_RESUMES} 次，还是断（最后一次：${why}）`};
          state.waitingNet = true;
          const w = await waitForNetwork();
          state.waitingNet = false; lastActivity = Date.now();
          net.waitedSeconds += w.waitedSeconds;
          if (!w.ok) return {fail:`网络问题：网络断了，等了 ${Math.round(w.waitedSeconds / 60)} 分钟还没恢复（${why}）`};
          // 服务端忙：网络通着，马上续多半又被拒，照拆解那边退避（30 秒起翻倍，最多 5 分钟）
          if (SERVICE_BUSY.test(why)) { const sec = busyBackoffSeconds(net.busy || 0); net.busy = (net.busy || 0) + 1; emit([{type:'network.busy', attempt:net.busy, waitSeconds:sec, why}]);
            state.waitingNet = true; await new Promise(res => setTimeout(res, sec * 1000)); state.waitingNet = false; lastActivity = Date.now(); net.waitedSeconds += sec; }
          if (soft) net.softResumes = (net.softResumes || 0) + 1;
          net.resumes += 1;
          emit([{type:'network.resumed', attempt:net.resumes, waitedSeconds:w.waitedSeconds, why, ...(soft ? {from:'回复里的网络报错'} : {})}]);
          state.lastMessage = '';  // 断掉那一轮的半截话不能当成交付
          ask = [{type:'text', text:continueText}];
        }
      };
      // 开工自检（模型）：让模型列出它能直接调的工具，和开放清单对；缺的再追问一次确认，确认看不见就当环境错误停下
      const turn = async text => {
        const t = await promptTurn([{type:'text', text}], {continueText:text, selfCheck:true, delivered:() => parseJson(state.lastMessage) != null});
        if (t.fail) return {fail:t.fail};
        if (t.r.error) return {error:t.r.error};
        return {value:parseJson(state.lastMessage)};
      };
      const listed = await turn('开工前先核对工具（这一轮不干活）：不要调用任何工具，只回一个 JSON 数组，列出你现在能直接调用的、名字以 mcp_ 开头的全部工具名，一个不落。');
      if (listed.fail) return finish(listed.fail);
      if (listed.error) return finish(`agy：${listed.error.message}`);
      const seen = new Set(Array.isArray(listed.value) ? listed.value.map(String) : Object.keys(listed.value || {}));
      let missing = inventory.names.filter(n => !seen.has(n));
      if (missing.length) {
        const again = await turn(`下面这些工具你能直接调用吗？不要调用，只回一个 JSON 对象，键是工具名、值是 true 或 false：${JSON.stringify(missing)}`);
        if (again.fail) return finish(again.fail);
        if (again.error) return finish(`agy：${again.error.message}`);
        missing = missing.filter(n => !(again.value && again.value[n] === true));
      }
      fs.writeFileSync(path.join(runDir, 'tool-selfcheck.json'), JSON.stringify({expected:inventory.names.length, listed:seen.size, missing}, null, 1));
      if (selfCheckOnly) result = {expected:inventory.names.length, listed:[...seen], missing};  // 只做开工自检（scripts/agy-tool-check.mjs）：列完工具就收，不发正式任务
      if (missing.length) return finish(`环境错误：模型看不到这些工具（${missing.length} 个）：${missing.slice(0, 12).join('、')}${missing.length > 12 ? ' 等' : ''}`);
      // 只做开工自检时再核一件：能不能用 read_file 读资料文件（FILM_AGENT_SELFCHECK_READ，scripts/agy-tool-check.mjs 设；读第一行原样交回，代码对）
      const readFile = selfCheckOnly ? process.env.FILM_AGENT_SELFCHECK_READ : null;
      if (readFile) {
        const want = fs.readFileSync(readFile, 'utf8').split('\n')[0].trim();
        const got = await turn(`再核一件事（这一轮也不干活）：用 read_file 读这个文件 ${readFile}，只回一个 JSON 对象：{"firstLine": "文件第一行原文"}`);
        if (got.fail) return finish(got.fail);
        if (got.error) return finish(`agy：${got.error.message}`);
        const line = String(got.value?.firstLine || '').trim();
        result.read = {file:readFile, ok:line === want, got:line.slice(0, 120)};
        fs.writeFileSync(path.join(runDir, 'tool-selfcheck.json'), JSON.stringify({expected:inventory.names.length, listed:seen.size, missing, read:result.read}, null, 1));
        if (line !== want) return finish(`环境错误：读不到资料文件（${readFile}）：交回的第一行是“${line.slice(0, 60)}”`);
      }
      if (selfCheckOnly) return finish(null);
      let ask = [{type:'text', text:full}, ...files.map(f => ({type:'image', mimeType:mimeOf(f), data:fs.readFileSync(f).toString('base64')}))], followUps = 0;
      state.malAsks = 0;
      for (let attempt = 0; ; attempt += 1) {
        state.inMainTurn = true;
        const t = await promptTurn(ask, {continueText:'刚才网络断了，接着刚才的活往下做，做完照原来要求交付。', delivered:() => { if (!schema) return false; const v = parseJson(state.lastMessage); return Boolean(v) && !missingRequired(v, schema).length; }});
        state.inMainTurn = false;
        if (t.fail) return finish(t.fail);
        const r = t.r;
        if (r.error) return finish(`agy：${r.error.message}${r.error.data ? `（${JSON.stringify(r.error.data).slice(0, 300)}）` : ''}`);
        // v2.9.51/52：有工具调用格式坏了被 agy 丢掉（一发现就打断了这一轮，或者这一轮结束时还没调成功），在同一会话里说清哪个工具没调上、怎么改，
        // 让它分成小块重新调，不收这次交付；同一个工具连错 MALFORMED_SMALLER_AFTER 次，改法再切小
        const bad = [...new Set([...(state.malCancel || []), ...unresolvedMalformed(state.turnLog)])];
        if (bad.length && state.malAsks < MALFORMED_ASKS) {
          state.malAsks += 1; state.malStreak = state.malStreak || {};
          for (const n of bad) state.malStreak[n] = (state.malStreak[n] || 0) + 1;
          const smaller = bad.filter(n => state.malStreak[n] >= MALFORMED_SMALLER_AFTER);
          emit([{type:'item.completed', item:{id:`malformed_${++state.seq}`, type:'error', message:`工具调用格式坏了、被 agy 丢掉：${bad.join('、')}（第 ${state.malAsks} 次补提示${smaller.length ? `，${smaller.join('、')} 连错 ${MALFORMED_SMALLER_AFTER} 次以上，改法再切小` : ''}）`}}]);
          ask = [{type:'text', text:malformedAdvice(bad, {smaller})}]; attempt -= 1; continue;
        }
        if (r.result?.stopReason && r.result.stopReason !== 'end_turn') return finish(`agy 停在 ${r.result.stopReason}（没正常做完）`);
        if (!schema) return finish(null);
        // 结构化交付：最后一段回复里要有 JSON，且 schema 顶层必填字段都在；不合格在同一会话里再要
        const value = parseJson(state.lastMessage), miss = value ? missingRequired(value, schema) : [];
        if (value && !miss.length) {
          // v2.9.52：交付以后编排器可以在同一会话里接着追问（交付关口没过的清单），已经看过的东西都还在上下文里
          if (followUp && followUps < FOLLOW_UPS) {
            let more = null; try { more = await followUp(value); } catch (error) { emit([{type:'item.completed', item:{id:`followup_${++state.seq}`, type:'error', message:`交付后追问出错：${error.message}`}}]); }
            if (more) { followUps += 1; emit([{type:'item.completed', item:{id:`followup_${++state.seq}`, type:'agent_message', text:`（编排器在同一会话里接着追问，第 ${followUps} 次）`}}]); ask = [{type:'text', text:more}]; attempt -= 1; continue; }
          }
          result = value; return finish(null);
        }
        const why = value ? `JSON 缺顶层字段 ${miss.join('、')}` : '里没有能解析的 JSON';
        if (attempt >= SCHEMA_RETRIES) return finish(`最后没有按要求的格式交结果（回复${why}）`);
        ask = [{type:'text', text:`你最后一段回复${why}。不要再调工具，只回一段符合前面 JSON Schema 的 JSON（可以放在 json 代码块里），不要别的字。`}];
      }
    })().catch(error => finish(`agy 通信出错：${error.message}`));
  });
}
