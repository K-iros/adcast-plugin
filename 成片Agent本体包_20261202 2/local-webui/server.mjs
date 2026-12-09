#!/usr/bin/env node
// 成片 Agent 本地 Web UI
//   3040：任务台（启动/停止 runtime/run.mjs，实时日志，运行历史）
//   3050：资源面板（案例库、产品资料、任务单、装配表、知识库、运行记录）
// 零依赖，Node 22+。用法：node server.mjs
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createAdcastService } from './lib/adcast-api.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FILM_ROOT = path.resolve(
  process.env.FILM_AGENT_ROOT || path.join(HERE, '..', 'experiments', 'film-agent-20261116'),
);
const PUBLIC_DIR = path.join(HERE, 'public');
const TASKS_DIR = path.join(FILM_ROOT, 'tasks');
const RUNS_DIR = path.join(FILM_ROOT, 'runs');
const CASE_DIR = path.join(FILM_ROOT, 'case-library');
const PRODUCTS_DIR = path.join(FILM_ROOT, 'data', 'products');
const MEMORY_DIR = path.join(FILM_ROOT, 'memory');
const SKILLS_DIR = path.join(FILM_ROOT, 'skills');
const ROLES_DIR = path.join(FILM_ROOT, 'roles');
const PLUGIN_DIR = path.join(FILM_ROOT, 'plugins', 'adcast');
const DATA_DIR = path.join(HERE, '.data');
const ADCAST_FILE = path.join(DATA_DIR, 'adcast.json');
const IMAGE_RE = /\.(jpe?g|png|webp|gif)$/i;

const CONSOLE_PORT = Number(process.env.WEBUI_CONSOLE_PORT || 3040);
const STUDIO_PORT = Number(process.env.WEBUI_STUDIO_PORT || 3050);
const HOST = process.env.WEBUI_HOST || '127.0.0.1';
const ENV_FILES = ['environment.windows.json', 'environment.json'];
const DEFAULT_ENV = 'environment.windows.json';

if (!fs.existsSync(path.join(FILM_ROOT, 'runtime', 'run.mjs'))) {
  console.error(`找不到 film-agent 目录：${FILM_ROOT}`);
  console.error('用 FILM_AGENT_ROOT 环境变量指定 experiments/film-agent-20261116 的绝对路径。');
  process.exit(1);
}

// ---------------------------------------------------------------- 工具函数

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.jsonl': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.srt': 'text/plain; charset=utf-8',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, text, type = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(text);
}

async function readJsonBody(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1_000_000) throw new HttpError(413, '请求体太大');
  }
  if (!body) return {};
  try {
    return JSON.parse(body);
  } catch {
    throw new HttpError(400, '请求体不是合法 JSON');
  }
}

function safeSeg(value, label = '名称') {
  const s = String(value || '');
  if (!s || s === '.' || s === '..' || /[\\/]/.test(s) || s.includes('\0')) {
    throw new HttpError(400, `${label}不合法`);
  }
  return s;
}

function resolveInside(root, rel) {
  const p = path.resolve(root, String(rel || ''));
  const r = path.relative(root, p);
  if (r.startsWith('..') || path.isAbsolute(r)) throw new HttpError(400, '路径越界');
  return p;
}

