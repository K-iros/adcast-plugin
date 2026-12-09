// gpt-image-2（llmapi，OpenAI 兼容）：角色图用 images/edits，场景图用 images/generations。
// 付费 POST 不自动重试；只在明确的尺寸 400 时换一个尺寸重试。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ensureDir, effectiveAdcast, sha256File, shortId, stamp } from './adcast-paths.mjs';
import { probeAsync } from './adcast-media.mjs';

export class ImageError extends Error {
  constructor(code, message, { status = 502, hint = '' } = {}) {
    super(message);
    this.name = 'ImageError';
    this.code = code;
    this.status = status;
    this.hint = hint;
  }
}

const MAX_PROMPT = 32_000;
const SIZE_FALLBACK = {
  '1536x1024': '1536x1152',
  '1536x864': '1536x1152',
  '864x1536': '1152x1536',
};

function redact(text, key) {
  let out = String(text ?? '');
  if (key) out = out.split(key).join('***');
  return out.replace(/Bearer\s+[A-Za-z0-9._-]+/giu, 'Bearer ***').slice(0, 700);
}

export function gptSize(size, kind = 'character') {
  if (kind === 'scene') {
    const value = String(size || '1536*864').trim().replace('*', 'x').toLowerCase();
    if (value === '864x1536') return '864x1536';
    if (value === '1024x1024') return '1024x1024';
    return '1536x864';
  }
  const value = String(size || '1536*1024').trim().replace('*', 'x').toLowerCase();
  if (value === '960x1696' || value === '1024x1536') return '864x1536';
  if (value === '1024x1024') return '1024x1024';
  if (value === '1280x854' || value === '1536x1024') return '1536x1024';
  return '1536x1024';
}

function apiUrl(baseUrl, action) {
  const base = String(baseUrl || '').trim().replace(/\/+$/u, '');
  if (/\/images\/(edits|generations)$/u.test(base)) return base.replace(/\/images\/(edits|generations)$/u, `/images/${action}`);
  return `${base}/images/${action}`;
}

function imageMime(file) {
  const ext = path.extname(String(file || '')).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/jpeg';
}

async function probeImage(file) {
  const info = await probeAsync(file);
  return info ? { width: info.width, height: info.height } : { width: null, height: null };
}

// 参考图必须是本地文件；过大/边长过大时转成 ≤3072 的 PNG。
function prepareReference(imagePath, workDir) {
  const src = String(imagePath || '');
  if (!fs.existsSync(src)) throw new ImageError('REFERENCE_REQUIRED', '参考图不存在', { status: 422 });
  let size = 0;
  try {
    size = fs.statSync(src).size;
  } catch {
    size = 0;
  }
  const ext = path.extname(src).toLowerCase();
  const simple = ['.png', '.jpg', '.jpeg'].includes(ext) && size <= 18 * 1024 * 1024;
  if (simple) return { path: src, mime: imageMime(src), temp: false };
  ensureDir(workDir);
  const out = path.join(workDir, `ref-${stamp()}-${shortId()}.png`);
  const r = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-y', '-i', src, '-vf', 'scale=3072:3072:force_original_aspect_ratio=decrease', '-frames:v', '1', out],
    { windowsHide: true, timeout: 60_000, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 },
  );
  if (r.error || r.status !== 0 || !fs.existsSync(out)) {
    throw new ImageError('REFERENCE_INVALID', '参考图处理失败（检查 ffmpeg）', { status: 422 });
  }
  return { path: out, mime: 'image/png', temp: true };
}

async function postJson(url, body, apiKey, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function postForm(url, form, apiKey, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function downloadImage(url, timeoutMs = 120_000) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new ImageError('BAD_RESPONSE', '图片返回地址不合法', { status: 502 });
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new ImageError('BAD_RESPONSE', '图片返回地址不合法', { status: 502 });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(parsed.toString(), { signal: controller.signal });
    if (!res.ok) throw new ImageError('BAD_RESPONSE', `下载生成图失败：HTTP ${res.status}`, { status: 502 });
    const buffer = Buffer.from(await res.arrayBuffer());
    if (!buffer.length || buffer.length > 50 * 1024 * 1024) throw new ImageError('BAD_RESPONSE', '生成图大小异常', { status: 502 });
    return { buffer, mime: res.headers.get('content-type') || 'image/png' };
  } catch (error) {
    if (error instanceof ImageError) throw error;
    if (error?.name === 'AbortError') throw new ImageError('TIMEOUT', '下载生成图超时', { status: 504 });
    throw new ImageError('BAD_RESPONSE', `下载生成图失败：${error.message}`, { status: 502 });
  } finally {
    clearTimeout(timer);
  }
}

function extractImage(payload) {
  const item = payload?.data?.[0];
  if (!item) return null;
  if (item.b64_json) return { kind: 'b64', value: String(item.b64_json) };
  if (item.url) return { kind: 'url', value: String(item.url) };
  return null;
}

