// adcast Python CLI 统一入口：信封解析、超时、UTF-8、锁、标签目录。
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { adcastCliEnv, effectiveAdcast, ensureDir, FIT_TAG_FIELDS } from './adcast-paths.mjs';

export class AdcastCliError extends Error {
  constructor(code, message, { hint = '', details = null, status = 500 } = {}) {
    super(message);
    this.name = 'AdcastCliError';
    this.code = code || 'INTERNAL';
    this.hint = hint;
    this.details = details;
    this.status = status;
  }
}

const CODE_STATUS = {
  INVALID_INPUT: 400,
  NOT_FOUND: 404,
  CONFLICT: 409,
  MISSING_CONFIG: 400,
  NO_MATCH: 422,
  REFERENCE_REQUIRED: 422,
  PROVIDER_ERROR: 502,
  RATE_LIMITED: 429,
  TIMEOUT: 504,
  INTERNAL: 500,
};

function envelopeFrom(stdout) {
  const text = String(stdout || '').replace(/^﻿/, '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    /* 继续找 */
  }
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].startsWith('{')) continue;
    try {
      return JSON.parse(lines[i]);
    } catch {
      /* 继续 */
    }
  }
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first >= 0 && last > first) {
    try {
      return JSON.parse(text.slice(first, last + 1));
    } catch {
      /* ignore */
    }
  }
  return null;
}

function errorFromPayload(payload) {
  const error = payload?.error || {};
  const code = String(error.code || 'INTERNAL');
  return new AdcastCliError(code, String(error.message || 'adcast CLI 调用失败'), {
    hint: String(error.hint || ''),
    details: error.details || null,
    status: CODE_STATUS[code] || 500,
  });
}

function baseArgs(paths, workspace, artifactsDir) {
  return [
    '-m',
    'src.adcast.cli',
    '--workspace',
    workspace,
    '--artifacts-dir',
    artifactsDir,
    '--artifacts-url-prefix',
    '/artifacts',
    '--json',
  ];
}

function cliOptions(paths, workspace, artifactsDir, timeout) {
  return {
    cwd: paths.repo,
    env: { ...process.env, ...adcastCliEnv(paths) },
    windowsHide: true,
    timeout,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    workspace,
    artifactsDir,
  };
}