async function readJsonIf(file, fallback = null) {
  try {
    return JSON.parse(await fsp.readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
}

async function listDirs(dir) {
  try {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    return entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch {
    return [];
  }
}

async function listFiles(dir, ext) {
  try {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && (!ext || ext.test(e.name)))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

async function walkFiles(root, cap = 1500) {
  const out = [];
  async function rec(dir, rel) {
    if (out.length >= cap) return;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      if (out.length >= cap) return;
      const nextRel = rel ? `${rel}/${e.name}` : e.name;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name === '.git') continue;
        await rec(abs, nextRel);
      } else if (e.isFile()) {
        let st;
        try {
          st = await fsp.stat(abs);
        } catch {
          continue;
        }
        out.push({ path: nextRel, size: st.size, mtime: st.mtimeMs });
      }
    }
  }
  await rec(root, '');
  return out;
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function expandEnvPath(value) {
  if (!value || typeof value !== 'string') return null;
  if (/^https?:\/\//i.test(value)) return { url: value, exists: null, resolved: null };
  let p = value;
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) p = path.join(os.homedir(), p.slice(1));
  if (!path.isAbsolute(p)) p = path.resolve(FILM_ROOT, p);
  return { url: null, exists: fs.existsSync(p), resolved: p };
}

function stamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

// ---------------------------------------------------------------- 数据读取

async function loadEnv(file = DEFAULT_ENV) {
  if (!ENV_FILES.includes(file)) throw new HttpError(400, '不认识的装配表');
  const data = await readJsonIf(path.join(FILM_ROOT, file));
  if (!data) throw new HttpError(500, `读不了 ${file}`);
  return data;
}

async function listTasks() {
  const env = await readJsonIf(path.join(FILM_ROOT, DEFAULT_ENV), {});
  const envFull = await readJsonIf(path.join(FILM_ROOT, 'environment.json'), {});
  const playbooks = env.playbooks || {};
  const studio = expandEnvPath(env.studio?.root);
  const studioReady = studio ? studio.exists === true : false;
  const names = await listFiles(TASKS_DIR, /\.json$/i);
  const out = [];
  for (const file of names) {
    const data = await readJsonIf(path.join(TASKS_DIR, file), null);
    if (!data) {
      out.push({ file, name: file, error: 'JSON 解析失败' });
      continue;
    }
    const playbook = data.playbook || '';
    const requires3050 = playbook === 'case-0to1';
    out.push({
      file,
      name: data.name || file.replace(/\.json$/i, ''),
      playbook,
      playbookKnown: Boolean(playbooks[playbook]),
      envSupport: {
        [DEFAULT_ENV]: Boolean(env.playbooks?.[playbook]),
        'environment.json': Boolean(envFull.playbooks?.[playbook]),
      },
      steps: data.steps || [],
      review: Boolean(data.review),
      paid: Boolean(data.paid),
      product: data.product || '',
      targetSeconds: data.targetSeconds ?? null,
      requires3050,
      runnable: !requires3050 || studioReady,
      brief: data.brief ? String(data.brief).slice(0, 220) : '',
    });
  }
  return out;
}

async function listRuns() {
  const dirs = await listDirs(RUNS_DIR);
  const out = [];
  for (const name of dirs) {
    const dir = path.join(RUNS_DIR, name);
    const statusPath = path.join(dir, 'run-status.json');
    let status;
    if (fs.existsSync(statusPath)) {
      status = await readJsonIf(statusPath, {});
    } else {
      // dry run 只装配、不写 run-status.json；也算一条记录。
      const artifacts = ['webui.log', 'orchestrator.log', 'instructions.md'];
      if (!artifacts.some((f) => fs.existsSync(path.join(dir, f)))) continue;
      let startedAt = null;
      let taskFile = '';
      try {
        const log = await fsp.readFile(path.join(dir, 'webui.log'), 'utf8');
        const m = /启动 (\S+?)（dry run）/.exec(log);
        if (m) taskFile = m[1];
        const t = /^\[([^\]]+)\]/.exec(log);
        if (t) startedAt = t[1];
      } catch {
        /* ignore */
      }
      if (!startedAt) {
        try {
          startedAt = (await fsp.stat(dir)).birthtime.toISOString();
        } catch {
          /* ignore */
        }
      }
      status = { state: 'assembled', taskFile, startedAt, finishedAt: startedAt };
    }
    const alive = status.pid ? isAlive(status.pid) : false;
    let resultFailed = null;
    let hasResult = false;
    let seconds = null;
    let tokens = null;
    const result = await readJsonIf(path.join(dir, 'result.json'), null);
    if (result) {
      hasResult = true;
      resultFailed = result.failed ?? null;
      seconds = result.seconds ?? null;
      tokens = result.usage?.total_tokens ?? null;
    }
    let mtime = 0;
    try {
      mtime = (await fsp.stat(dir)).mtimeMs;
    } catch {
      /* ignore */
    }
    out.push({
      name,
      state: status.state || 'unknown',
      stale: status.state === 'running' && !alive,
      alive,
      pid: status.pid ?? null,
      taskFile: status.taskFile || '',
      steps: status.steps || [],
      startedAt: status.startedAt || null,
      finishedAt: status.finishedAt || null,
      heartbeatAt: status.heartbeatAt || null,
      error: status.error || null,
      hasResult,
      resultFailed,
      seconds,
      tokens,
      mtime,
    });
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return out;
}

async function runDetail(name) {
  const seg = safeSeg(name, '运行目录名');
  const dir = resolveInside(RUNS_DIR, seg);
  if (!fs.existsSync(dir)) throw new HttpError(404, `运行目录不存在：${seg}`);
  let status = await readJsonIf(path.join(dir, 'run-status.json'), null);
  if (!status) {
    let startedAt = null;
    try {
      startedAt = (await fsp.stat(dir)).birthtime.toISOString();
    } catch {
      /* ignore */
    }
    status = { state: 'assembled', taskFile: '', startedAt, finishedAt: startedAt };
  }
  const result = await readJsonIf(path.join(dir, 'result.json'), null);
  const adcast = await readJsonIf(path.join(dir, 'adcast-workspace', 'adcast.json'), null);
  const files = await walkFiles(dir, 1500);
  const alive = status.pid ? isAlive(status.pid) : false;
  return {
    name: seg,
    dir,
    status: {
      ...status,
      stale: status.state === 'running' && !alive,
      alive,
    },
    result,
    adcast,
    files,
  };
}

async function listCases() {
  const env = await readJsonIf(path.join(FILM_ROOT, DEFAULT_ENV), {});
  const meta = env.cases || {};
  const ids = await listDirs(CASE_DIR);
  const out = [];
  for (const id of ids) {
    const dir = path.join(CASE_DIR, id);
    const jsonFiles = await listFiles(dir, /\.json$/i);
    let strips = 0;
    try {
      strips = (await fsp.readdir(path.join(dir, 'composition-work', 'strips'))).filter((f) =>
        /\.(jpe?g|png|webp)$/i.test(f),
      ).length;
    } catch {
      /* ignore */
    }
    let mtime = 0;
    try {
      mtime = (await fsp.stat(dir)).mtimeMs;
    } catch {
      /* ignore */
    }
    out.push({
      id,
      note: meta[id]?.note || '',
      jsonFiles,
      strips,
      mtime,
    });
  }
  out.sort((a, b) => b.mtime - a.mtime);
  return out;
}

async function caseDetail(id) {
  const seg = safeSeg(id, '案例编号');
  const dir = resolveInside(CASE_DIR, seg);
  if (!fs.existsSync(dir)) throw new HttpError(404, `案例不存在：${seg}`);
  const env = await readJsonIf(path.join(FILM_ROOT, DEFAULT_ENV), {});
  const json = [];
  for (const name of await listFiles(dir, /\.json$/i)) {
    const abs = path.join(dir, name);
    let size = 0;
    try {
      size = (await fsp.stat(abs)).size;
    } catch {
      /* ignore */
    }
    json.push({ name, size, data: await readJsonIf(abs, null) });
  }
  let strips = [];
  try {
    const names = await fsp.readdir(path.join(dir, 'composition-work', 'strips'));
    strips = names
      .filter((f) => /\.(jpe?g|png|webp)$/i.test(f))
      .sort()
      .map((f) => ({ name: f, path: `composition-work/strips/${f}` }));
  } catch {
    /* ignore */
  }
  const files = await walkFiles(dir, 1200);
  return {
    id: seg,
    note: env.cases?.[seg]?.note || '',
    json,
    strips,
    files,
  };
}

async function listProducts() {
  const out = [];
  for (const file of await listFiles(PRODUCTS_DIR, /\.json$/i)) {
    out.push({ file, data: await readJsonIf(path.join(PRODUCTS_DIR, file), null) });
  }
  return out;
}

async function knowledge() {
  const skills = [];
  for (const dirName of await listDirs(SKILLS_DIR)) {
    const files = await walkFiles(path.join(SKILLS_DIR, dirName), 200);
    skills.push({ name: dirName, files: files.map((f) => f.path) });
  }
  const roles = (await walkFiles(ROLES_DIR, 300)).map((f) => f.path);
  let memoryIndex = [];
  try {
    const text = await fsp.readFile(path.join(MEMORY_DIR, '经验库', 'index.jsonl'), 'utf8');
    memoryIndex = text
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return { raw: line };
        }
      });
  } catch {
    /* ignore */
  }
  const records = (await walkFiles(path.join(MEMORY_DIR, '经验库', 'records'), 300)).map((f) => f.path);
  return { skills, roles, memoryIndex, records };
}

