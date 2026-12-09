// 大脑适配器：DeepSeek（OpenAI 兼容 /chat/completions + 本机 MCP 工具）。
// Windows 降级启动用：不依赖 Codex/agy，不需要 3050；只给导演挂当前 playbook 允许的工具。
// 接口和 codex.mjs 一样：run() 跑一次，返回 {text,result,usage,failed,session,seconds}；stopAll() 停掉在跑的工具进程。
// 说明：默认 deepseek-flash 是文本模型，不读图；工具返回的图片会落盘并在文本里给路径，但不作为图片内容发给模型。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import readline from 'node:readline';
import {spawn} from 'node:child_process';

const LIVE = new Set();
const ACTIVE = new Set();
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function stopAll() {
  for (const controller of ACTIVE) { try { controller.abort(); } catch {} }
  for (const pid of LIVE) { try { process.kill(pid); } catch {} }
}

export function stripImages(event) { return event; }

function logLine(file, value) {
  try { fs.appendFileSync(file, (typeof value === 'string' ? value : JSON.stringify(value)) + '\n'); } catch {}
}

function sanitize(name) {
  return String(name || 'tool').replace(/[^A-Za-z0-9_-]/gu, '_').slice(0, 64);
}

class McpClient {
  constructor(server, runDir) {
    this.server = server;
    this.runDir = runDir;
    this.pending = new Map();
    this.nextId = 1;
    this.closed = false;
    this.child = null;
    this.tools = [];
  }

  async start() {
    const env = {...process.env, ...Object.fromEntries(Object.entries(this.server.env || {}).filter(([, v]) => v != null))};
    const child = spawn(this.server.command, this.server.args, {env, stdio:['pipe', 'pipe', 'pipe'], cwd:process.cwd()});
    this.child = child;
    if (child.pid) LIVE.add(child.pid);
    child.on('exit', () => {
      if (child.pid) LIVE.delete(child.pid);
      this.closed = true;
      for (const {reject} of this.pending.values()) reject(new Error(`工具服务 ${this.server.name} 退出`));
      this.pending.clear();
    });
    child.on('error', error => {
      this.closed = true;
      for (const {reject} of this.pending.values()) reject(error);
      this.pending.clear();
    });
    child.stderr.on('data', chunk => logLine(path.join(this.runDir, 'mcp-stderr.log'), `[${this.server.name}] ${String(chunk).trimEnd()}`));
    const lines = readline.createInterface({input:child.stdout});
    lines.on('line', line => {
      let message; try { message = JSON.parse(line); } catch { return; }
      if (message.id == null || !this.pending.has(message.id)) return;
      const pending = this.pending.get(message.id); this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(message.error.message || JSON.stringify(message.error)));
      else pending.resolve(message.result);
    });
    await this.request('initialize', {protocolVersion:'2025-06-18'}, 30_000);
    const listed = await this.request('tools/list', {}, 30_000);
    const allowed = new Set(this.server.expose || []);
    this.tools = (listed?.tools || []).filter(tool => !allowed.size || allowed.has(tool.name));
    return this;
  }

  request(method, params = {}, timeout = 60_000) {
    if (this.closed) return Promise.reject(new Error(`工具服务 ${this.server.name} 已退出`));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`工具服务 ${this.server.name} 的 ${method} 超时（${Math.round(timeout / 1000)}s）`));
      }, timeout);
      this.pending.set(id, {
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); },
      });
      try { this.child.stdin.write(JSON.stringify({jsonrpc:'2.0', id, method, params}) + '\n'); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }

  call(name, args, timeout) {
    return this.request('tools/call', {name, arguments:args || {}}, timeout);
  }

  close() {
    try { this.child?.kill(); } catch {}
    if (this.child?.pid) LIVE.delete(this.child.pid);
  }
}

function expand(file) {
  return String(file || '').replace(/^~(?=$|[\\/])/u, os.homedir());
}

function resolveKey(brain) {
  const envName = brain.apiKeyEnv || 'DEEPSEEK_API_KEY';
  if (process.env[envName]) return String(process.env[envName]).trim();
  const file = expand(brain.apiKeyFile || '~/.deepseek_key');
  try {
    const text = fs.readFileSync(file, 'utf8').trim();
    if (text) return text.split(/\s+/u)[0];
  } catch {}
  return '';
}

function apiUrl(brain) {
  const base = String(brain.baseUrl || process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/+$/u, '');
  const apiPath = String(brain.apiPath || '/chat/completions');
  if (base.endsWith('/chat/completions')) return base;
  return `${base}${apiPath.startsWith('/') ? '' : '/'}${apiPath}`;
}

function extractJson(text) {
  const value = String(text || '');
  const fenced = value.match(/```(?:json)?\s*([\s\S]*?)```/u);
  const candidate = fenced ? fenced[1] : value;
  const start = candidate.indexOf('{'), end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(candidate.slice(start, end + 1)); } catch { return null; }
}

