// 远程素材下载：直链用 Node fetch 流式落盘；页面链接用 yt-dlp。
// 所有 URL 都做 scheme/凭据/端口/DNS 私网校验，重定向逐跳复检。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import dns from 'node:dns/promises';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { once } from 'node:events';
import { ensureDir, shortId, stamp } from './adcast-paths.mjs';
import { VIDEO_EXT, kindForName, sniff } from './adcast-media.mjs';

export class FetchError extends Error {
  constructor(code, message, { status = 400, hint = '' } = {}) {
    super(message);
    this.name = 'FetchError';
    this.code = code;
    this.status = status;
    this.hint = hint;
  }
}

const MEDIA_EXT = new Set([...VIDEO_EXT, '.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp']);
const HTML_TYPE = /text\/html|application\/xhtml/iu;

export function isPrivateAddress(address) {
  const value = String(address || '').trim().toLowerCase().replace(/^\[|\]$/gu, '');
  if (!value) return true;
  if (net.isIPv4(value)) {
    const [a, b] = value.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 192 && (b === 0 || b === 2)) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51) return true;
    if (a === 203 && b === 0) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(value)) {
    if (value === '::' || value === '::1') return true;
    if (value.startsWith('fc') || value.startsWith('fd')) return true;
    if (/^fe[89ab]/u.test(value)) return true;
    if (value.startsWith('ff')) return true;
    if (value.startsWith('2001:db8')) return true;
    const mapped = value.match(/^::ffff:(.+)$/u);
    if (mapped) return isPrivateAddress(mapped[1]);
    return false;
  }
  return true;
}

function blockedHostname(hostname) {
  const host = String(hostname || '').toLowerCase();
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.lan') ||
    host === 'metadata.google.internal' ||
    host === 'metadata' ||
    host === 'instance-data'
  );
}

export async function assertPublicUrl(input) {
  let parsed;
  try {
    parsed = new URL(String(input || '').trim());
  } catch {
    throw new FetchError('URL_INVALID', '链接不是合法的 URL', { status: 400 });
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new FetchError('URL_INVALID', '只支持 http/https 链接', { status: 400 });
  }
  if (parsed.username || parsed.password) {
    throw new FetchError('URL_INVALID', '链接不能包含用户名或密码', { status: 400 });
  }
  if (blockedHostname(parsed.hostname)) {
    throw new FetchError('URL_BLOCKED', '不允许访问本机/内网地址', { status: 400 });
  }
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
  if (![80, 443].includes(port)) {
    throw new FetchError('URL_BLOCKED', '只允许 80/443 端口', { status: 400 });
  }
  if (net.isIP(parsed.hostname)) {
    if (isPrivateAddress(parsed.hostname)) throw new FetchError('URL_BLOCKED', '不允许访问内网地址', { status: 400 });
    return parsed;
  }
  let addresses = [];
  try {
    addresses = await dns.lookup(parsed.hostname, { all: true, verbatim: true });
  } catch {
    throw new FetchError('URL_UNRESOLVED', `解析不了域名：${parsed.hostname}`, {
      status: 400,
      hint: '检查链接或网络',
    });
  }
  if (!addresses.length || addresses.some((item) => isPrivateAddress(item.address))) {
    throw new FetchError('URL_BLOCKED', '域名解析到内网地址，已阻止', { status: 400 });
  }
  return parsed;
}

function mediaKindFromType(value) {
  const type = String(value || '').toLowerCase();
  if (type.startsWith('video/')) return 'video';
  if (type.startsWith('image/')) return 'image';
  return '';
}

function extFor(file, kind) {
  const ext = path.extname(file).toLowerCase();
  if (MEDIA_EXT.has(ext)) return ext;
  return kind === 'image' ? '.jpg' : '.mp4';
}