async function overview() {
  const env = await loadEnv(DEFAULT_ENV);
  const [cases, products, tasks, runs, skills, knowledgeData] = await Promise.all([
    listCases(),
    listProducts(),
    listTasks(),
    listRuns(),
    listDirs(SKILLS_DIR),
    knowledge(),
  ]);
  const roleCount = knowledgeData.roles.length;
  const strips = cases.reduce((n, c) => n + c.strips, 0);

  const missing = [];
  const check = (label, value) => {
    const r = expandEnvPath(value);
    if (r && r.exists === false) missing.push({ label, path: value, resolved: r.resolved });
  };
  check('3050 case-driven-studio 目录', env.studio?.root);
  check('Chrome', env.chrome);
  check('ad-cast 仓库', env.adcast?.repo);
  check('ad-cast Python', env.adcast?.python);
  check('Codex 二进制', env.brain?.binary);
  for (const [key, brain] of Object.entries(env.brains || {})) {
    if (brain?.binary) check(`大脑 ${key} 二进制`, brain.binary);
  }
  for (const [id, c] of Object.entries(env.cases || {})) {
    check(`案例 ${id} 目录`, c.dir);
    check(`案例 ${id} 蓝图`, c.blueprint);
    check(`案例 ${id} 原片`, c.source);
    check(`案例 ${id} 抽帧`, c.frames10fps);
  }

  const playbooks = Object.entries(env.playbooks || {})
    .filter(([key]) => key !== 'note')
    .map(([id, p]) => ({
      id,
      stepCount: Object.keys(p.steps || {}).length,
      alwaysTools: p.alwaysTools || [],
      reviewer: p.reviewer ?? null,
      skipDeliveryGate: Boolean(p.skipDeliveryGate),
    }));

  return {
    filmRoot: FILM_ROOT,
    node: process.version,
    platform: process.platform,
    ports: { console: CONSOLE_PORT, studio: STUDIO_PORT },
    env: {
      name: env.name || DEFAULT_ENV,
      note: env.note || '',
      defaultBrain: env.defaultBrain || '',
      studio: env.studio || {},
      brains: Object.keys(env.brains || {}),
      playbooks,
    },
    counts: {
      cases: cases.length,
      products: products.length,
      tasks: tasks.length,
      runs: runs.length,
      skills: skills.length,
      roles: roleCount,
      strips,
    },
    missing,
    latestRuns: runs.slice(0, 6),
    current: currentInfo(),
  };
}

