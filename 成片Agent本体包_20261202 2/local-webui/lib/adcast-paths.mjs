// adcast 工作台：路径、配置、能力探测、通用工具。
// 不依赖 server.mjs；由 server 传入 filmRoot / dataDir。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const SKILL_NAMES = [
  'adcast-material-library',
  'adcast-character-library',
  'adcast-character-production',
  'adcast-casting',
  'adcast-image-generation',
];

export const BASE_TAG_FIELDS = ['gender', 'age_band', 'role', 'body', 'hair', 'face_vibe', 'makeup', 'marks'];
export const FIT_TAG_FIELDS = ['category', 'platform', 'content_form', 'selling_point'];
export const REQUIRED_TAG_FIELDS = ['gender', 'age_band', 'role'];
export const FIXED_NEGATIVE = '多人，换脸，文字，水印，夸张美颜，年龄变化，不同发型';
export const DEFAULT_IMAGE_SIZE = '1536*1024';
export const ALLOWED_SIZES = ['1536*1024', '960*1696', '1024*1024', '1280*854'];
export const DEFAULT_VISION_MODEL = 'qwen3-vl-plus';
export const YTDLP_COOKIE_BROWSERS = ['none', 'chrome', 'edge', 'firefox'];
export const DEFAULT_GPT_IMAGE_BASE_URL = 'http://llmapi.bilibili.co/v1';
export const DEFAULT_GPT_IMAGE_MODEL = 'gpt-image-2';
export const DEFAULT_SCENE_SIZE = '1536*864';
export const ALLOWED_SCENE_SIZES = ['1536*864', '864*1536', '1024*1024'];
export const DEFAULT_VIDEO_MODEL = 'wan3.0-video';
// 2026-12-08 通过 /api/v1/models 探测：happywan 与 wan3.0-video 走同一 video-synthesis 接口。
export const VIDEO_MODEL_CANDIDATES = Object.freeze([
  { value: 'wan3.0-video', label: 'wan3.0-video（默认，720P 约 ¥0.6/秒）' },
  { value: 'happywan', label: 'happywan（all-in-one 参考生成，最长 45 秒，720P 约 ¥0.6/秒）' },
]);
export const VIDEO_RATIOS = ['16:9', '9:16', '1:1'];
export const VIDEO_RESOLUTIONS = ['720P'];
export const DEFAULT_SEED_AUDIO_BASE_URL = 'https://volces.bilibili.co/api/v3';
export const DEFAULT_SEED_AUDIO_MODEL = 'ep-20261126224901-bqx57';
export const SEED_AUDIO_SAMPLE_RATE = 44100;
export const SEED_AUDIO_SAMPLE_RATES = [16000, 24000, 44100];
export const SEED_AUDIO_FORMATS = ['wav'];

const DEFAULT_PREFERENCES = `# 选角偏好

这份文档会在导演挑选参考素材和撰写 prompt 时一起读。按类目、平台、人群写清楚你偏好的角色类型；不写也可以，导演会按用户输入判断。

## 类目偏好

- AI 工具 / 职场效率：25-30 岁女性职场人，清秀、淡妆、黑长直，办公室场景，语气自然可信。
- 教育培训：25-35 岁女性教师或职场人，亲和、简洁，避免过度娱乐化。

## 平台偏好

- B站：真实感、口播自然，不要夸张网红脸。
- 小红书：清爽、生活化，妆感轻。
- 抖音：节奏快、辨识度高，但保持真实。

## 禁区

- 不使用具体真人、明星或品牌角色的脸。
- 不生成可读文字、水印、logo。
`;

