// Antigravity 大脑的 MCP 工具代理：agy 对单次 MCP 工具调用有 3 分钟硬上限，子 Agent、配音、渲染常常要十几分钟。
// 代理夹在 agy 和真正的工具服务之间，只有 Antigravity 大脑经过它（brains/antigravity.mjs 登记服务时套一层），Codex 不受影响，工具本身不改。
//   - 消息原样转发；工具调用在 LIMIT 秒内回来就原样交回；
//   - 超过 LIMIT 秒：先交回“还在跑”和任务号，真正的调用接着跑；大脑调同一个服务的 wait_job（任务号）取结果，
//     wait_job 每次最多等 LIMIT 秒，还没好就再回“还在跑”。工具清单里多一个 wait_job。
//   - 工具表瘦身（v2.9.1）：agy 一个会话直接给模型的工具定义有总量上限（约 1.8 万 token），超了会把一部分工具整个丢掉、模型看不见也调不到。
//     定义超过 COMPACT_ABOVE（估算 token）的工具，说明只留第一句、参数里的说明去掉（类型、枚举、必填照留），完整定义由同一服务新加的 tool_help 交回。
//   - 每次交回给 agy 的结果另记一行到 AGY_PROXY_LOG（ACP 的事件里没有工具结果，适配器靠这份把结果补进 events.jsonl；图存到 AGY_PROXY_DIR/event-images/）。
//   node brains/agy-mcp-proxy.mjs <真正的命令> [参数...]      环境变量 AGY_PROXY_LIMIT_SEC 改等待上限（默认 150）、AGY_PROXY_SERVER 服务名
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {spawn} from 'node:child_process';
import {WAIT_TOOL, HELP_TOOL, compactTools} from './agy-tools.mjs';
import {post as postInbox, markRunning, clearRunning} from '../tools/lib/inbox.mjs';
// v3.0：会话里有统一等待（subagents.wait）时 AGY_PROXY_WAIT=0：长调用不再交 wait_job，做完的结果投进本片 state/inbox/，由 wait 统一收
const UNIFIED = process.env.AGY_PROXY_WAIT === '0';
// v3.1：AGY_PROXY_WAIT=off：这个会话的调用都不会太长（比如写手），不转“还在跑”、不加 wait_job，等工具做完原样交回
const OFF = process.env.AGY_PROXY_WAIT === 'off';
// v3.0.2：完整定义整套给、但合计超过安全线时，适配器算好只瘦身哪几个（最大的几个），从 AGY_COMPACT_TOOLS 传进来
const ONLY = process.env.AGY_COMPACT_TOOLS ? new Set(process.env.AGY_COMPACT_TOOLS.split(',').filter(Boolean)) : null;

const LIMIT = Number(process.env.AGY_PROXY_LIMIT_SEC || 150) * 1000;
// v3.0.5：这几个是给代理自己的设置（这次会话统一等待、瘦身哪几个、日志放哪），不交给工具进程。否则导演会话的 subagents 服务派子 Agent 时，
// 子 Agent 的 agy 和代理会继承导演的设置（比如统一等待 AGY_PROXY_WAIT=0，子 Agent 的代理就不给 wait_job，开工自检报看不到 wait_job）
const PROXY_ONLY = new Set(['AGY_PROXY_WAIT', 'AGY_PROXY_SERVER', 'AGY_PROXY_LOG', 'AGY_PROXY_DIR', 'AGY_COMPACT_ABOVE', 'AGY_COMPACT_TOOLS']);
const child = spawn(process.argv[2], process.argv.slice(3), {stdio:['pipe', 'pipe', 'inherit'], env:Object.fromEntries(Object.entries(process.env).filter(([k]) => !PROXY_ONLY.has(k)))});
const SERVER = process.env.AGY_PROXY_SERVER || '', LOG = process.env.AGY_PROXY_LOG || '', DIR = process.env.AGY_PROXY_DIR || '';
const asked = new Map();   // agy 发来的工具调用 id → {tool, args}
let shot = 0;
/** 记下交回给 agy 的结果：图存成文件，日志里只留占位（和 Codex 适配器 event-images 同一个格式）。 */
function record(id, message) {
  const q = asked.get(id); if (!q || !LOG) return; asked.delete(id);
  const content = (message.result?.content || [{type:'text', text:`出错：${message.error?.message || ''}`}]).map((part, i) => {
    if (part?.type !== 'image') return part;
    const out = {type:'image', mimeType:part.mimeType, bytes:Math.round(String(part.data || '').length * 0.75)};
    if (DIR && part.data) { try { const ext = /png/u.test(part.mimeType || '') ? 'png' : /webp/u.test(part.mimeType || '') ? 'webp' : 'jpg', file = path.join('event-images', `${SERVER}-${process.pid}-${++shot}-${i}.${ext}`); fs.mkdirSync(path.join(DIR, 'event-images'), {recursive:true}); fs.writeFileSync(path.join(DIR, file), Buffer.from(part.data, 'base64')); out.file = file; } catch {} }
    return out;
  });
  try { fs.appendFileSync(LOG, `${JSON.stringify({at:new Date().toISOString(), server:SERVER, tool:q.tool, args:q.args, isError:Boolean(message.result?.isError || message.error), content})}\n`); } catch {}
}
const toAgy = message => { if (message.id !== undefined && asked.has(message.id) && !message.method) record(message.id, message); process.stdout.write(`${JSON.stringify(message)}\n`); };
const toTool = message => child.stdin.write(`${JSON.stringify(message)}\n`);
const calls = new Map();   // 转给工具、还没回来的调用：id → {name, started, job}
const lists = new Set();   // 转给工具的 tools/list 请求 id
const jobs = new Map();    // 任务号 → {name, started, done, response, waiters}
const fullDefs = {};       // 瘦身前的完整定义（tool_help 交回）
let seq = 0;
const text = (id, value, isError = false) => toAgy({jsonrpc:'2.0', id, result:{content:[{type:'text', text:JSON.stringify(value, null, 1)}], ...(isError ? {isError:true} : {})}});
const running = job => ({状态:'还在跑', job_id:job.id, 工具:job.name, 已跑秒:Math.round((Date.now() - job.started) / 1000), 下一步:UNIFIED ? `做完后用 subagents.wait 收结果（会写明 job_id="${job.id}"）；拿到结果前不要重复调 ${job.name}，可以先做别的` : `调这个服务的 wait_job（job_id="${job.id}"）取结果；拿到结果前不要重复调 ${job.name}`});