// adcast 配置/素材库/会话/生图由 lib/adcast-api.mjs 提供（见 handleApi 开头）。

// ---------------------------------------------------------------- 运行管理

let current = null;
let adcastService = null;
const sseClients = new Set();

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const client of sseClients) {
    try {
      client.write(payload);
    } catch {
      sseClients.delete(client);
    }
  }
}

function currentInfo() {
  if (!current) return null;
  return {
    runName: current.runName,
    runDir: current.runDir,
    task: current.task,
    env: current.env,
    dry: current.dry,
    adcastProvider: current.adcastProvider || null,
    running: current.running,
    stopping: current.stopping,
    pid: current.pid,
    startedAt: current.startedAt,
    exitCode: current.exitCode,
    signal: current.signal,
    logCount: current.logs.length,
  };
}

function pushLog(stream, line) {
  if (!current) return;
  if (!line.trim() && stream !== 'sys') return;
  const entry = { t: new Date().toISOString(), stream, line };
  current.logs.push(entry);
  if (current.logs.length > 3000) current.logs.splice(0, current.logs.length - 3000);
  try {
    current.logStream?.write(`[${entry.t}] [${stream}] ${line}\n`);
  } catch {
    /* ignore */
  }
  broadcast('log', entry);
}

async function patchRunStatus(runDir, patch) {
  const file = path.join(runDir, 'run-status.json');
  const status = await readJsonIf(file, null);
  if (!status) return null;
  const next = { ...status, ...patch, updatedAt: new Date().toISOString() };
  try {
    await fsp.writeFile(file, JSON.stringify(next, null, 1), 'utf8');
  } catch {
    /* ignore */
  }
  return next;
}

