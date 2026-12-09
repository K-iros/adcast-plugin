// Doubao Seed-Audio 1.5：参考图 + 文本 → 同步返回音频 URL；立即下载到本地。
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, effectiveAdcast, sha256File } from './adcast-paths.mjs';
import { imageDataUri, redactSecret } from './adcast-video.mjs';
import { sniffAudio } from './adcast-media.mjs';

export class AudioError extends Error {
  constructor(code, message, { status = 502, hint = '', requestId = '' } = {}) {
    super(message);
    this.name = 'AudioError';
    this.code = code;
    this.status = status;
    this.hint = hint;
    this.requestId = requestId;
  }
}

const MAX_AUDIO_BYTES = 100 * 1024 * 1024;
const MAX_SUBTITLE_BYTES = 2 * 1024 * 1024;
const MAX_TEXT = 8000;

function baseOf(value) {
  return String(value || '').trim().replace(/\/+$/u, '').replace(/\/contents\/generations$/u, '');
}

function safeUrl(value) {
  let parsed;
  try {
    parsed = new URL(String(value || ''));
  } catch {
    return '';
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return '';
  if (parsed.username || parsed.password) return '';
  return parsed.toString();
}

export function estimateSpeechSeconds(lines) {
  const text = String(lines || '');
  const compact = text.replace(/\s+/gu, '');
  const cjk = (compact.match(/[一-鿿]/gu) || []).length;
  const words = (text.match(/[A-Za-z0-9]+/gu) || []).length;
  const pauses = (compact.match(/[，。！？；、,.!?;]/gu) || []).length;
  return Math.max(1, Math.round(cjk / 4.2 + words / 2.2 + pauses * 0.18));
}

export function buildSeedAudioPrompt({
  identity = '',
  lines = '',
  voice = '',
  audioBgm = '',
  expression = '',
  durationHint = null,
  multiSpeaker = false,
} = {}) {
  const text = String(lines || '').trim();
  if (!text) throw new AudioError('EMPTY_LINES', '角色台词不能为空', { status: 400 });
  const hint = Number(durationHint) > 0 ? Math.max(1, Math.round(Number(durationHint))) : estimateSpeechSeconds(text);
  const who = String(identity || '').trim() || '参考图中的人物';
  const voiceText = String(voice || '').trim();
  const linesOut = voiceText
    ? [
        `以参考图中人物的性别、年龄与气质作为基础音色：${who}。普通话标准，声音自然、有亲和力；参考图仍是基础音色锚点，请保持人物身份一致。`,
        `配音音色（听感特征）：${voiceText}。请在保持参考图人物身份与基础音色的前提下，重点用这些听感特征塑造音色、共鸣、语气和语速。`,
        '请以参考图中人物的音色为基础，结合上述音色描述，按以下台词生成配音，语速适中、停顿自然：',
      ]
    : [
        `参考图中人物的性别、年龄与气质匹配音色：${who}。普通话标准，声音自然、有亲和力，与参考图中的人物一致。`,
        '请只使用参考图中人物的音色，按以下台词生成配音，语速适中、停顿自然：',
      ];
  linesOut.push(
    `[0.0s:${hint}s]`,
    text,
    `（时长约 ${hint} 秒）`,
    `背景音和配乐：${String(audioBgm || '').trim() || '轻微自然的环境底噪'}。人声清晰靠前，背景音乐与音效音量低于人声。`,
  );
  if (String(expression || '').trim()) linesOut.push(`表演语气：${String(expression).trim()}`);
  if (multiSpeaker) linesOut.push('台词中如出现多个角色名，只使用参考图中人物的音色朗读其台词。');
  return linesOut.join('\n');
}

// adcast 视频的 Seed-Audio 参考音频：只写人声描述，不写 BGM/音效，避免与 Wan 自己生成的音轨叠加。
export function buildAdcastSpeechPrompt({
  profile = '',
  tone = '',
  pacing = '',
  style = '',
  spokenLines = '',
  durationHint = null,
} = {}) {
  const text = String(spokenLines || '').trim();
  if (!text) throw new AudioError('EMPTY_LINES', '角色台词不能为空', { status: 400 });
  const hint = Number(durationHint) > 0 ? Math.max(1, Math.round(Number(durationHint))) : estimateSpeechSeconds(text);
  const character = String(profile || '').trim() || '参考图中的人物';
  const toneText = String(tone || '').trim() || '自然、亲切，像对镜头讲解';
  const pacingText = String(pacing || '').trim() || '语速适中，短停顿，重点词稍作强调，结尾自然收住';
  const styleText = String(style || '').trim() || '聊天式口播，像对朋友分享';
  return [
    '参考图中人物的性别、年龄与气质匹配音色：',
    `【画面角色属性描述】${character}。普通话标准，声音自然、有亲和力，与参考图中的人物一致。`,
    `【语气】${toneText}`,
    `【节奏】${pacingText}`,
    `【风格】${styleText}`,
    '【台词】',
    `[0.0s:${hint}s]`,
    text,
    `（时长约 ${hint} 秒）`,
    '请只使用参考图中人物的音色；只生成人声，不要背景音乐、音效或环境底噪。',
  ].join('\n');
}

export function parseSeedAudioResponse(payload) {
  const content = payload?.content && typeof payload.content === 'object' ? payload.content : {};
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : {};
  const audios = Array.isArray(content.audios)
    ? content.audios
    : Array.isArray(payload?.audios)
      ? payload.audios
      : Array.isArray(data.audios)
        ? data.audios
        : [];
  const first = audios[0];
  const rawAudio = typeof first === 'string'
    ? first
    : first?.url || first?.audio_url || content.audio_url || data.audio_url || payload?.audio_url || '';
  const audioUrl = safeUrl(rawAudio);
  const rawSubtitles = content.subtitles ?? payload?.subtitles ?? data.subtitles ?? [];
  const subtitleUrls = (Array.isArray(rawSubtitles) ? rawSubtitles : [rawSubtitles])
    .map((item) => safeUrl(typeof item === 'string' ? item : item?.url || ''))
    .filter(Boolean);
  if (!audioUrl) {
    if (payload?.task_id || payload?.output?.task_id || /queued|pending|running/iu.test(String(payload?.status || ''))) {
      throw new AudioError('ASYNC_UNSUPPORTED', 'Seed-Audio 返回了异步任务，但当前接口按同步音频处理', { status: 502 });
    }
    throw new AudioError('BAD_RESPONSE', 'Seed-Audio 没有返回音频地址', { status: 502 });
  }
  return {
    audioUrl,
    subtitleUrls,
    requestId: String(payload?.request_id || payload?.id || '').trim(),
    usage: payload?.usage || null,
    model: String(payload?.model || '').trim(),
  };
}

async function downloadToFile(url, dest, { maxBytes, timeoutMs, expectAudio }) {
  const safe = safeUrl(url);
  if (!safe) throw new AudioError('BAD_RESPONSE', '下载地址不合法', { status: 502 });
  let response;
  try {
    response = await fetch(safe, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    if (error?.name === 'AbortError' || error?.name === 'TimeoutError') throw new AudioError('TIMEOUT', '下载 Seed-Audio 结果超时', { status: 504 });
    throw new AudioError('DOWNLOAD_FAILED', `下载 Seed-Audio 结果失败：${error.message}`, { status: 502 });
  }
  if (!response.ok) throw new AudioError('DOWNLOAD_FAILED', `下载 Seed-Audio 结果失败：HTTP ${response.status}`, { status: 502 });
  let buffer;
  try {
    const reader = response.body?.getReader();
    if (!reader) throw new Error('响应没有 body');
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value?.byteLength || 0;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          /* ignore */
        }
        throw new AudioError('TOO_LARGE', 'Seed-Audio 结果文件过大', { status: 413 });
      }
      if (value?.length) chunks.push(Buffer.from(value));
    }
    buffer = Buffer.concat(chunks);
  } catch (error) {
    if (error instanceof AudioError) throw error;
    throw new AudioError('DOWNLOAD_FAILED', `读取 Seed-Audio 结果失败：${error.message}`, { status: 502 });
  }
  if (!buffer.length) throw new AudioError('BAD_RESPONSE', 'Seed-Audio 返回了空文件', { status: 502 });
  ensureDir(path.dirname(dest));
  fs.writeFileSync(dest, buffer);
  if (expectAudio && !sniffAudio(dest)) {
    try {
      fs.unlinkSync(dest);
    } catch {
      /* ignore */
    }
    throw new AudioError('BAD_RESPONSE', 'Seed-Audio 返回的音频格式无法识别', { status: 502 });
  }
  return { path: dest, bytes: buffer.length, sha256: sha256File(dest) };
}