export function createAdcastPaths({ filmRoot, dataDir, adcastFile }) {
  const root = path.resolve(filmRoot);
  const store = path.resolve(adcastFile || path.join(dataDir, 'adcast.json'));
  const envFile = path.join(root, 'environment.windows.json');
  let env = {};
  try {
    env = JSON.parse(fs.readFileSync(envFile, 'utf8'));
  } catch {
    env = {};
  }
  const repo = path.resolve(process.env.ADCAST_REPO || env.adcast?.repo || 'D:/Work/bilibili/ad-casting-agent');
  const python = process.env.ADCAST_PYTHON || env.adcast?.python || path.join(repo, '.venv', 'Scripts', 'python.exe');

  const paths = {
    filmRoot: root,
    dataDir: path.resolve(dataDir),
    adcastFile: store,
    repo,
    python,
    globalWs: path.join(root, 'data', 'adcast-library'),
    preferencesFile: path.join(root, 'data', 'adcast-preferences.md'),
    pluginDir: path.join(root, 'plugins', 'adcast'),
    sessionsDir: path.join(root, 'runs', 'adcast-sessions'),
    digitalHumansDir: path.join(root, 'data', 'adcast-library', 'library', 'digital-humans'),
    digitalHumanSessionsDir: path.join(root, 'runs', 'digital-human-sessions'),
    envFile,
    brainFile: path.join(root, 'brains', 'deepseek.mjs'),
  };
  return paths;
}

// ---------------------------------------------------------------- 通用

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export async function ensureDirAsync(dir) {
  await fsp.mkdir(dir, { recursive: true });
  return dir;
}