async function startRun(body) {
  if (current?.running) throw new HttpError(409, '已有任务在运行，先停止或等它结束');
  const taskFile = safeSeg(body.task, '任务单');
  const taskPath = resolveInside(TASKS_DIR, taskFile);
  if (!fs.existsSync(taskPath)) throw new HttpError(404, `任务单不存在：${taskFile}`);
  const envFile = ENV_FILES.includes(body.env) ? body.env : DEFAULT_ENV;
  const envPath = path.join(FILM_ROOT, envFile);
  const dry = Boolean(body.dry);

  const runName = `webui-${stamp()}`;
  const runDir = path.join(RUNS_DIR, runName);
  await fsp.mkdir(runDir, { recursive: true });

  const args = [path.join(FILM_ROOT, 'runtime', 'run.mjs'), taskPath, '--run-dir', runDir];
  if (dry) args.push('--dry');

  const child = spawn(process.execPath, args, {
    cwd: FILM_ROOT,
    env: { ...process.env, AGENT_ENV_FILE: envPath },
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const logStream = fs.createWriteStream(path.join(runDir, 'webui.log'), { flags: 'a' });
  const run = {
    runName,
    runDir,
    task: taskFile,
    env: envFile,
    dry,
    adcastProvider: body.adcastProvider || null,
    child,
    pid: child.pid,
    startedAt: new Date().toISOString(),
    running: true,
    stopping: false,
    exitCode: null,
    signal: null,
    logs: [],
    logStream,
    pending: { out: '', err: '' },
  };
  current = run;

  const handleChunk = (stream, chunk) => {
    const text = run.pending[stream] + chunk.toString('utf8');
    const lines = text.split(/\r?\n/);
    run.pending[stream] = lines.pop() ?? '';
    for (const line of lines) pushLog(stream, line);
  };
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => handleChunk('out', chunk));
  child.stderr.on('data', (chunk) => handleChunk('err', chunk));

  pushLog('sys', `启动 ${taskFile}${dry ? '（dry run）' : ''}，环境档 ${envFile}`);
  pushLog('sys', `运行目录：${runDir}`);
  broadcast('status', currentInfo());

  child.on('error', (err) => {
    pushLog('sys', `启动失败：${err.message}`);
  });

  child.on('close', (code, signal) => {
    if (run.pending.out) pushLog('out', run.pending.out);
    if (run.pending.err) pushLog('err', run.pending.err);
    run.pending = { out: '', err: '' };
    run.exitCode = code;
    run.signal = signal;
    run.running = false;
    pushLog('sys', `进程结束：exit=${code}${signal ? ` signal=${signal}` : ''}`);
    broadcast('status', currentInfo());
    try {
      run.logStream.end();
    } catch {
      /* ignore */
    }
    if (run.stopping) {
      patchRunStatus(runDir, {
        state: 'stopped',
        finishedAt: new Date().toISOString(),
        error: '任务台手动停止',
      }).catch(() => {});
    }
  });

  setTimeout(() => {
    if (!run.running) return;
    pushLog('sys', '任务仍在运行（可随时在任务台停止）。');
  }, 1500).unref();

  return currentInfo();
}

function stopRun() {
  if (!current?.running) return false;
  current.stopping = true;
  pushLog('sys', '收到停止请求，发送中断信号…');
  broadcast('status', currentInfo());
  const run = current;
  try {
    run.child.kill('SIGINT');
  } catch {
    /* ignore */
  }
  setTimeout(() => {
    if (!run.running) return;
    pushLog('sys', '进程未退出，强制结束进程树。');
    try {
      spawn('taskkill', ['/PID', String(run.pid), '/T', '/F'], { windowsHide: true });
    } catch {
      /* ignore */
    }
  }, 5000).unref();
  return true;
}

async function markStopped(name) {
  const seg = safeSeg(name, '运行目录名');
  const dir = resolveInside(RUNS_DIR, seg);
  const file = path.join(dir, 'run-status.json');
  const status = await readJsonIf(file, null);
  if (!status) throw new HttpError(404, '没有 run-status.json');
  if (status.state !== 'running') throw new HttpError(400, `状态是 ${status.state}，不需要标记`);
  if (status.pid && isAlive(status.pid)) throw new HttpError(409, '进程还在运行，不能标记为停止');
  const next = await patchRunStatus(dir, {
    state: 'stopped',
    finishedAt: new Date().toISOString(),
    error: status.error || '中断残留，手动标记为已停止',
  });
  return next;
}

// ---------------------------------------------------------------- HTTP API

async function handleApi(req, res, url, pathname, role) {
  const method = req.method;

  if (pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, role, filmRoot: FILM_ROOT, node: process.version });
  }

  if (pathname.startsWith('/api/adcast/') && adcastService) {
    const handled = await adcastService.handle(req, res, url, pathname, role);
    if (handled) return;
  }

  if (pathname === '/api/config' && method === 'GET') {
    return sendJson(res, 200, {
      filmRoot: FILM_ROOT,
      node: process.version,
      platform: process.platform,
      ports: { console: CONSOLE_PORT, studio: STUDIO_PORT },
      envFiles: ENV_FILES,
      defaultEnv: DEFAULT_ENV,
    });
  }

  if (pathname === '/api/tasks' && method === 'GET') {
    return sendJson(res, 200, await listTasks());
  }

  if (pathname === '/api/task' && method === 'GET') {
    const file = safeSeg(url.searchParams.get('file'), '任务单');
    const data = await readJsonIf(path.join(TASKS_DIR, file), null);
    if (!data) throw new HttpError(404, `任务单不存在：${file}`);
    return sendJson(res, 200, { file, data });
  }

  if (pathname === '/api/runs' && method === 'GET') {
    return sendJson(res, 200, await listRuns());
  }

  if (pathname === '/api/run' && method === 'GET') {
    const name = url.searchParams.get('name');
    return sendJson(res, 200, await runDetail(name));
  }

  if (pathname === '/api/run-file' && method === 'GET') {
    const name = safeSeg(url.searchParams.get('name'), '运行目录名');
    const dir = resolveInside(RUNS_DIR, name);
    if (!fs.existsSync(dir)) throw new HttpError(404, '运行目录不存在');
    const rel = url.searchParams.get('path') || '';
    const file = resolveInside(dir, rel);
    return serveRaw(req, res, file);
  }

  if (pathname === '/api/current' && method === 'GET') {
    return sendJson(res, 200, currentInfo());
  }

  if (pathname === '/api/start' && method === 'POST') {
    const body = await readJsonBody(req);
    return sendJson(res, 202, await startRun(body));
  }

  if (pathname === '/api/stop' && method === 'POST') {
    return sendJson(res, 200, { stopped: stopRun() });
  }

  if (pathname === '/api/mark-stopped' && method === 'POST') {
    const body = await readJsonBody(req);
    return sendJson(res, 200, { status: await markStopped(body.name) });
  }

  if (pathname === '/api/stream' && method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');
    sseClients.add(res);
    const hello = {
      current: currentInfo(),
      logs: current ? current.logs.slice(-300) : [],
    };
    res.write(`event: hello\ndata: ${JSON.stringify(hello)}\n\n`);
    const ping = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        /* ignore */
      }
    }, 20000);
    req.on('close', () => {
      clearInterval(ping);
      sseClients.delete(res);
    });
    return;
  }

  if (pathname === '/api/overview' && method === 'GET') {
    return sendJson(res, 200, await overview());
  }

  if (pathname === '/api/cases' && method === 'GET') {
    return sendJson(res, 200, await listCases());
  }

  if (pathname === '/api/case' && method === 'GET') {
    return sendJson(res, 200, await caseDetail(url.searchParams.get('id')));
  }

  if (pathname === '/api/case-file' && method === 'GET') {
    const id = safeSeg(url.searchParams.get('id'), '案例编号');
    const dir = resolveInside(CASE_DIR, id);
    const rel = url.searchParams.get('path') || '';
    return serveRaw(req, res, resolveInside(dir, rel));
  }

  if (pathname === '/api/products' && method === 'GET') {
    return sendJson(res, 200, await listProducts());
  }

  if (pathname === '/api/environments' && method === 'GET') {
    const out = [];
    for (const file of ENV_FILES) {
      out.push({ file, data: await readJsonIf(path.join(FILM_ROOT, file), null) });
    }
    return sendJson(res, 200, out);
  }

  if (pathname === '/api/env' && method === 'GET') {
    const file = url.searchParams.get('file') || DEFAULT_ENV;
    if (!ENV_FILES.includes(file)) throw new HttpError(400, '不认识的装配表');
    const data = await readJsonIf(path.join(FILM_ROOT, file), null);
    if (!data) throw new HttpError(404, `读不了 ${file}`);
    return sendJson(res, 200, { file, data });
  }

  if (pathname === '/api/knowledge' && method === 'GET') {
    return sendJson(res, 200, await knowledge());
  }

  if (pathname === '/api/doc' && method === 'GET') {
    const rootName = url.searchParams.get('root');
    const bases = { memory: MEMORY_DIR, skills: SKILLS_DIR, roles: ROLES_DIR };
    const base = bases[rootName];
    if (!base) throw new HttpError(400, 'root 只能是 memory / skills / roles');
    const rel = url.searchParams.get('path') || '';
    return serveRaw(req, res, resolveInside(base, rel));
  }

  // adcast 的路由由 lib/adcast-api.mjs 处理（见 handleApi 开头）。

  // 3050 上的其它 /api/*：明确告诉调用方这不是真正的 case-driven-studio。
  if (role === 'studio') {
    return sendJson(res, 501, {
      error: 'LOCAL_PANEL_NOT_STUDIO',
      message:
        '这是本地资源面板（3050），不是 case-driven-studio。完整成片需要真实的 3050 服务和案例数据。',
      pathname,
    });
  }

  throw new HttpError(404, `没有这个接口：${pathname}`);
}