function toolResultText(result) {
  const content = result?.content || [];
  const texts = [];
  for (const part of content) {
    if (part?.type === 'text') texts.push(String(part.text || ''));
  }
  if (result?.isError) texts.unshift('工具报错：');
  return texts.join('\n').trim() || JSON.stringify(result || {});
}

async function chat({brain, key, messages, tools, signal}) {
  const body = {
    model: brain.model || 'deepseek-flash',
    messages,
    temperature: brain.temperature ?? 0.2,
    max_tokens: brain.maxTokens ?? 4096,
    stream: false,
  };
  if (tools.length) { body.tools = tools; body.tool_choice = 'auto'; }
  let lastError = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      const response = await fetch(apiUrl(brain), {
        method:'POST',
        headers:{'Content-Type':'application/json', Authorization:`Bearer ${key}`},
        body:JSON.stringify(body),
        signal,
      });
      if (response.status === 429 || response.status >= 500) {
        lastError = new Error(`DeepSeek HTTP ${response.status}: ${(await response.text()).slice(0, 500)}`);
        if (attempt < 2) { await sleep(1200 * attempt); continue; }
        throw lastError;
      }
      if (!response.ok) throw new Error(`DeepSeek HTTP ${response.status}: ${(await response.text()).slice(0, 800)}`);
      return await response.json();
    } catch (error) {
      if (error.name === 'AbortError') throw error;
      lastError = error;
      if (attempt >= 2) throw error;
      await sleep(1200 * attempt);
    }
  }
  throw lastError || new Error('DeepSeek 请求失败');
}

function schemaInstruction(schema) {
  if (!schema) return '';
  return [
    '',
    '## 交付格式',
    '最后只输出一个 JSON 对象，符合下面的 JSON Schema；不要输出 Markdown 代码围栏、解释或其他文字。',
    '```json',
    JSON.stringify(schema, null, 1),
    '```',
  ].join('\n');
}