export function atomicWriteJson(file, data) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(data, null, 1)}\n`, 'utf8');
  fs.renameSync(tmp, file);
}

export function atomicWriteText(file, text) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(3).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, String(text), 'utf8');
  fs.renameSync(tmp, file);
}

export function readJson(file, fallback = null) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function sha256Bytes(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

export function sha256File(file) {
  return sha256Bytes(fs.readFileSync(file));
}

export function stamp() {
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

export function shortId() {
  return crypto.randomBytes(2).toString('hex');
}

export function safeHttpUrl(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error('URL 不合法');
  }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('URL 只支持 http/https');
  if (url.username || url.password) throw new Error('URL 不能包含用户名或密码');
  if (['169.254.169.254', 'metadata.google.internal'].includes(url.hostname)) throw new Error('URL 指向了不允许的地址');
  return text.replace(/\/+$/, '');
}

export function isImageName(name) {
  return /\.(jpe?g|png|webp|gif|bmp)$/i.test(String(name || ''));
}

// ---------------------------------------------------------------- 生图配置

export function readAdcastStore(paths) {
  return readJson(paths.adcastFile, {}) || {};
}

// 从 DashScope /api/v1 推导 OpenAI 兼容的视觉接口；也允许用户直接给完整 URL。
export function visionChatUrl(baseUrl, override = '') {
  const raw = String(override || baseUrl || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  if (/\/chat\/completions$/i.test(raw)) return raw;
  let base = raw;
  if (/\/compatible-mode\/v1$/i.test(base)) {
    /* 已就绪 */
  } else if (/\/api\/v1$/i.test(base)) {
    base = base.replace(/\/api\/v1$/i, '/compatible-mode/v1');
  } else if (/\/compatible-mode$/i.test(base)) {
    base = `${base}/v1`;
  }
  return `${base}/chat/completions`;
}

export function effectiveAdcast(paths) {
  const store = readAdcastStore(paths);
  const env = process.env;
  const apiKey = String(store.apiKey || env.DASHSCOPE_API_KEY || '').trim();
  const baseUrl = String(store.baseUrl || env.DASHSCOPE_BASE_URL || '').trim();
  const model = String(store.model || env.DASHSCOPE_IMAGE_MODEL || 'wan2.5-i2i-preview').trim();
  let provider = String(store.provider || env.ADCAST_IMAGE_PROVIDER || 'gpt-image').trim().toLowerCase();
  if (!['gpt-image', 'wan', 'mock'].includes(provider)) provider = 'gpt-image';
  const imageSize = String(store.imageSize || DEFAULT_IMAGE_SIZE).trim();
  const visionModel = String(store.visionModel || env.ADCAST_VISION_MODEL || DEFAULT_VISION_MODEL).trim();
  const visionBaseUrl = String(store.visionBaseUrl || '').trim();
  const visionEnabled = store.visionEnabled !== false;
  let ytdlpCookiesFromBrowser = String(store.ytdlpCookiesFromBrowser || 'none').trim().toLowerCase();
  if (!YTDLP_COOKIE_BROWSERS.includes(ytdlpCookiesFromBrowser)) ytdlpCookiesFromBrowser = 'none';
  const gptImageBaseUrl = String(store.gptImageBaseUrl || env.BITTO_IMAGE_BASE_URL || DEFAULT_GPT_IMAGE_BASE_URL).trim();
  const gptImageApiKey = String(store.gptImageApiKey || env.BITTO_IMAGE_API_KEY || '').trim();
  const gptImageModel = String(store.gptImageModel || env.BITTO_IMAGE_MODEL || DEFAULT_GPT_IMAGE_MODEL).trim();
  const gptImageTimeoutMs = Math.max(30_000, Math.min(600_000, Number(store.gptImageTimeoutMs) || 180_000));
  const sceneSize = ALLOWED_SCENE_SIZES.includes(String(store.sceneSize || '')) ? String(store.sceneSize) : DEFAULT_SCENE_SIZE;
  const videoBaseUrl = String(store.videoBaseUrl || baseUrl || '').trim();
  const videoApiKey = String(store.videoApiKey || apiKey || '').trim();
  const videoModel = String(store.videoModel || env.ADCAST_VIDEO_MODEL || DEFAULT_VIDEO_MODEL).trim();
  const videoDuration = Math.max(2, Math.min(30, Number(store.videoDuration) || 10));
  const videoRatio = VIDEO_RATIOS.includes(String(store.videoRatio || '')) ? String(store.videoRatio) : '16:9';
  const videoResolution = VIDEO_RESOLUTIONS.includes(String(store.videoResolution || '')) ? String(store.videoResolution) : '720P';
  const videoAudio = store.videoAudio !== false;
  const videoUseSpeechReference = store.videoUseSpeechReference === true;
  const seedAudioBaseUrl = String(store.seedAudioBaseUrl || env.SEED_AUDIO_BASE_URL || DEFAULT_SEED_AUDIO_BASE_URL).trim();
  const seedAudioApiKey = String(store.seedAudioApiKey || env.SEED_AUDIO_API_KEY || '').trim();
  const seedAudioModel = String(store.seedAudioModel || env.SEED_AUDIO_MODEL || DEFAULT_SEED_AUDIO_MODEL).trim();
  const seedAudioOutputFormat = SEED_AUDIO_FORMATS.includes(String(store.seedAudioOutputFormat || 'wav'))
    ? String(store.seedAudioOutputFormat || 'wav')
    : 'wav';
  const seedAudioSampleRate = SEED_AUDIO_SAMPLE_RATES.includes(Number(store.seedAudioSampleRate))
    ? Number(store.seedAudioSampleRate)
    : SEED_AUDIO_SAMPLE_RATE;
  const seedAudioIncludeSubtitles = store.seedAudioIncludeSubtitles !== false;
  const seedAudioTimeoutMs = Math.max(30_000, Math.min(600_000, Number(store.seedAudioTimeoutMs) || 180_000));
  return {
    apiKey,
    baseUrl,
    model,
    provider,
    imageSize: ALLOWED_SIZES.includes(imageSize) ? imageSize : DEFAULT_IMAGE_SIZE,
    keySource: store.apiKey ? 'settings' : env.DASHSCOPE_API_KEY ? 'env' : 'none',
    visionEnabled,
    visionModel,
    visionBaseUrl,
    visionUrl: visionChatUrl(baseUrl, visionBaseUrl),
    ytdlpCookiesFromBrowser,
    gptImageBaseUrl,
    gptImageApiKey,
    gptImageModel,
    gptImageTimeoutMs,
    sceneSize,
    videoBaseUrl,
    videoApiKey,
    videoModel,
    videoDuration,
    videoRatio,
    videoResolution,
    videoAudio,
    videoUseSpeechReference,
    seedAudioBaseUrl,
    seedAudioApiKey,
    seedAudioModel,
    seedAudioOutputFormat,
    seedAudioSampleRate,
    seedAudioIncludeSubtitles,
    seedAudioTimeoutMs,
  };
}

export function saveAdcastSettings(paths, body) {
  const store = readAdcastStore(paths);
  if (typeof body.baseUrl === 'string') {
    const value = body.baseUrl.trim();
    if (value) safeHttpUrl(value);
    store.baseUrl = value;
  }
  if (typeof body.model === 'string') store.model = body.model.trim();
  if (body.provider && ['gpt-image', 'wan', 'mock'].includes(body.provider)) store.provider = body.provider;
  if (typeof body.imageSize === 'string' && body.imageSize.trim()) {
    const size = body.imageSize.trim();
    if (!/^\d{3,5}\*\d{3,5}$/.test(size)) throw new Error('尺寸格式应为 宽*高，例如 1536*1024');
    const [w, h] = size.split('*').map(Number);
    if (w * h < 589824 || w * h > 1638400) throw new Error('尺寸像素需在 589824–1638400 之间');
    const ratio = w / h;
    if (ratio < 0.25 || ratio > 4) throw new Error('尺寸比例需在 1:4–4:1 之间');
    store.imageSize = size;
  }
  if (typeof body.sceneSize === 'string' && body.sceneSize.trim()) {
    const size = body.sceneSize.trim();
    if (!ALLOWED_SCENE_SIZES.includes(size)) throw new Error(`场景尺寸只支持 ${ALLOWED_SCENE_SIZES.join(' / ')}`);
    store.sceneSize = size;
  }
  if (typeof body.gptImageBaseUrl === 'string') {
    const value = body.gptImageBaseUrl.trim();
    if (value) safeHttpUrl(value);
    if (value) store.gptImageBaseUrl = value;
    else delete store.gptImageBaseUrl;
  }
  if (typeof body.gptImageModel === 'string') {
    const value = body.gptImageModel.trim();
    if (value && !/^[A-Za-z0-9._:/-]{1,80}$/.test(value)) throw new Error('gpt-image 模型名不合法');
    if (value) store.gptImageModel = value;
    else delete store.gptImageModel;
  }
  if (body.clearGptImageKey) delete store.gptImageApiKey;
  else if (typeof body.gptImageApiKey === 'string' && body.gptImageApiKey.trim()) store.gptImageApiKey = body.gptImageApiKey.trim();
  if (typeof body.videoBaseUrl === 'string') {
    const value = body.videoBaseUrl.trim();
    if (value) safeHttpUrl(value);
    if (value) store.videoBaseUrl = value;
    else delete store.videoBaseUrl;
  }
  if (body.clearVideoKey) delete store.videoApiKey;
  else if (typeof body.videoApiKey === 'string' && body.videoApiKey.trim()) store.videoApiKey = body.videoApiKey.trim();
  if (typeof body.videoModel === 'string') {
    const value = body.videoModel.trim();
    if (value && !/^[A-Za-z0-9._:/-]{1,80}$/.test(value)) throw new Error('视频模型名不合法');
    if (value) store.videoModel = value;
    else delete store.videoModel;
  }
  if (body.videoDuration != null) {
    const value = Number(body.videoDuration);
    if (!Number.isFinite(value) || value < 2 || value > 30) throw new Error('视频时长需在 2–30 秒');
    store.videoDuration = Math.round(value);
  }
  if (typeof body.videoRatio === 'string') {
    if (!VIDEO_RATIOS.includes(body.videoRatio)) throw new Error(`视频比例只支持 ${VIDEO_RATIOS.join(' / ')}`);
    store.videoRatio = body.videoRatio;
  }
  if (typeof body.videoResolution === 'string') {
    if (!VIDEO_RESOLUTIONS.includes(body.videoResolution)) throw new Error('视频分辨率只支持 720P');
    store.videoResolution = body.videoResolution;
  }
  if (typeof body.videoAudio === 'boolean') store.videoAudio = body.videoAudio;
  if (typeof body.videoUseSpeechReference === 'boolean') store.videoUseSpeechReference = body.videoUseSpeechReference;
  if (typeof body.seedAudioBaseUrl === 'string') {
    const value = body.seedAudioBaseUrl.trim();
    if (value) safeHttpUrl(value);
    if (value) store.seedAudioBaseUrl = value;
    else delete store.seedAudioBaseUrl;
  }
  if (body.clearSeedAudioKey) delete store.seedAudioApiKey;
  else if (typeof body.seedAudioApiKey === 'string' && body.seedAudioApiKey.trim()) store.seedAudioApiKey = body.seedAudioApiKey.trim();
  if (typeof body.seedAudioModel === 'string') {
    const value = body.seedAudioModel.trim();
    if (value && !/^[A-Za-z0-9._:/-]{1,120}$/.test(value)) throw new Error('Seed-Audio 模型/Endpoint 不合法');
    if (value) store.seedAudioModel = value;
    else delete store.seedAudioModel;
  }
  if (typeof body.seedAudioOutputFormat === 'string') {
    if (!SEED_AUDIO_FORMATS.includes(body.seedAudioOutputFormat)) throw new Error(`Seed-Audio 输出格式只支持 ${SEED_AUDIO_FORMATS.join(' / ')}`);
    store.seedAudioOutputFormat = body.seedAudioOutputFormat;
  }
  if (body.seedAudioSampleRate != null) {
    const value = Number(body.seedAudioSampleRate);
    if (!SEED_AUDIO_SAMPLE_RATES.includes(value)) throw new Error(`Seed-Audio 采样率只支持 ${SEED_AUDIO_SAMPLE_RATES.join(' / ')}`);
    store.seedAudioSampleRate = value;
  }
  if (typeof body.seedAudioIncludeSubtitles === 'boolean') store.seedAudioIncludeSubtitles = body.seedAudioIncludeSubtitles;
  if (body.seedAudioTimeoutMs != null) {
    const value = Number(body.seedAudioTimeoutMs);
    if (!Number.isFinite(value) || value < 30_000 || value > 600_000) throw new Error('Seed-Audio 超时需在 30–600 秒');
    store.seedAudioTimeoutMs = Math.round(value);
  }
  if (typeof body.visionEnabled === 'boolean') store.visionEnabled = body.visionEnabled;
  if (typeof body.visionModel === 'string') {
    const model = body.visionModel.trim();
    if (model && !/^[A-Za-z0-9._:/-]{1,80}$/.test(model)) throw new Error('视觉模型名不合法');
    if (model) store.visionModel = model;
    else delete store.visionModel;
  }
  if (typeof body.visionBaseUrl === 'string') {
    const value = body.visionBaseUrl.trim();
    if (value) safeHttpUrl(value);
    if (value) store.visionBaseUrl = value;
    else delete store.visionBaseUrl;
  }
  if (typeof body.ytdlpCookiesFromBrowser === 'string') {
    const value = body.ytdlpCookiesFromBrowser.trim().toLowerCase();
    if (!YTDLP_COOKIE_BROWSERS.includes(value)) throw new Error('Cookie 来源只支持 none/chrome/edge/firefox');
    store.ytdlpCookiesFromBrowser = value;
  }
  if (body.clearKey) delete store.apiKey;
  else if (typeof body.apiKey === 'string' && body.apiKey.trim()) store.apiKey = body.apiKey.trim();
  atomicWriteJson(paths.adcastFile, store);
  return store;
}

export function publicAdcastConfig(paths, capabilities) {
  const cfg = effectiveAdcast(paths);
  return {
    baseUrl: cfg.baseUrl,
    model: cfg.model,
    provider: cfg.provider,
    imageSize: cfg.imageSize,
    hasKey: Boolean(cfg.apiKey),
    keySource: cfg.keySource,
    keyHint: cfg.apiKey ? `••••${cfg.apiKey.slice(-4)}` : '',
    ready:
      cfg.provider === 'mock' ||
      (cfg.provider === 'gpt-image' ? Boolean(cfg.gptImageApiKey && cfg.gptImageBaseUrl) : Boolean(cfg.apiKey && cfg.baseUrl)),
    wanReady: Boolean(cfg.apiKey && cfg.baseUrl),
    gptImageReady: Boolean(cfg.gptImageApiKey && cfg.gptImageBaseUrl),
    gptImageBaseUrl: cfg.gptImageBaseUrl,
    gptImageModel: cfg.gptImageModel,
    gptImageKeyHint: cfg.gptImageApiKey ? `••••${cfg.gptImageApiKey.slice(-4)}` : '',
    hasGptImageKey: Boolean(cfg.gptImageApiKey),
    sceneSize: cfg.sceneSize,
    allowedSceneSizes: ALLOWED_SCENE_SIZES,
    videoReady: Boolean(cfg.videoApiKey && cfg.videoBaseUrl),
    videoBaseUrl: cfg.videoBaseUrl,
    videoModel: cfg.videoModel,
    videoModelCandidates: VIDEO_MODEL_CANDIDATES,
    videoDuration: cfg.videoDuration,
    videoRatio: cfg.videoRatio,
    videoResolution: cfg.videoResolution,
    videoAudio: cfg.videoAudio,
    videoUseSpeechReference: cfg.videoUseSpeechReference,
    videoKeyHint: cfg.videoApiKey ? `••••${cfg.videoApiKey.slice(-4)}` : '',
    seedAudioReady: Boolean(cfg.seedAudioApiKey && cfg.seedAudioBaseUrl),
    seedAudioBaseUrl: cfg.seedAudioBaseUrl,
    seedAudioModel: cfg.seedAudioModel,
    seedAudioOutputFormat: cfg.seedAudioOutputFormat,
    seedAudioSampleRate: cfg.seedAudioSampleRate,
    seedAudioIncludeSubtitles: cfg.seedAudioIncludeSubtitles,
    seedAudioTimeoutMs: cfg.seedAudioTimeoutMs,
    seedAudioKeyHint: cfg.seedAudioApiKey ? `••••${cfg.seedAudioApiKey.slice(-4)}` : '',
    hasSeedAudioKey: Boolean(cfg.seedAudioApiKey),
    visionEnabled: cfg.visionEnabled,
    visionModel: cfg.visionModel,
    visionBaseUrl: cfg.visionBaseUrl,
    visionUrl: cfg.visionUrl,
    visionReady: Boolean(cfg.apiKey && cfg.visionUrl),
    ytdlpCookiesFromBrowser: cfg.ytdlpCookiesFromBrowser,
    fixedNegative: FIXED_NEGATIVE,
    allowedSizes: ALLOWED_SIZES,
    capabilities: capabilities || null,
  };
}

export function adcastCliEnv(paths) {
  const cfg = effectiveAdcast(paths);
  const env = {
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
    PYTHONPATH: paths.repo,
  };
  if (cfg.baseUrl) env.DASHSCOPE_BASE_URL = cfg.baseUrl;
  if (cfg.apiKey) env.DASHSCOPE_API_KEY = cfg.apiKey;
  if (cfg.model) env.DASHSCOPE_IMAGE_MODEL = cfg.model;
  env.ADCAST_IMAGE_PROVIDER = cfg.provider;
  return env;
}

// ---------------------------------------------------------------- 偏好文档

export function ensurePreferences(paths) {
  ensureDir(path.dirname(paths.preferencesFile));
  if (!fs.existsSync(paths.preferencesFile)) {
    fs.writeFileSync(paths.preferencesFile, DEFAULT_PREFERENCES, 'utf8');
  }
  return paths.preferencesFile;
}

export function readPreferences(paths) {
  ensurePreferences(paths);
  const text = fs.readFileSync(paths.preferencesFile, 'utf8');
  const st = fs.statSync(paths.preferencesFile);
  return { exists: true, text, sha256: sha256Text(text), bytes: Buffer.byteLength(text), updatedAt: st.mtime.toISOString() };
}

export function writePreferences(paths, text) {
  if (typeof text !== 'string') throw new Error('偏好文档必须是文本');
  if (Buffer.byteLength(text) > 200 * 1024) throw new Error('偏好文档不能超过 200KB');
  atomicWriteText(paths.preferencesFile, text);
  return readPreferences(paths);
}

// ---------------------------------------------------------------- 能力探测

let capabilitiesCache = null;
let capabilitiesAt = 0;

function commandWorks(cmd, args = ['-version'], timeout = 4000) {
  try {
    const r = spawnSync(cmd, args, { windowsHide: true, timeout, encoding: 'utf8' });
    return !r.error && r.status === 0;
  } catch {
    return false;
  }
}

export function detectCapabilities(paths, { force = false } = {}) {
  const now = Date.now();
  if (!force && capabilitiesCache && now - capabilitiesAt < 30_000) return capabilitiesCache;
  const deepseekKey = Boolean(process.env.DEEPSEEK_API_KEY) || fs.existsSync(path.join(os.homedir(), '.deepseek_key'));
  const cfg = effectiveAdcast(paths);
  capabilitiesCache = {
    repo: fs.existsSync(paths.repo),
    python: fs.existsSync(paths.python),
    ffmpeg: commandWorks('ffmpeg'),
    ffprobe: commandWorks('ffprobe'),
    deepseekKey,
    library: fs.existsSync(path.join(paths.globalWs, 'adcast.json')),
    skills: SKILL_NAMES.every((name) => fs.existsSync(path.join(paths.pluginDir, name, 'SKILL.md'))),
    vision: Boolean(cfg.apiKey && cfg.visionUrl),
    gptImage: Boolean(cfg.gptImageApiKey && cfg.gptImageBaseUrl),
    video: Boolean(cfg.videoApiKey && cfg.videoBaseUrl),
    seedAudio: Boolean(cfg.seedAudioApiKey && cfg.seedAudioBaseUrl),
    ytdlp: fs.existsSync(paths.python) && commandWorks(paths.python, ['-m', 'yt_dlp', '--version'], 15_000),
  };
  capabilitiesAt = now;
  return capabilitiesCache;
}

// ---------------------------------------------------------------- 初始化

export function initAdcastPaths(paths) {
  ensureDir(paths.globalWs);
  ensureDir(paths.sessionsDir);
  ensureDir(paths.digitalHumansDir);
  ensureDir(paths.digitalHumanSessionsDir);
  ensureDir(paths.dataDir);
  ensurePreferences(paths);
  if (!fs.existsSync(path.join(paths.globalWs, 'adcast.json'))) {
    const r = spawnSync(
      paths.python,
      ['-m', 'src.adcast.cli', '--workspace', paths.globalWs, '--json', 'workspace', 'init', '--name', 'adcast-library'],
      {
        cwd: paths.repo,
        env: { ...process.env, PYTHONPATH: paths.repo, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
        windowsHide: true,
        timeout: 60_000,
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
      },
    );
    if (r.error || r.status !== 0) {
      throw new Error(`初始化全局素材库失败：${(r.stderr || r.error?.message || '').trim().slice(-600)}`);
    }
  }
  return paths;
}

// 相对路径拼接（用于记录里的 POSIX 相对路径）
export function within(root, rel) {
  const abs = path.resolve(root, String(rel || ''));
  const r = path.relative(root, abs);
  if (r.startsWith('..') || path.isAbsolute(r)) throw new Error('路径越界');
  return abs;
}