// ---------------------------------------------------------------- 静态文件

async function serveRaw(req, res, file) {
  let st;
  try {
    st = await fsp.stat(file);
  } catch {
    throw new HttpError(404, '文件不存在');
  }
  if (!st.isFile()) throw new HttpError(404, '不是文件');
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.range;
  if (range && st.size > 0) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m) {
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Math.min(Number(m[2]), st.size - 1) : st.size - 1;
      if (start <= end) {
        res.writeHead(206, {
          'Content-Type': type,
          'Content-Length': end - start + 1,
          'Content-Range': `bytes ${start}-${end}/${st.size}`,
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        fs.createReadStream(file, { start, end }).pipe(res);
        return;
      }
    }
  }
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': st.size,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  fs.createReadStream(file).pipe(res);
}

async function serveStatic(req, res, pathname, role) {
  const indexFile = role === 'console' ? 'console.html' : 'studio.html';
  let rel = pathname === '/' ? indexFile : pathname.replace(/^\/static\//, '/').replace(/^\//, '');
  try {
    let file = resolveInside(PUBLIC_DIR, rel);
    if (!fs.existsSync(file) || !(await fsp.stat(file)).isFile()) throw new Error('missing');
    const st = await fsp.stat(file);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(file).pipe(res);
  } catch {
    const fallback = path.join(PUBLIC_DIR, indexFile);
    const st = await fsp.stat(fallback);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': st.size,
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(fallback).pipe(res);
  }
}

// ---------------------------------------------------------------- 服务入口

function createServer(role) {
  return http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || `${HOST}:${role === 'console' ? CONSOLE_PORT : STUDIO_PORT}`;
      const url = new URL(req.url || '/', `http://${host}`);
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        throw new HttpError(400, 'URL 编码不合法');
      }
      if (pathname.startsWith('/api/')) {
        await handleApi(req, res, url, pathname, role);
      } else {
        await serveStatic(req, res, pathname, role);
      }
    } catch (err) {
      const status = err instanceof HttpError ? err.status : Number(err.status) || 500;
      if (!res.headersSent) {
        sendJson(res, status, {
          error: err.message || '服务器错误',
          ...(err.code ? { code: err.code } : {}),
          ...(err.hint ? { hint: err.hint } : {}),
        });
      } else {
        try {
          res.end();
        } catch {
          /* ignore */
        }
      }
      if (status >= 500) console.error(err);
    }
  });
}