export function createImageClient(paths) {
  function cfg() {
    return effectiveAdcast(paths);
  }

  function ready() {
    const c = cfg();
    return Boolean(c.gptImageApiKey && c.gptImageBaseUrl);
  }

  async function request({ operation, prompt, size, imagePath, dest, scene = false, sizeKind = null }) {
    const c = cfg();
    if (!c.gptImageApiKey || !c.gptImageBaseUrl) {
      throw new ImageError('MISSING_CONFIG', '还没有配置 gpt-image-2 的 Base URL / Key', {
        status: 400,
        hint: '在 3040「生图设置 → 生图（gpt-image-2）」里填写',
      });
    }
    const text = String(prompt || '').trim();
    if (!text) throw new ImageError('INVALID_INPUT', '生图 prompt 不能为空', { status: 400 });
    if (text.length > MAX_PROMPT) throw new ImageError('INVALID_INPUT', `生图 prompt 超过 ${MAX_PROMPT} 字符`, { status: 400 });
    ensureDir(path.dirname(dest));
    let mapped = gptSize(size, sizeKind === 'scene' || scene ? 'scene' : 'character');
    let source = null;
    if (operation === 'edits') source = prepareReference(imagePath, path.dirname(dest));

    const send = async (requestSize) => {
      if (operation === 'edits') {
        const form = new FormData();
        form.append('model', c.gptImageModel);
        form.append('prompt', text);
        form.append('n', '1');
        if (requestSize) form.append('size', requestSize);
        const buf = fs.readFileSync(source.path);
        form.append('image', new Blob([buf], { type: source.mime }), path.basename(source.path) || 'reference.png');
        return postForm(apiUrl(c.gptImageBaseUrl, 'edits'), form, c.gptImageApiKey, c.gptImageTimeoutMs);
      }
      return postJson(
        apiUrl(c.gptImageBaseUrl, 'generations'),
        { model: c.gptImageModel, prompt: text, n: 1, ...(requestSize ? { size: requestSize } : {}) },
        c.gptImageApiKey,
        c.gptImageTimeoutMs,
      );
    };

    let response;
    try {
      response = await send(mapped);
      if (response.status === 400 && SIZE_FALLBACK[mapped]) {
        const body = await response.text();
        if (/size|尺寸|resolution|宽高/iu.test(body)) {
          mapped = SIZE_FALLBACK[mapped];
          response = await send(mapped);
        } else {
          throw new ImageError('PROVIDER_ERROR', `gpt-image 返回 HTTP 400：${redact(body, c.gptImageApiKey)}`, {
            status: 400,
          });
        }
      }
    } catch (error) {
      if (error instanceof ImageError) throw error;
      if (error?.name === 'AbortError') throw new ImageError('TIMEOUT', `gpt-image 超时（${Math.round(c.gptImageTimeoutMs / 1000)}s）`, { status: 504 });
      throw new ImageError('PROVIDER_ERROR', `gpt-image 连接失败：${redact(error.message, c.gptImageApiKey)}`, { status: 502 });
    } finally {
      if (source?.temp) {
        try {
          fs.unlinkSync(source.path);
        } catch {
          /* ignore */
        }
      }
    }

    if (!response.ok) {
      let body = '';
      try {
        body = await response.text();
      } catch {
        /* ignore */
      }
      throw new ImageError(
        response.status === 429 ? 'RATE_LIMITED' : 'PROVIDER_ERROR',
        `gpt-image 返回 HTTP ${response.status}：${redact(body, c.gptImageApiKey)}`,
        { status: response.status === 429 ? 429 : response.status === 401 || response.status === 403 ? 502 : 502 },
      );
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new ImageError('BAD_RESPONSE', 'gpt-image 没有返回 JSON', { status: 502 });
    }
    const image = extractImage(payload);
    if (!image) throw new ImageError('BAD_RESPONSE', 'gpt-image 没有返回图片数据', { status: 502 });
    let buffer;
    let mime;
    if (image.kind === 'b64') {
      buffer = Buffer.from(image.value, 'base64');
      mime = 'image/png';
    } else {
      const downloaded = await downloadImage(image.value);
      buffer = downloaded.buffer;
      mime = downloaded.mime;
    }
    if (!buffer.length) throw new ImageError('BAD_RESPONSE', 'gpt-image 返回了空图片', { status: 502 });
    fs.writeFileSync(dest, buffer);
    const info = await probeImage(dest);
    return {
      path: dest,
      mime,
      bytes: buffer.length,
      sha256: sha256File(dest),
      width: info.width,
      height: info.height,
      model: c.gptImageModel,
      operation,
      size: mapped,
      promptSha: '',
    };
  }

  function edit({ imagePath, prompt, size, dest, sizeKind = 'character' }) {
    return request({ operation: 'edits', imagePath, prompt, size, dest, scene: false, sizeKind });
  }

  function generate({ prompt, size, dest }) {
    return request({ operation: 'generations', prompt, size, dest, scene: true });
  }

  return { ready, edit, generate, effective: cfg };
}