function originalNameFrom(res, url) {
  const disposition = res.headers.get('content-disposition') || '';
  const star = disposition.match(/filename\*\s*=\s*UTF-8''([^;]+)/iu);
  const plain = disposition.match(/filename\s*=\s*"?(.+?)"?\s*(?:;|$)/iu);
  const candidate = star ? decodeURIComponent(star[1]) : plain ? plain[1] : '';
  const base = candidate || (() => {
    try {
      return decodeURIComponent(path.posix.basename(new URL(url).pathname));
    } catch {
      return '';
    }
  })();
  return String(base || 'download').replace(/[\\/:*?"<>|\r\n]+/gu, '_').slice(0, 120);
}

async function streamBody(res, dest, maxBytes) {
  ensureDir(path.dirname(dest));
  if (!res.body) throw new FetchError('EMPTY_DOWNLOAD', '响应没有内容', { status: 422 });
  const ws = fs.createWriteStream(dest);
  let bytes = 0;
  const hash = crypto.createHash('sha256');
  try {
    for await (const chunk of Readable.fromWeb(res.body)) {
      bytes += chunk.length;
      if (bytes > maxBytes) {
        throw new FetchError('TOO_LARGE', `下载超过上限（${Math.round(maxBytes / 1024 / 1024)}MB）`, { status: 413 });
      }
      hash.update(chunk);
      if (!ws.write(chunk)) await once(ws, 'drain');
    }
    await new Promise((resolve, reject) => ws.end((error) => (error ? reject(error) : resolve())));
    if (!bytes) throw new FetchError('EMPTY_DOWNLOAD', '下载到的文件是空的', { status: 422 });
    return { bytes, sha256: hash.digest('hex') };
  } catch (error) {
    try {
      ws.destroy();
    } catch {
      /* ignore */
    }
    try {
      if (fs.existsSync(dest)) fs.unlinkSync(dest);
    } catch {
      /* ignore */
    }
    throw error;
  }
}

async function directDownload(url, destDir, maxBytes) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 300_000);
  const temp = path.join(destDir, `direct-${stamp()}-${shortId()}.part`);
  try {
    let current = url;
    for (let hop = 0; hop < 4; hop += 1) {
      await assertPublicUrl(current);
      let res;
      try {
        res = await fetch(current, {
          redirect: 'manual',
          signal: controller.signal,
          headers: { 'User-Agent': 'Mozilla/5.0 adcast-local-webui/1.0' },
        });
      } catch (error) {
        if (error?.name === 'AbortError') throw new FetchError('TIMEOUT', '下载超时（5 分钟）', { status: 504 });
        throw new FetchError('DOWNLOAD_FAILED', `连接失败：${error.message}`, { status: 502 });
      }
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const location = res.headers.get('location');
        if (!location) throw new FetchError('DOWNLOAD_FAILED', '重定向缺少 Location', { status: 502 });
        current = new URL(location, current).toString();
        continue;
      }
      if (!res.ok) {
        throw new FetchError('DOWNLOAD_FAILED', `下载失败：HTTP ${res.status}`, {
          status: res.status === 404 ? 404 : 502,
          hint: res.status === 403 ? '站点可能限制直链/防盗链；可尝试页面链接 + yt-dlp' : '',
        });
      }
      const type = res.headers.get('content-type') || '';
      if (HTML_TYPE.test(type)) {
        try {
          await res.body?.cancel();
        } catch {
          /* ignore */
        }
        return { html: true, url: current };
      }
      let saved;
      try {
        saved = await streamBody(res, temp, maxBytes);
      } catch (error) {
        if (error?.name === 'AbortError') throw new FetchError('TIMEOUT', '下载超时（5 分钟）', { status: 504 });
        throw error;
      }
      const kind = sniff(temp);
      if (!kind) {
        throw new FetchError('UNSUPPORTED_TYPE', '下载到的内容不是图片或视频', { status: 415 });
      }
      if (kind === 'image' && saved.bytes > 20 * 1024 * 1024) {
        throw new FetchError('TOO_LARGE', '图片超过 20MB', { status: 413 });
      }
      const ext = extFor(temp, kind);
      const file = path.join(destDir, `dl-${stamp()}-${shortId()}${ext}`);
      await fsp.rename(temp, file);
      return {
        file,
        originalName: originalNameFrom(res, current),
        bytes: saved.bytes,
        sha256: saved.sha256,
        kind,
        via: 'direct',
        sourceUrl: current,
      };
    }
    throw new FetchError('DOWNLOAD_FAILED', '重定向次数过多', { status: 502 });
  } finally {
    clearTimeout(timer);
    try {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    } catch {
      /* ignore */
    }
  }
}

function runProcess(command, args, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    } catch (error) {
      resolve({ error });
      return;
    }
    let stderr = '';
    let settled = false;
    let timer = null;
    const done = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    timer = setTimeout(() => {
      try {
        child.kill();
        if (process.platform === 'win32' && child.pid) {
          spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
        }
      } catch {
        /* ignore */
      }
      done({ code: 124, stderr: `下载超时（${Math.round(timeoutMs / 1000)}s）` });
    }, timeoutMs);
    child.stderr.on('data', (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-4000);
    });
    child.on('error', (error) => done({ error }));
    child.on('close', (code) => done({ code, stderr }));
  });
}