const consoleServer = createServer('console');
const studioServer = createServer('studio');

function listen(server, port, label) {
  return new Promise((resolve, reject) => {
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        reject(new Error(`${label}端口 ${port} 已被占用。改端口：WEBUI_${label === '任务台' ? 'CONSOLE' : 'STUDIO'}_PORT=<端口> node server.mjs`));
      } else {
        reject(err);
      }
    });
    server.listen(port, HOST, () => resolve());
  });
}

async function main() {
  try {
    adcastService = await createAdcastService({
      filmRoot: FILM_ROOT,
      dataDir: DATA_DIR,
      adcastFile: ADCAST_FILE,
      helpers: { HttpError, sendJson, readJsonBody, safeSeg, resolveInside, readJsonIf, serveRaw, broadcast },
    });
    const init = await adcastService.init();
    if (init.recovered.length) console.log(`  adcast：恢复了 ${init.recovered.length} 个中断会话`);
  } catch (err) {
    console.error(`adcast 初始化失败：${err.message || err}`);
    adcastService = null;
  }
  await listen(consoleServer, CONSOLE_PORT, '任务台');
  await listen(studioServer, STUDIO_PORT, '资源面板');
  console.log('成片 Agent 本地 Web UI');
  console.log(`  任务台    http://${HOST}:${CONSOLE_PORT}`);
  console.log(`  资源面板  http://${HOST}:${STUDIO_PORT}`);
  console.log(`  film-agent ${FILM_ROOT}`);
  console.log('  Ctrl+C 退出');
}

function shutdown() {
  try {
    adcastService?.killAll();
  } catch {
    /* ignore */
  }
  if (current?.running) {
    try {
      current.child.kill('SIGINT');
    } catch {
      /* ignore */
    }
  }
  consoleServer.close();
  studioServer.close();
  setTimeout(() => process.exit(0), 300).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
