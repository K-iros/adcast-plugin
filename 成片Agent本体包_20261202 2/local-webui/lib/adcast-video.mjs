// Wan 3.0 视频（DashScope 原生）：submit → /tasks/{id} 轮询 → 立即下载结果。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { ensureDir, effectiveAdcast, shortId, stamp } from './adcast-paths.mjs';

export class VideoError extends Error {
  constructor(code, message, { status = 502, hint = '', taskId = null } = {}) {
    super(message);
    this.name = 'VideoError';
    this.code = code;
    this.status = status;
    this.hint = hint;
    this.taskId = taskId;
  }
}

const COST_PER_SECOND = 0.6;
const MAX_VIDEO_BYTES = 1024 * 1024 * 1024;
const MAX_REFERENCE_AUDIO_BYTES = 15 * 1024 * 1024;

export function redactSecret(text, key) {
  let out = String(text ?? '');
  if (key) out = out.split(key).join('***');
  return out
    .replace(/Bearer\s+[A-Za-z0-9._-]+/giu, 'Bearer ***')
    .replace(/bsk-[A-Za-z0-9]+/giu, 'bsk-***')
    .slice(0, 700);
}

const redact = redactSecret;

function baseOf(value) {
  return String(value || '').trim().replace(/\/+$/u, '');
}

function statusOf(value) {
  return String(value || '').toLowerCase();
}

function errorForPayload(payload, fallback = '视频生成失败') {
  const output = payload?.output || {};
  const code = String(output.code || payload?.code || 'VIDEO_FAILED');
  const message = String(output.message || payload?.message || fallback);
  let hint = '';
  let http = 502;
  if (/Arrearage|BudgetLimitExceeded|PrepaidBillOverdue|AllocationQuota/iu.test(`${code} ${message}`)) {
    http = 402;
    hint = '账户欠费/额度不足，请到百炼控制台处理';
  } else if (/DataInspectionFailed|IPInfringement/iu.test(`${code} ${message}`)) {
    http = 422;
    hint = '输入或输出内容审核未通过，修改参考图/提示词后重试';
  } else if (/Throttling|RateQuota|Concurrency|ServiceUnavailable/iu.test(`${code} ${message}`)) {
    http = 429;
    hint = '限流，稍后再试';
  } else if (/InvalidParameter|InvalidParameterValue|InvalidMedia|BadRequest/iu.test(`${code} ${message}`)) {
    http = 422;
    hint = '参数不合法，检查参考音频/比例/分辨率后重试';
  }
  return new VideoError(code, `${code}：${message}`, { status: http, hint, taskId: output.task_id || null });
}

// Wan / Seed-Audio 的 media 用 base64 data URI；统一压成最长边 1536 的 JPEG，避免请求体过大。
export function imageDataUri(file, { maxSide = 1536, tempDir = null } = {}) {
  if (!fs.existsSync(file)) throw new VideoError('REFERENCE_REQUIRED', `参考图不存在：${path.basename(file)}`, { status: 422 });
  const dir = tempDir || path.join(path.dirname(file), '.video-prep');
  ensureDir(dir);
  const temp = path.join(dir, `ref-${stamp()}-${shortId()}.jpg`);
  const side = Math.max(256, Math.min(3072, Number(maxSide) || 1536));
  const r = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-y', '-i', file, '-vf', `scale=${side}:${side}:force_original_aspect_ratio=decrease`, '-frames:v', '1', '-q:v', '3', temp],
    { windowsHide: true, timeout: 60_000, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 },
  );
  let source = temp;
  if (r.error || r.status !== 0 || !fs.existsSync(temp)) {
    const size = fs.statSync(file).size;
    if (size > 6 * 1024 * 1024) throw new VideoError('REFERENCE_INVALID', '参考图压缩失败（检查 ffmpeg）', { status: 422 });
    source = file;
  }
  try {
    const b64 = fs.readFileSync(source).toString('base64');
    const mime = source === temp ? 'image/jpeg' : path.extname(file).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg';
    return {
      uri: `data:${mime};base64,${b64}`,
      cleanup: () => {
        try {
          if (fs.existsSync(temp)) fs.unlinkSync(temp);
        } catch {
          /* ignore */
        }
      },
    };
  } catch (error) {
    try {
      if (fs.existsSync(temp)) fs.unlinkSync(temp);
    } catch {
      /* ignore */
    }
    throw new VideoError('REFERENCE_INVALID', `读取参考图失败：${error.message}`, { status: 422 });
  }
}