export function createAdcastCli(paths) {
  const active = new Set();
  const defaultArtifacts = path.join(paths.dataDir, 'adcast-artifacts');
  ensureDir(defaultArtifacts);
  let catalogCache = null;
  let catalogAt = 0;

  function redact(value) {
    const key = effectiveAdcast(paths).apiKey;
    let text = String(value ?? '');
    if (key) text = text.split(key).join('***');
    return text.replace(/Bearer\s+[A-Za-z0-9._-]+/giu, 'Bearer ***');
  }

  function redactAny(value) {
    if (typeof value === 'string') return redact(value);
    if (Array.isArray(value)) return value.map(redactAny);
    if (value && typeof value === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(value)) out[k] = redactAny(v);
      return out;
    }
    return value;
  }

  function runSync(args, { workspace = paths.globalWs, artifactsDir = defaultArtifacts, timeout = 120_000 } = {}) {
    const opts = cliOptions(paths, workspace, artifactsDir, timeout);
    const r = spawnSync(paths.python, [...baseArgs(paths, workspace, artifactsDir), ...args], opts);
    if (r.error) {
      if (r.error.code === 'ETIMEDOUT') throw new AdcastCliError('TIMEOUT', `adcast CLI 超时（${Math.round(timeout / 1000)}s）`, { status: 504 });
      throw new AdcastCliError('INTERNAL', `adcast CLI 启动失败：${r.error.message}`, {
        hint: '检查 environment.windows.json 的 adcast.repo / adcast.python',
        status: 503,
      });
    }
    const payload = envelopeFrom(r.stdout);
    if (!payload) {
      const err = redact(String(r.stderr || '').trim().slice(-1200));
      throw new AdcastCliError('INTERNAL', `adcast CLI 没有输出 JSON${err ? `：${err}` : ''}`, { status: 502 });
    }
    return { payload, code: r.status, stderr: String(r.stderr || '') };
  }

  function runAsync(args, { workspace = paths.globalWs, artifactsDir = defaultArtifacts, timeout = 180_000 } = {}) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(paths.python, [...baseArgs(paths, workspace, artifactsDir), ...args], {
          cwd: paths.repo,
          env: { ...process.env, ...adcastCliEnv(paths) },
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (error) {
        reject(new AdcastCliError('INTERNAL', `adcast CLI 启动失败：${error.message}`, { status: 503 }));
        return;
      }
      active.add(child);
      let stdout = '';
      let stderr = '';
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        active.delete(child);
        fn(value);
      };
      const timer = setTimeout(() => {
        try {
          child.kill();
          if (process.platform === 'win32' && child.pid) {
            spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
          }
        } catch {
          /* ignore */
        }
        finish(reject, new AdcastCliError('TIMEOUT', `adcast CLI 超时（${Math.round(timeout / 1000)}s）`, { status: 504 }));
      }, timeout);
      child.stdout?.on('data', (chunk) => {
        stdout += chunk;
        if (stdout.length > 20 * 1024 * 1024) stdout = stdout.slice(-20 * 1024 * 1024);
      });
      child.stderr?.on('data', (chunk) => {
        stderr += chunk;
        if (stderr.length > 2 * 1024 * 1024) stderr = stderr.slice(-2 * 1024 * 1024);
      });
      child.on('error', (error) => finish(reject, new AdcastCliError('INTERNAL', `adcast CLI 运行失败：${error.message}`, { status: 503 })));
      child.on('close', (code) => {
        const payload = envelopeFrom(stdout);
        if (!payload) {
          finish(reject, new AdcastCliError('INTERNAL', `adcast CLI 没有输出 JSON：${redact(stderr.trim().slice(-800))}`, { status: 502 }));
          return;
        }
        finish(resolve, { payload, code, stderr });
      });
    });
  }

  function ok(payload) {
    if (!payload?.ok) {
      const error = payload?.error || {};
      const code = String(error.code || 'INTERNAL');
      throw new AdcastCliError(code, redact(error.message || 'adcast CLI 调用失败'), {
        hint: redact(error.hint || ''),
        details: error.details ? redactAny(error.details) : null,
        status: CODE_STATUS[code] || 500,
      });
    }
    return payload;
  }

  function ensureWorkspace(workspace, name = 'adcast-library') {
    if (fs.existsSync(path.join(workspace, 'adcast.json'))) return;
    const { payload } = runSync(['workspace', 'init', '--name', name], { workspace });
    ok(payload);
  }

  function tagArgs(tags) {
    const args = [];
    for (const [field, value] of Object.entries(tags || {})) {
      const list = Array.isArray(value) ? value : [value];
      for (const item of list) {
        const text = String(item || '').trim();
        if (text) args.push('--tag', `${field}=${text}`);
      }
    }
    return args;
  }

  function fitArgs(fit) {
    if (!fit || !Object.keys(fit).length) return [];
    return ['--fit-json', JSON.stringify(fit)];
  }

  function getCatalog({ force = false } = {}) {
    const now = Date.now();
    if (!force && catalogCache && now - catalogAt < 10 * 60_000) return catalogCache;
    let base = {};
    try {
      const { payload } = runSync(['tags', 'catalog'], { timeout: 60_000 });
      base = ok(payload).data?.catalog || {};
    } catch (error) {
      if (error.code !== 'TIMEOUT') throw error;
    }
    let fit = {};
    let fitTagIds = {};
    try {
      const script = [
        'import json',
        'from src.tag.schema import load_schema',
        's = load_schema()',
        `cat = s.catalog(${JSON.stringify(FIT_TAG_FIELDS)})`,
        'pairs = {f: {label: tid for (field, label), tid in s.by_field_label.items() if field == f} for f in cat}',
        'print(json.dumps({"catalog": cat, "pairs": pairs}, ensure_ascii=False))',
      ].join('; ');
      const r = spawnSync(paths.python, ['-c', script], {
        cwd: paths.repo,
        env: { ...process.env, PYTHONPATH: paths.repo, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
        windowsHide: true,
        timeout: 30_000,
        encoding: 'utf8',
        maxBuffer: 2 * 1024 * 1024,
      });
      if (!r.error && r.status === 0) {
        const parsed = JSON.parse(r.stdout);
        if (parsed && parsed.catalog && typeof parsed.catalog === 'object') {
          fit = parsed.catalog;
          fitTagIds = parsed.pairs && typeof parsed.pairs === 'object' ? parsed.pairs : {};
        } else {
          fit = parsed || {};
        }
      }
    } catch {
      fit = {};
      fitTagIds = {};
    }
    catalogCache = {
      base,
      fit,
      fitTagIds,
      required: ['gender', 'age_band', 'role'],
      multi: { marks: 3 },
      fields: Object.keys(base),
      fitFields: Object.keys(fit),
    };
    catalogAt = now;
    return catalogCache;
  }

  function killAll() {
    for (const child of active) {
      try {
        child.kill();
        if (process.platform === 'win32' && child.pid) {
          spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
        }
      } catch {
        /* ignore */
      }
    }
    active.clear();
  }

  return {
    runSync,
    runAsync,
    ok,
    ensureWorkspace,
    tagArgs,
    fitArgs,
    getCatalog,
    killAll,
    defaultArtifacts,
    errorFromPayload,
    activeCount: () => active.size,
  };
}