/** 统一等待时：长调用做完，结果（文字和图）投进信箱，图先存成文件。 */
function postJob(job, response) {
  const parts = response.error ? [{type:'text', text:`出错：${response.error.message || JSON.stringify(response.error)}`}] : (response.result?.content || []);
  const images = [];
  parts.forEach((part, i) => {
    if (part?.type !== 'image' || !part.data || !DIR) return;
    try { const ext = /png/u.test(part.mimeType || '') ? 'png' : /webp/u.test(part.mimeType || '') ? 'webp' : 'jpg', file = path.join(DIR, 'event-images', `${SERVER}-${job.id}-${i}.${ext}`); fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, Buffer.from(part.data, 'base64')); images.push({file}); } catch {}
  });
  try { postInbox({kind:'call', id:job.id, tool:`${SERVER}.${job.name}`, text:parts.filter(p => p?.type === 'text').map(p => p.text).join('\n') || '（没有文字结果）', images}); } catch {}
  try { clearRunning(job.id); } catch {}
}
function finishJob(job, response) {
  job.done = true; job.response = response;
  if (UNIFIED) { jobs.delete(job.id); return postJob(job, response); }
  for (const w of job.waiters.splice(0)) { clearTimeout(w.timer); deliver(job, w.id); }
}
function deliver(job, id) {
  jobs.delete(job.id);
  const r = job.response;
  if (r.error) toAgy({jsonrpc:'2.0', id, result:{content:[{type:'text', text:`出错：${r.error.message || JSON.stringify(r.error)}`}], isError:true}});
  else toAgy({jsonrpc:'2.0', id, result:r.result});
}

readline.createInterface({input:process.stdin}).on('line', line => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'tools/call' && m.id !== undefined) asked.set(m.id, {tool:m.params?.name, args:m.params?.arguments || {}});
  if (m.method === 'tools/list' && m.id !== undefined) { lists.add(m.id); return toTool(m); }
  if (m.method === 'tools/call' && m.params?.name === HELP_TOOL.name) {
    const name = String(m.params?.arguments?.name || ''), def = fullDefs[name];
    return def ? toAgy({jsonrpc:'2.0', id:m.id, result:{content:[{type:'text', text:JSON.stringify(def, null, 1)}]}}) : text(m.id, {出错:`${name} 没有缩短过，工具清单里就是完整说明`, 缩短过的:Object.keys(fullDefs)}, true);
  }
  if (m.method === 'tools/call' && m.params?.name === WAIT_TOOL.name) {
    const job = jobs.get(String(m.params?.arguments?.job_id || ''));
    if (!job) return text(m.id, {状态:'没有这个任务号', 说明:'任务号不对，或者结果已经取走了'}, true);
    if (job.done) return deliver(job, m.id);
    const waiter = {id:m.id, timer:setTimeout(() => { job.waiters.splice(job.waiters.indexOf(waiter), 1); text(m.id, running(job)); }, LIMIT)};
    job.waiters.push(waiter);
    return;
  }
  if (m.method === 'tools/call' && m.id !== undefined) {
    const call = {name:m.params?.name, started:Date.now(), job:null};
    if (OFF) { calls.set(m.id, call); return toTool(m); }
    call.timer = setTimeout(() => {
      const job = {id:`job-${SERVER}-${process.pid}-${++seq}`, name:call.name, started:call.started, done:false, response:null, waiters:[]};
      jobs.set(job.id, job); call.job = job;
      if (UNIFIED) { try { markRunning({id:job.id, tool:call.name, server:SERVER}); } catch {} }
      text(m.id, running(job));
    }, LIMIT);
    calls.set(m.id, call);
    return toTool(m);
  }
  toTool(m);
});

readline.createInterface({input:child.stdout}).on('line', line => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id !== undefined && lists.has(m.id) && m.result?.tools) { lists.delete(m.id); m.result.tools = [...compactTools(m.result.tools, fullDefs, {only:ONLY}), ...(UNIFIED || OFF ? [] : [WAIT_TOOL])]; return toAgy(m); }
  if (m.id !== undefined && calls.has(m.id)) {
    const call = calls.get(m.id); calls.delete(m.id); clearTimeout(call.timer);
    if (call.job) return finishJob(call.job, m);  // 已经交回“还在跑”了：结果留给 wait_job
    return toAgy(m);
  }
  toAgy(m);
});

child.on('exit', code => process.exit(code ?? 0));
process.stdin.on('end', () => { try { child.stdin.end(); } catch {} });
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { try { child.kill(sig); } catch {} process.exit(0); });