export function buildSeedAudioRequest({ model, text, imageUri, format = 'wav', sampleRate = 44100, includeSubtitles = true }) {
  return {
    model,
    content: [
      { type: 'text', text: String(text || '') },
      { type: 'image_url', role: 'reference_image', image_url: { url: String(imageUri || '') } },
    ],
    output_format: format,
    audio_config: { sample_rate: sampleRate },
    include: includeSubtitles ? ['subtitles.srt'] : [],
    watermark: false,
  };
}

export function createAudioClient(paths) {
  function cfg() {
    return effectiveAdcast(paths);
  }

  function ready() {
    const c = cfg();
    return Boolean(c.seedAudioApiKey && c.seedAudioBaseUrl);
  }

  async function generate({ text, referenceImagePath = null, referenceImageUri = null, tempDir = null }) {
    const c = cfg();
    if (!c.seedAudioApiKey || !c.seedAudioBaseUrl) {
      throw new AudioError('MISSING_CONFIG', '还没有配置 Seed-Audio 的 Base URL / Key', {
        status: 400,
        hint: '在 3040「生图设置 → 数字人 · Seed-Audio 1.5」里填写',
      });
    }
    if (!String(text || '').trim()) throw new AudioError('EMPTY_LINES', 'Seed-Audio 文本不能为空', { status: 400 });
    if (String(text).length > MAX_TEXT) throw new AudioError('INVALID_INPUT', `Seed-Audio 文本超过 ${MAX_TEXT} 字符`, { status: 400 });
    let image = referenceImageUri ? String(referenceImageUri) : '';
    let prepped = null;
    if (!image) {
      if (!referenceImagePath) throw new AudioError('REFERENCE_REQUIRED', 'Seed-Audio 需要一张参考图', { status: 422 });
      prepped = imageDataUri(referenceImagePath, { maxSide: 1536, tempDir: tempDir || path.join(path.dirname(referenceImagePath), '.audio-prep') });
      image = prepped.uri;
    }
    const body = buildSeedAudioRequest({
      model: c.seedAudioModel,
      text,
      imageUri: image,
      format: c.seedAudioOutputFormat,
      sampleRate: c.seedAudioSampleRate,
      includeSubtitles: c.seedAudioIncludeSubtitles,
    });
    let response;
    try {
      response = await fetch(`${baseOf(c.seedAudioBaseUrl)}/contents/generations`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${c.seedAudioApiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(c.seedAudioTimeoutMs),
      });
    } catch (error) {
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        throw new AudioError('TIMEOUT', `Seed-Audio 超时（${Math.round(c.seedAudioTimeoutMs / 1000)}s）`, { status: 504 });
      }
      throw new AudioError('PROVIDER_ERROR', `Seed-Audio 连接失败：${redactSecret(error.message, c.seedAudioApiKey)}`, { status: 502 });
    } finally {
      if (prepped) prepped.cleanup();
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new AudioError('BAD_RESPONSE', 'Seed-Audio 没有返回 JSON', { status: 502 });
    }
    if (!response.ok) {
      const message = String(payload?.error?.message || payload?.message || `HTTP ${response.status}`);
      const code = String(payload?.error?.code || payload?.code || 'SEED_AUDIO_FAILED');
      let status = 502;
      let hint = '';
      if (response.status === 401 || response.status === 403) {
        status = 401;
        hint = '检查 Seed-Audio API Key';
      } else if (/Arrearage|BudgetLimitExceeded|PrepaidBillOverdue|AllocationQuota/iu.test(`${code} ${message}`)) {
        status = 402;
        hint = '账户欠费/额度不足';
      } else if (/Throttling|RateQuota|Concurrency|ServiceUnavailable/iu.test(`${code} ${message}`) || response.status === 429) {
        status = 429;
        hint = '限流，稍后再试';
      } else if (/DataInspection|Sensitive|Moderation/iu.test(`${code} ${message}`) || response.status === 422) {
        status = 422;
        hint = '台词或参考图审核未通过，修改后重试';
      }
      throw new AudioError(code, `Seed-Audio 返回 HTTP ${response.status}：${redactSecret(message, c.seedAudioApiKey)}`, { status, hint });
    }
    const parsed = parseSeedAudioResponse(payload);
    return { ...parsed, model: parsed.model || c.seedAudioModel, rawUsage: payload?.usage || null };
  }

  async function download(url, dest, { timeoutMs = 180_000 } = {}) {
    return downloadToFile(url, dest, { maxBytes: MAX_AUDIO_BYTES, timeoutMs, expectAudio: true });
  }

  async function downloadSubtitle(url, dest, { timeoutMs = 60_000 } = {}) {
    return downloadToFile(url, dest, { maxBytes: MAX_SUBTITLE_BYTES, timeoutMs, expectAudio: false });
  }

  return { ready, generate, download, downloadSubtitle, effective: cfg };
}
