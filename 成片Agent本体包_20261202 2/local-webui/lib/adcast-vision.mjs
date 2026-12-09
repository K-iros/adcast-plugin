// adcast 视觉自动打标：走 MaaS 的 OpenAI 兼容接口，只负责基础标签，不写库。
import fs from 'node:fs';
import path from 'node:path';
import { BASE_TAG_FIELDS, ensureDir, effectiveAdcast, sha256Text, shortId, stamp } from './adcast-paths.mjs';
import { shrinkForVision } from './adcast-media.mjs';

export class VisionError extends Error {
  constructor(code, message, { status = 502, hint = '' } = {}) {
    super(message);
    this.name = 'VisionError';
    this.code = code;
    this.status = status;
    this.hint = hint;
  }
}

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
};

export function mimeForImage(file) {
  return MIME_BY_EXT[path.extname(String(file || '')).toLowerCase()] || 'image/jpeg';
}

function redact(text, key) {
  let out = String(text ?? '');
  if (key) out = out.split(key).join('***');
  return out.replace(/Bearer\s+[A-Za-z0-9._-]+/giu, 'Bearer ***').slice(0, 600);
}

// 从模型返回里抠出第一个 JSON 对象；容忍 ```json 围栏和前后解释。
export function parseVisionJson(content) {
  let text = String(content ?? '').replace(/^﻿/u, '').trim();
  if (!text) return null;
  if (text.startsWith('```')) {
    text = text.replace(/^```[a-zA-Z0-9_-]*\s*/u, '').replace(/\s*```$/u, '').trim();
  }
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    /* 继续找括号 */
  }
  const first = text.indexOf('{');
  const last = text.lastIndexOf('}');
  if (first < 0 || last <= first) return null;
  try {
    const value = JSON.parse(text.slice(first, last + 1));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

export function extractVisionContent(payload) {
  const message = payload?.choices?.[0]?.message;
  if (!message) return '';
  const content = message.content;
  if (typeof content === 'string' && content.trim()) return content;
  if (Array.isArray(content)) {
    const text = content
      .map((item) => (typeof item === 'string' ? item : String(item?.text || '')))
      .filter(Boolean)
      .join('\n');
    if (text.trim()) return text;
  }
  if (typeof message.reasoning_content === 'string') return message.reasoning_content;
  return '';
}

function cleanLabel(value) {
  return String(value ?? '').replace(/[\r\n\t]/gu, ' ').trim().slice(0, 24);
}

// 只保留目录内 label；未知 label 转为 suggestions，供用户确认后加入标签体系。
export function validateVisionResult(raw, catalog) {
  if (raw && raw.tags && typeof raw.tags === 'object' && !Array.isArray(raw.tags)) {
    raw = { ...raw, ...raw.tags };
  }
  const allowed = catalog?.base || {};
  const tags = {};
  const suggestions = [];
  const seen = new Set();

  const pushSuggestion = (field, label) => {
    const cleanField = String(field || '').trim();
    const cleanValue = cleanLabel(label);
    if (!BASE_TAG_FIELDS.includes(cleanField) || cleanField === 'marks') return;
    if (!cleanValue || cleanValue.length < 1) return;
    if ((allowed[cleanField] || []).includes(cleanValue)) return;
    const key = `${cleanField}:${cleanValue}`;
    if (seen.has(key) || suggestions.length >= 3) return;
    seen.add(key);
    suggestions.push({ field: cleanField, label: cleanValue });
  };

  for (const field of BASE_TAG_FIELDS) {
    if (field === 'marks') {
      const list = Array.isArray(raw?.marks) ? raw.marks : raw?.marks ? [raw.marks] : [];
      const marks = [];
      for (const item of list) {
        const label = cleanLabel(item);
        if (label && (allowed.marks || []).includes(label) && !marks.includes(label)) marks.push(label);
      }
      if (marks.length) tags.marks = marks.slice(0, 3);
      continue;
    }
    const value = cleanLabel(raw?.[field]);
    if (!value) continue;
    if ((allowed[field] || []).includes(value)) tags[field] = value;
    else pushSuggestion(field, value);
  }

  const newTags = Array.isArray(raw?.new_tags) ? raw.new_tags : [];
  for (const item of newTags.slice(0, 4)) {
    if (!item || typeof item !== 'object') continue;
    pushSuggestion(item.field, item.label);
  }

  const confidenceRaw = Number(raw?.confidence);
  const confidence = Number.isFinite(confidenceRaw) ? Math.max(0, Math.min(1, confidenceRaw)) : null;
  return {
    tags,
    suggestions,
    description: String(raw?.description || '').replace(/[\r\n]+/gu, ' ').trim().slice(0, 300),
    confidence,
  };
}

const BACKGROUND_TYPES = ['实景室内', '实景外景', '摄影棚', '纯色背景纸', '渐变无缝布', '影楼布景', '样板间', '其他'];
const STUDIO_BACKGROUND_TYPES = new Set(['摄影棚', '纯色背景纸', '渐变无缝布', '影楼布景', '样板间']);

export function validateSceneContext(raw) {
  const text = (value, max = 300) => String(value ?? '').replace(/[\r\n]+/gu, ' ').trim().slice(0, max);
  const props = Array.isArray(raw?.props)
    ? raw.props.map((item) => text(item, 40)).filter(Boolean).slice(0, 8)
    : [];
  const description = text(raw?.scene_description, 500);
  const backgroundTypeRaw = text(raw?.background_type, 20);
  const backgroundType = BACKGROUND_TYPES.includes(backgroundTypeRaw) ? backgroundTypeRaw : '';
  const studioByType = STUDIO_BACKGROUND_TYPES.has(backgroundType);
  const studioByDescription = (!backgroundType || backgroundType === '其他')
    && /摄影棚|影棚|影楼|背景纸|无缝|渐变|纯色背景|样板间|studio|backdrop/iu.test(description);
  return {
    description,
    backgroundType,
    studioBackdrop: studioByType || studioByDescription,
    palette: text(raw?.palette, 120),
    lighting: text(raw?.lighting, 160),
    props,
    mood: text(raw?.mood, 120),
  };
}

function buildPrompt(catalog) {
  const directory = {};
  for (const field of BASE_TAG_FIELDS) {
    directory[field] = catalog?.base?.[field] || [];
  }
  return [
    '你是口播视频的素材标注助手。只根据这张参考帧里唯一的主要人物判断，输出一个 JSON 对象，不要 Markdown、不要解释。',
    '只能使用下面目录里的中文 label；无法判断的字段给空字符串或空数组；role 只有职业线索明显时才填；marks 最多 3 个。',
    '如果画面特征无法用目录标签表达，把它放进 new_tags（最多 2 条，field 必须是下面已有的字段名，label 用 2-8 个中文字符）；否则 new_tags 给空数组。',
    `允许的字段与标签：${JSON.stringify(directory, null, 1)}`,
    '输出格式：{"gender":"","age_band":"","role":"","body":"","hair":"","face_vibe":"","makeup":"","marks":[],"new_tags":[{"field":"role","label":""}],"description":"一句话描述人物与画面，60 字以内","confidence":0.0}',
  ].join('\n');
}

async function postWithTimeout(url, body, apiKey, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export function createVision(paths) {
  function ready() {
    const cfg = effectiveAdcast(paths);
    return Boolean(cfg.apiKey && cfg.visionUrl);
  }

  async function autoTag({ imagePath, mime, catalog, scratchDir }) {
    const cfg = effectiveAdcast(paths);
    if (!cfg.apiKey || !cfg.visionUrl) {
      throw new VisionError('MISSING_CONFIG', '还没有配置视觉接口的 Key 或 Base URL', {
        status: 400,
        hint: '在 3040「生图设置 → 自动识别」里填写 DashScope Key 和 Base URL',
      });
    }
    let inputPath = String(imagePath || '');
    let inputMime = mime || mimeForImage(inputPath);
    if (!inputPath || !fs.existsSync(inputPath)) {
      throw new VisionError('NOT_FOUND', '要识别的图片不存在', { status: 404 });
    }

    // 尽量缩成小 JPEG；ffmpeg 不可用时小图直接发原图。
    const dir = scratchDir || path.dirname(inputPath);
    ensureDir(dir);
    const small = shrinkForVision(inputPath, path.join(dir, `vision-${stamp()}-${shortId()}.jpg`), 1024);
    if (small) {
      inputPath = small.path;
      inputMime = small.mime;
    } else {
      const size = fs.statSync(inputPath).size;
      if (size > 4 * 1024 * 1024) {
        throw new VisionError('IMAGE_TOO_LARGE', '图片太大，压缩失败（检查 ffmpeg）', {
          status: 422,
          hint: '安装/修复 ffmpeg，或换一张更小的图片',
        });
      }
    }

    const dataUrl = `data:${inputMime};base64,${fs.readFileSync(inputPath).toString('base64')}`;
    const body = {
      model: cfg.visionModel,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: dataUrl } },
            { type: 'text', text: buildPrompt(catalog) },
          ],
        },
      ],
      temperature: 0.1,
      max_tokens: 800,
    };

    const started = Date.now();
    let response;
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        response = await postWithTimeout(cfg.visionUrl, body, cfg.apiKey, 60_000);
        if (response.ok) break;
        if (![429, 500, 502, 503, 504].includes(response.status)) break;
        lastError = new Error(`HTTP ${response.status}`);
      } catch (error) {
        lastError = error;
        if (error?.name !== 'AbortError') {
          /* 网络错误也重试一次 */
        }
      }
      if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 1200));
    }
    if (!response) {
      if (lastError?.name === 'AbortError') {
        throw new VisionError('TIMEOUT', '视觉模型请求超时（60s）', { status: 504 });
      }
      throw new VisionError('PROVIDER_ERROR', `视觉模型连接失败：${redact(lastError?.message || '', cfg.apiKey)}`, {
        status: 502,
      });
    }
    if (!response.ok) {
      let detail = '';
      try {
        detail = await response.text();
      } catch {
        /* ignore */
      }
      throw new VisionError('PROVIDER_ERROR', `视觉模型返回 HTTP ${response.status}：${redact(detail, cfg.apiKey)}`, {
        status: response.status === 429 ? 429 : 502,
        hint: response.status === 401 ? '检查 DashScope Key 是否同时适用于 /compatible-mode/v1' : '',
      });
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new VisionError('BAD_RESPONSE', '视觉模型没有返回 JSON 响应', { status: 502 });
    }
    const content = extractVisionContent(payload);
    const raw = parseVisionJson(content);
    if (!raw) {
      throw new VisionError('BAD_RESPONSE', '视觉模型没有返回可解析的标签 JSON', { status: 502 });
    }
    const checked = validateVisionResult(raw, catalog);
    return {
      ...checked,
      model: cfg.visionModel,
      usage: payload.usage || null,
      latencyMs: Date.now() - started,
      sha256: sha256Text(content),
    };
  }

  async function describeScene({ imagePath, mime, scratchDir }) {
    const cfg = effectiveAdcast(paths);
    if (!cfg.apiKey || !cfg.visionUrl) {
      throw new VisionError('MISSING_CONFIG', '还没有配置视觉接口的 Key 或 Base URL', {
        status: 400,
        hint: '在 3040「生图设置 → 自动识别」里填写 DashScope Key 和 Base URL',
      });
    }
    let inputPath = String(imagePath || '');
    let inputMime = mime || mimeForImage(inputPath);
    if (!inputPath || !fs.existsSync(inputPath)) throw new VisionError('NOT_FOUND', '参考图不存在', { status: 404 });
    const dir = scratchDir || path.dirname(inputPath);
    ensureDir(dir);
    const small = shrinkForVision(inputPath, path.join(dir, `scene-${stamp()}-${shortId()}.jpg`), 1024);
    if (small) {
      inputPath = small.path;
      inputMime = small.mime;
    } else if (fs.statSync(inputPath).size > 4 * 1024 * 1024) {
      throw new VisionError('IMAGE_TOO_LARGE', '参考图太大，压缩失败（检查 ffmpeg）', { status: 422 });
    }
    const prompt = [
      '你是口播视频的场景美术描述助手。只看这张参考图的背景，不要描述人物的长相、身份、服装。',
      '输出一个 JSON 对象，不要 Markdown、不要解释：',
      '{"scene_description":"环境、空间布局、陈设、材质、地面/墙面等，300字以内","background_type":"实景室内|实景外景|摄影棚|纯色背景纸|渐变无缝布|影楼布景|样板间|其他","palette":"主色调与冷暖","lighting":"光线方向、色温、明暗","props":["主要道具"],"mood":"氛围"}',
      'background_type 要如实判断：摄影棚、影楼、纯色背景纸、渐变无缝布、样板间必须如实标注，不要美化成生活场景；只有真实生活/工作空间才标“实景”。',
      '不要编造画面里没有的主体；文字、水印不是场景元素，不要描述。',
    ].join('\n');
    const body = {
      model: cfg.visionModel,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: `data:${inputMime};base64,${fs.readFileSync(inputPath).toString('base64')}` } },
            { type: 'text', text: prompt },
          ],
        },
      ],
      temperature: 0.1,
      max_tokens: 700,
    };
    const started = Date.now();
    let response;
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        response = await postWithTimeout(cfg.visionUrl, body, cfg.apiKey, 60_000);
        if (response.ok) break;
        if (![429, 500, 502, 503, 504].includes(response.status)) break;
        lastError = new Error(`HTTP ${response.status}`);
      } catch (error) {
        lastError = error;
      }
      if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 1200));
    }
    if (!response) {
      throw new VisionError(
        lastError?.name === 'AbortError' ? 'TIMEOUT' : 'PROVIDER_ERROR',
        lastError?.name === 'AbortError' ? '视觉模型请求超时（60s）' : `视觉模型连接失败：${redact(lastError?.message || '', cfg.apiKey)}`,
        { status: lastError?.name === 'AbortError' ? 504 : 502 },
      );
    }
    if (!response.ok) {
      let detail = '';
      try {
        detail = await response.text();
      } catch {
        /* ignore */
      }
      throw new VisionError('PROVIDER_ERROR', `视觉模型返回 HTTP ${response.status}：${redact(detail, cfg.apiKey)}`, {
        status: response.status === 429 ? 429 : 502,
      });
    }
    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new VisionError('BAD_RESPONSE', '视觉模型没有返回 JSON 响应', { status: 502 });
    }
    const raw = parseVisionJson(extractVisionContent(payload));
    if (!raw) throw new VisionError('BAD_RESPONSE', '视觉模型没有返回场景 JSON', { status: 502 });
    return {
      ...validateSceneContext(raw),
      model: cfg.visionModel,
      usage: payload.usage || null,
      latencyMs: Date.now() - started,
    };
  }

  return { ready, autoTag, describeScene, effective: () => effectiveAdcast(paths) };
}