export async function run({
  brain = {},
  effort,
  instructions = '',
  prompt = '',
  servers = [],
  schema = null,
  runDir,
  timeoutMs = 60 * 60_000,
  images = [],
  finishOnTurn = false,
  followUp = null,
  agentName = '导演',
} = {}) {
  const started = Date.now();
  const dir = path.resolve(runDir);
  fs.mkdirSync(dir, {recursive:true});
  const eventsFile = path.join(dir, 'events.jsonl');
  const timelineFile = path.join(dir, 'timeline.jsonl');
  const stderrFile = path.join(dir, 'stderr.txt');
  const event = (type, payload = {}) => {
    const at = Date.now();
    logLine(eventsFile, JSON.stringify({type, ...payload}));
    logLine(timelineFile, JSON.stringify({at, type, agent:agentName, ...payload}));
  };
  fs.writeFileSync(path.join(dir, 'prompt.md'), `${instructions}\n\n---\n\n${prompt}\n`);
  fs.writeFileSync(path.join(dir, 'brain-command.json'), JSON.stringify({
    adapter:'brains/deepseek.mjs', baseUrl:apiUrl(brain), model:brain.model || 'deepseek-flash',
    maxSteps:brain.maxSteps || 80, agentName, at:new Date().toISOString(),
  }, null, 1));

  const key = resolveKey(brain);
  if (!key) {
    const failed = `DeepSeek key 未配置：${brain.apiKeyEnv || 'DEEPSEEK_API_KEY'} 或 ${brain.apiKeyFile || '~/.deepseek_key'}`;
    logLine(stderrFile, failed);
    event('turn.failed', {error:{message:failed}});
    return {text:'', result:null, usage:null, failed, session:null, seconds:Math.round((Date.now() - started) / 1000)};
  }

  const session = 'deepseek-' + new Date().toISOString().replace(/[-:.TZ]/gu, '').slice(0, 14) + '-' + crypto.randomBytes(3).toString('hex');
  event('thread.started', {thread_id:session});

  const controller = new AbortController();
  ACTIVE.add(controller);
  const timer = setTimeout(() => {
    logLine(stderrFile, `超过 ${Math.round(timeoutMs / 60_000)} 分钟没做完，已停止`);
    controller.abort();
  }, timeoutMs);

  const clients = [];
  let failed = null;
  let text = '';
  let result = null;
  const usage = {prompt_tokens:0, completion_tokens:0, total_tokens:0};
  try {
    for (const server of servers) {
      try {
        const client = await new McpClient(server, dir).start();
        clients.push(client);
      } catch (error) {
        logLine(stderrFile, `工具服务 ${server.name} 起不来：${error.message}`);
      }
    }
    const toolMap = new Map();
    const toolDefs = [];
    for (const client of clients) {
      for (const tool of client.tools) {
        const name = sanitize(`${client.server.name}__${tool.name}`);
        let unique = name, n = 1;
        while (toolMap.has(unique)) unique = sanitize(`${name}_${n++}`);
        toolMap.set(unique, {client, tool:tool.name, server:client.server.name});
        toolDefs.push({
          type:'function',
          function:{
            name:unique,
            description:String(tool.description || `${client.server.name}.${tool.name}`).slice(0, 8000),
            parameters:tool.inputSchema || {type:'object', properties:{}},
          },
        });
      }
    }

    const imageNote = images.length
      ? (brain.supportsImages
        ? null
        : `（本模型不读图，已忽略 ${images.length} 张随任务图片；请用工具返回的文字/路径。）`)
      : null;
    const userContent = imageNote ? `${prompt}\n\n${imageNote}` : prompt;
    const messages = [
      {role:'system', content:`${instructions}${schemaInstruction(schema)}`},
      {role:'user', content:userContent},
    ];

    const maxSteps = Math.max(1, Number(brain.maxSteps || 80));
    let schemaRetries = 0;
    for (let step = 1; step <= maxSteps; step += 1) {
      if (controller.signal.aborted) throw new Error(`超过 ${Math.round(timeoutMs / 60_000)} 分钟没做完，已停止`);
      const response = await chat({brain, key, messages, tools:toolDefs, signal:controller.signal});
      const message = response?.choices?.[0]?.message;
      if (!message) throw new Error('DeepSeek 没有返回 choices[0].message');
      if (response.usage) {
        usage.prompt_tokens += Number(response.usage.prompt_tokens || 0);
        usage.completion_tokens += Number(response.usage.completion_tokens || 0);
        usage.total_tokens += Number(response.usage.total_tokens || 0);
      }
      const calls = message.tool_calls || [];
      messages.push({
        role:'assistant',
        content:message.content ?? '',
        ...(calls.length ? {tool_calls:calls} : {}),
      });
      if (calls.length) {
        event('item.completed', {item:{id:`step-${step}`, type:'agent_message', text:message.content || ''}});
        for (const call of calls) {
          const target = toolMap.get(call.function?.name);
          const args = (() => { try { return JSON.parse(call.function?.arguments || '{}'); } catch { return {}; } })();
          const callStarted = Date.now();
          let output = '';
          try {
            if (!target) throw new Error(`模型调用了不存在的工具：${call.function?.name}`);
            const timeout = Math.max(60_000, Number(target.client.server.timeoutSec || 300) * 1000);
            const raw = await target.client.call(target.tool, args, timeout);
            for (const part of raw?.content || []) {
              if (part?.type === 'image' && part.data) {
                const ext = /png/u.test(part.mimeType || '') ? 'png' : /webp/u.test(part.mimeType || '') ? 'webp' : 'jpg';
                const file = path.join(dir, 'tool-images', `${sanitize(call.function?.name)}-${step}-${crypto.randomBytes(2).toString('hex')}.${ext}`);
                fs.mkdirSync(path.dirname(file), {recursive:true});
                fs.writeFileSync(file, Buffer.from(part.data, 'base64'));
                output += `\n[图片已保存：${file}]`;
              }
            }
            output = `${toolResultText(raw)}${output}`.slice(0, 30_000);
          } catch (error) {
            output = `工具调用失败：${error.message}`.slice(0, 4000);
          }
          event('item.completed', {item:{id:`call-${step}-${call.id || ''}`, type:'mcp_tool_call', server:target?.server || '', tool:target?.tool || call.function?.name, ok:!output.startsWith('工具调用失败'), ms:Date.now() - callStarted}});
          messages.push({role:'tool', tool_call_id:call.id || `call-${step}`, content:output});
        }
        continue;
      }

      text = String(message.content || '').trim();
      event('item.completed', {item:{id:`step-${step}`, type:'agent_message', text}});
      if (schema) {
        result = extractJson(text);
        if (!result) {
          if (schemaRetries < 2) {
            schemaRetries += 1;
            messages.push({role:'user', content:'上一次输出不是合法 JSON。请只输出一个符合给定 JSON Schema 的 JSON 对象，不要 Markdown 代码围栏或解释。'});
            continue;
          }
          failed = '最后交出的不是 JSON';
          break;
        }
      }
      if (finishOnTurn) break;
      if (typeof followUp === 'function') {
        const next = await followUp();
        if (next) { messages.push({role:'user', content:String(next)}); continue; }
      }
      break;
    }
    if (!text && !failed) failed = 'DeepSeek 没有交出最终文本';
    event('turn.completed', {usage, session, steps:Math.round((Date.now() - started) / 1000)});
    if (failed) event('turn.failed', {error:{message:failed}});
    return {text, result, usage, failed, session, seconds:Math.round((Date.now() - started) / 1000)};
  } catch (error) {
    failed = error.name === 'AbortError' ? `超过 ${Math.round(timeoutMs / 60_000)} 分钟没做完，已停止` : `DeepSeek 出错：${error.message}`;
    logLine(stderrFile, failed);
    event('turn.failed', {error:{message:failed}});
    return {text, result, usage, failed, session, seconds:Math.round((Date.now() - started) / 1000)};
  } finally {
    clearTimeout(timer);
    ACTIVE.delete(controller);
    for (const client of clients) client.close();
  }
}