// Wan 3.0 reference_audio：支持 wav/mp3、单段 1–15s、≤15MB，可直接用 Base64 data URI。
export function audioDataUri(file, { maxBytes = MAX_REFERENCE_AUDIO_BYTES } = {}) {
  if (!fs.existsSync(file)) throw new VideoError('REFERENCE_REQUIRED', `参考音频不存在：${path.basename(file)}`, { status: 422 });
  const size = fs.statSync(file).size;
  if (size > maxBytes) {
    throw new VideoError('REFERENCE_AUDIO_TOO_LARGE', `参考音频 ${(size / 1024 / 1024).toFixed(1)}MB 超过 ${Math.round(maxBytes / 1024 / 1024)}MB 上限`, {
      status: 422,
      hint: 'Wan reference_audio 单段上限 15MB；可缩短台词或回退合入音轨',
    });
  }
  const ext = path.extname(file).toLowerCase();
  const mime = ext === '.mp3' ? 'audio/mpeg' : ext === '.ogg' || ext === '.opus' ? 'audio/ogg' : 'audio/wav';
  return {
    uri: `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`,
    bytes: size,
  };
}

export function buildVideoRequestBody({ model, prompt, imageUris = [], audioUris = [], duration = 10, ratio = '16:9', resolution = '720P', audio = true }) {
  const media = (Array.isArray(imageUris) ? imageUris : []).map((url) => ({ type: 'reference_image', url }));
  for (const url of Array.isArray(audioUris) ? audioUris : []) {
    if (url) media.push({ type: 'reference_audio', url });
  }
  return {
    model,
    input: {
      prompt: String(prompt || ''),
      media,
    },
    parameters: {
      resolution: ['720P'].includes(resolution) ? resolution : '720P',
      ratio: ['16:9', '9:16', '1:1', 'adaptive'].includes(ratio) ? ratio : '16:9',
      duration,
      audio: Boolean(audio),
      watermark: false,
      prompt_extend: false,
    },
  };
}

async function postJson(url, body, apiKey, timeoutMs) {
  return fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'X-DashScope-Async': 'enable',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
}