async function hashFile(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function ytdlpDownload(paths, url, destDir, cookiesFromBrowser) {
  await assertPublicUrl(url);
  const work = path.join(destDir, `ytdlp-${stamp()}-${shortId()}`);
  ensureDir(work);
  const args = [
    '-m', 'yt_dlp',
    '--no-playlist',
    '--no-write-info-json',
    '--no-write-thumbnail',
    '--merge-output-format', 'mp4',
    '--max-filesize', '500M',
    '-f', 'bv*[height<=1080]+ba/b[height<=1080]/b',
    '-o', path.join(work, 'media.%(ext)s'),
  ];
  if (cookiesFromBrowser && cookiesFromBrowser !== 'none') {
    args.push('--cookies-from-browser', cookiesFromBrowser);
  }
  args.push(url);
  const result = await runProcess(paths.python, args, 600_000);
  try {
    if (result.error) {
      throw new FetchError('YTDLP_MISSING', `yt-dlp 启动失败：${result.error.message}`, {
        status: 503,
        hint: '在 ad-cast venv 里安装 yt-dlp：python -m pip install -U yt-dlp',
      });
    }
    if (result.code !== 0) {
      throw new FetchError('DOWNLOAD_FAILED', `yt-dlp 下载失败：${String(result.stderr || '').trim().slice(-600)}`, {
        status: 502,
        hint: '页面可能需要登录 Cookie，或站点暂不支持；可尝试设置 Cookie 来源',
      });
    }
    const files = fs.readdirSync(work).filter((name) => !name.endsWith('.part') && !name.endsWith('.ytdl'));
    let picked = null;
    for (const name of files) {
      const abs = path.join(work, name);
      if (!fs.statSync(abs).isFile()) continue;
      if (sniff(abs)) {
        picked = abs;
        break;
      }
    }
    if (!picked) throw new FetchError('UNSUPPORTED_TYPE', 'yt-dlp 没有产出可识别的图片/视频', { status: 422 });
    const kind = sniff(picked);
    const size = fs.statSync(picked).size;
    if (kind === 'video' && size > 500 * 1024 * 1024) {
      throw new FetchError('TOO_LARGE', '视频超过 500MB', { status: 413 });
    }
    if (kind === 'image' && size > 20 * 1024 * 1024) {
      throw new FetchError('TOO_LARGE', '图片超过 20MB', { status: 413 });
    }
    const ext = extFor(picked, kind);
    const file = path.join(destDir, `dl-${stamp()}-${shortId()}${ext}`);
    await fsp.rename(picked, file);
    return {
      file,
      originalName: path.basename(picked),
      bytes: size,
      sha256: await hashFile(file),
      kind,
      via: 'ytdlp',
      sourceUrl: url,
    };
  } finally {
    try {
      await fsp.rm(work, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }
}

export async function downloadToFile({
  paths,
  url,
  destDir,
  maxBytes = 500 * 1024 * 1024,
  cookiesFromBrowser = 'none',
  hasYtdlp = false,
}) {
  ensureDir(destDir);
  const parsed = await assertPublicUrl(url);
  let direct = null;
  let directError = null;
  try {
    direct = await directDownload(parsed.toString(), destDir, maxBytes);
  } catch (error) {
    directError = error;
    if (!hasYtdlp) throw error;
  }
  if (direct && !direct.html) return direct;
  if (direct?.html) {
    if (!hasYtdlp) {
      throw new FetchError('NEED_YTDLP', '这个链接是网页，需要 yt-dlp 解析下载', {
        status: 422,
        hint: '安装 yt-dlp 后重试：ad-cast venv 里执行 python -m pip install -U yt-dlp',
      });
    }
    return ytdlpDownload(paths, direct.url || parsed.toString(), destDir, cookiesFromBrowser);
  }
  if (hasYtdlp && directError && !['TOO_LARGE', 'URL_BLOCKED'].includes(directError.code)) {
    return ytdlpDownload(paths, parsed.toString(), destDir, cookiesFromBrowser);
  }
  throw directError || new FetchError('DOWNLOAD_FAILED', '下载失败', { status: 502 });
}