export function createVideoClient(paths) {
  function cfg() {
    return effectiveAdcast(paths);
  }

  function ready() {
    const c = cfg();
    return Boolean(c.videoApiKey && c.videoBaseUrl);
  }

  function estimate(duration = 10) {
    return { seconds: Number(duration) || 10, costYuan: Number(((Number(duration) || 10) * COST_PER_SECOND).toFixed(2)), costPerSecond: COST_PER_SECOND };
  }

  async function submit({ model = '', prompt, images, characterImage, sceneImage, audioUris = [], duration = 10, ratio = '16:9', resolution = '720P', audio = true }) {
    const c = cfg();
    if (!c.videoApiKey || !c.videoBaseUrl) {
      throw new VideoError('MISSING_CONFIG', 'Wan 3.0 视频需要 DashScope Base URL / Key', {
        status: 400,
        hint: '在 3040「生图设置」里填写 DashScope Base URL 和 Key',
      });
    }
    const text = String(prompt || '').trim();
    if (!text) throw new VideoError('INVALID_INPUT', '视频 prompt 不能为空', { status: 400 });
    if (text.length > 32_000) throw new VideoError('INVALID_INPUT', '视频 prompt 太长', { status: 400 });
    const seconds = Math.max(2, Math.min(30, Math.round(Number(duration) || 10)));
    let sources;
    if (Array.isArray(images) && images.length) {
      sources = images.filter(Boolean);
      if (!sources.length) throw new VideoError('REFERENCE_REQUIRED', '至少需要 1 张参考图', { status: 422 });
      if (sources.length > 10) throw new VideoError('INVALID_INPUT', 'Wan 最多支持 10 张参考图', { status: 400 });
    } else {
      if (!characterImage || !sceneImage) throw new VideoError('REFERENCE_REQUIRED', '需要角色图和场景图', { status: 422 });
      sources = [characterImage, sceneImage];
    }
    const audioFiles = (Array.isArray(audioUris) ? audioUris : []).filter(Boolean);
    if (audioFiles.length > 5) throw new VideoError('INVALID_INPUT', 'Wan 最多支持 5 段参考音频', { status: 400 });
    const prepped = [];
    let response;
    try {
      for (const file of sources) prepped.push(imageDataUri(file));
      const audioPrepped = audioFiles.map((file) => audioDataUri(file));
      const selectedModel = String(model || '').trim() || c.videoModel;
      if (!/^[A-Za-z0-9._:/-]{1,80}$/u.test(selectedModel)) {
        throw new VideoError('INVALID_INPUT', '视频模型名不合法', { status: 400 });
      }
      const body = buildVideoRequestBody({
        model: selectedModel,
        prompt: text,
        imageUris: prepped.map((item) => item.uri),
        audioUris: audioPrepped.map((item) => item.uri),
        duration: seconds,
        ratio,
        resolution,
        audio: Boolean(audio) || audioPrepped.length > 0,
      });
      response = await postJson(`${baseOf(c.videoBaseUrl)}/services/aigc/video-generation/video-synthesis`, body, c.videoApiKey, 90_000);
    } catch (error) {
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') throw new VideoError('TIMEOUT', '视频提交超时（90s）', { status: 504 });
      if (error instanceof VideoError) throw error;
      throw new VideoError('PROVIDER_ERROR', `视频提交失败：${redact(error.message, c.videoApiKey)}`, { status: 502 });
    } finally {
      for (const item of prepped) item.cleanup();
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new VideoError('BAD_RESPONSE', '视频接口没有返回 JSON', { status: 502 });
    }
    if (!response.ok) throw errorForPayload(payload, `视频提交 HTTP ${response.status}`);
    const taskId = payload?.output?.task_id;
    if (!taskId) throw new VideoError('BAD_RESPONSE', '视频接口没有返回 task_id', { status: 502 });
    return { taskId, taskStatus: payload?.output?.task_status || 'PENDING', requestId: payload?.request_id || '' };
  }

  async function poll(taskId) {
    const c = cfg();
    if (!taskId) throw new VideoError('INVALID_INPUT', '缺少 taskId', { status: 400 });
    let response;
    try {
      response = await fetch(`${baseOf(c.videoBaseUrl)}/tasks/${encodeURIComponent(taskId)}`, {
        headers: { Authorization: `Bearer ${c.videoApiKey}` },
        signal: AbortSignal.timeout(45_000),
      });
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new VideoError('TIMEOUT', '查询视频任务超时', { status: 504, taskId });
      }
      throw new VideoError('PROVIDER_ERROR', `查询视频任务失败：${redact(error.message, c.videoApiKey)}`, { status: 502, taskId });
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new VideoError('BAD_RESPONSE', '视频任务接口没有返回 JSON', { status: 502, taskId });
    }
    if (!response.ok) throw errorForPayload(payload, `查询视频任务 HTTP ${response.status}`);
    const output = payload.output || {};
    const raw = statusOf(output.task_status);
    const state =
      raw === 'succeeded' ? 'succeeded' : raw === 'failed' || raw === 'canceled' || raw === 'cancelled' ? 'failed' : raw === 'running' ? 'running' : 'submitted';
    const videoUrl = output.video_url || output.results?.[0]?.url || output.videos?.[0]?.url || '';
    return {
      taskId: output.task_id || taskId,
      rawStatus: output.task_status || '',
      state,
      videoUrl,
      code: output.code || '',
      message: output.message || '',
      usage: payload.usage || null,
      requestId: payload.request_id || '',
    };
  }

  async function download(url, dest) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw new VideoError('BAD_RESPONSE', '视频结果地址不合法', { status: 502 });
    }
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new VideoError('BAD_RESPONSE', '视频结果地址不合法', { status: 502 });
    ensureDir(path.dirname(dest));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10 * 60_000);
    try {
      const response = await fetch(parsed.toString(), { signal: controller.signal });
      if (!response.ok) throw new VideoError('DOWNLOAD_FAILED', `下载视频失败：HTTP ${response.status}`, { status: 502 });
      let bytes = 0;
      const temp = `${dest}.part`;
      const ws = fs.createWriteStream(temp);
      try {
        for await (const chunk of response.body) {
          bytes += chunk.length;
          if (bytes > MAX_VIDEO_BYTES) throw new VideoError('TOO_LARGE', '视频超过 1GB', { status: 413 });
          if (!ws.write(chunk)) {
            await new Promise((resolve) => ws.once('drain', resolve));
          }
        }
        await new Promise((resolve, reject) => ws.end((error) => (error ? reject(error) : resolve())));
        fs.renameSync(temp, dest);
      } catch (error) {
        try {
          ws.destroy();
          if (fs.existsSync(temp)) fs.unlinkSync(temp);
        } catch {
          /* ignore */
        }
        throw error;
      }
      return { path: dest, bytes };
    } catch (error) {
      if (error instanceof VideoError) throw error;
      if (error?.name === 'AbortError') throw new VideoError('TIMEOUT', '下载视频超时', { status: 504 });
      throw new VideoError('DOWNLOAD_FAILED', `下载视频失败：${error.message}`, { status: 502 });
    } finally {
      clearTimeout(timer);
    }
  }

  return { ready, submit, poll, download, estimate, effective: cfg };
}
