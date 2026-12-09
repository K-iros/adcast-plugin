// adcast 工作台 API：3040 可写、3050 只读；会话/库/上传/生图/入库。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import {
  ALLOWED_SCENE_SIZES,
  ALLOWED_SIZES,
  BASE_TAG_FIELDS,
  DEFAULT_IMAGE_SIZE,
  DEFAULT_SCENE_SIZE,
  FIT_TAG_FIELDS,
  REQUIRED_TAG_FIELDS,
  SKILL_NAMES,
  createAdcastPaths,
  detectCapabilities,
  effectiveAdcast,
  ensureDir,
  initAdcastPaths,
  publicAdcastConfig,
  readPreferences,
  saveAdcastSettings,
  sha256File,
  shortId,
  stamp,
  within,
  writePreferences,
} from './adcast-paths.mjs';
import { createAdcastCli } from './adcast-cli.mjs';
import { createAdcastStore, DEFAULT_VIDEO_SPEECH } from './adcast-store.mjs';
import {
  createAdcastDirector,
  normalizeCompositeFraming,
  normalizeImageMode,
  normalizeVideoSceneMode,
  normalizeVideoShootStyle,
  normalizeVideoShootStyleCustom,
  validateFit,
} from './adcast-director.mjs';
import { createAudioClient } from './adcast-audio.mjs';
import { speechMatchesSession, speechView } from './adcast-speech.mjs';
import { recallReferences, expectedTagsView } from './adcast-recall.mjs';
import { refKind, refId, recommendationReason } from './adcast-reference.mjs';
import { createDigitalHumanService } from './adcast-dh-api.mjs';
import {
  IMAGE_MAX_BYTES,
  SESSION_UPLOAD_BYTES,
  SESSION_UPLOAD_MAX,
  VIDEO_MAX_BYTES,
  extractFrameAsync,
  kindForName,
  probeAsync,
  removeFileQuiet,
  saveUpload,
  sniff,
} from './adcast-media.mjs';
import { createAdcastPipeline } from './adcast-pipeline.mjs';
import { createVision, mimeForImage } from './adcast-vision.mjs';
import { createTagService } from './adcast-tags.mjs';
import { downloadToFile } from './adcast-fetch.mjs';
import { parseLinks } from './adcast-csv.mjs';

const SESSION_ID_RE = /^[0-9]{8}-[0-9]{6}-[0-9]{3}-[0-9a-f]{4}$/;

function sender(helpers) {
  return helpers;
}

function tagsView(baseTags) {
  const out = {};
  for (const [field, value] of Object.entries(baseTags || {})) {
    if (field === 'marks') {
      const list = (Array.isArray(value) ? value : [value]).map((item) => item?.label || item?.tag_id || item).filter(Boolean);
      if (list.length) out[field] = list;
    } else if (value && typeof value === 'object') {
      const label = value.label || value.tag_id;
      if (label) out[field] = label;
    } else if (value) {
      out[field] = String(value);
    }
  }
  return out;
}

function libraryItem(decorate, item) {
  const id = item.id;
  const kind = item.kind;
  return {
    ...item,
    tags: tagsView(item.base_tags),
    imageUrl: item.imageAvailable ? decorate.libraryImageUrl(kind, id) : '',
    sourceUrl: kind === 'material' && item.source_kind === 'video' ? decorate.librarySourceUrl(id) : '',
  };
}

export async function createAdcastService({ filmRoot, dataDir, adcastFile, helpers, vision: visionOverride = null, cli: cliOverride = null }) {
  const { HttpError, sendJson, readJsonBody, safeSeg, resolveInside, serveRaw, broadcast } = helpers;
  const paths = createAdcastPaths({ filmRoot, dataDir, adcastFile });
  const store = createAdcastStore(paths);
  const cli = cliOverride || createAdcastCli(paths);
  const director = createAdcastDirector(paths);
  const vision = visionOverride || createVision(paths);
  const tagService = createTagService({ paths, cli });
  const audio = createAudioClient(paths);
  const frameJobs = new Map();
  const pipeline = createAdcastPipeline({
    paths,
    store,
    cli,
    audioClient: audio,
    notify: (event, data) => broadcast(event, data),
    serializeSession: (session) => publicSession(session),
  });
  const dh = createDigitalHumanService({
    paths,
    store,
    director,
    cli,
    helpers,
    notify: (event, data) => broadcast(event, data),
  });

  function writeGuard(method, role) {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && role !== 'console') {
      throw new HttpError(403, '资源面板（3050）只读；请在任务台（3040）操作。');
    }
  }

  function decorate() {
    return {
      libraryImageUrl: (kind, id) => `/api/adcast/library/${kind === 'material' ? 'materials' : 'characters'}/${id}/${kind === 'material' ? 'image' : 'images/0'}`,
      librarySourceUrl: (id) => `/api/adcast/library/materials/${id}/source`,
    };
  }

  function decorateUpload(session, upload) {
    const base = `/api/adcast/sessions/${session.id}/uploads/${upload.uploadId}/file`;
    const selected = upload.selectedFrameRel
      ? `/api/adcast/sessions/${session.id}/file?path=${encodeURIComponent(upload.selectedFrameRel)}${upload.selectedFrameAt ? `&v=${encodeURIComponent(upload.selectedFrameAt)}` : ''}`
      : '';
    return {
      ...upload,
      url: base,
      frames: (upload.frames || []).map((frame) => ({
        ...frame,
        url: `${base}?t=${encodeURIComponent(frame.timestampSec)}`,
      })),
      selectedFrameUrl: selected,
    };
  }

  function canonicalFrameTime(timestampSec, duration) {
    const total = Number(duration);
    const max = Number.isFinite(total) && total > 0 ? Math.max(0, total - 0.05) : 0;
    const value = Number(timestampSec);
    const clamped = Math.max(0, Math.min(max, Number.isFinite(value) ? value : 0));
    return Number(clamped.toFixed(2));
  }

  // 同一 upload 的截帧串行，避免滑轨快速松手时多个 ffmpeg 同时覆盖 selected.jpg。
  async function ensureVideoFrame(session, upload, timestampSec, { force = false } = {}) {
    if (!upload || upload.kind !== 'video') throw new HttpError(400, '只有视频需要选帧');
    const jobKey = `${session.id}:${upload.uploadId}`;
    const previous = frameJobs.get(jobKey) || Promise.resolve();
    const job = previous.catch(() => {}).then(async () => {
      const dir = store.dirOf(session.id);
      const duration = Number(upload.media?.durationSeconds || 0);
      const t = canonicalFrameTime(timestampSec, duration);
      const rel = `frames/${upload.uploadId}-selected.jpg`;
      const abs = resolveInside(dir, rel);
      if (
        !force
        && upload.selectedFrameRel === rel
        && Number(upload.selectedTimestampSec) === t
        && fs.existsSync(abs)
      ) {
        return { timestampSec: t, key: t.toFixed(2), rel, abs, cached: true };
      }
      const src = resolveInside(dir, upload.rel);
      if (!fs.existsSync(src)) throw new HttpError(404, '上传文件已被清理');
      ensureDir(path.dirname(abs));
      const tmp = `${abs}.tmp-${shortId()}.jpg`;
      const frame = await extractFrameAsync(src, tmp, t);
      if (!frame) {
        removeFileQuiet(tmp);
        throw new HttpError(422, '截帧失败，请换一个时间点或检查 ffmpeg');
      }
      try {
        fs.renameSync(tmp, abs);
      } catch {
        fs.copyFileSync(tmp, abs);
        removeFileQuiet(tmp);
      }
      upload.selectedTimestampSec = t;
      upload.selectedFrameRel = rel;
      upload.selectedFrameAt = new Date().toISOString();
      store.save(session);
      store.atomicWriteJson(path.join(dir, 'input.json'), session.input);
      return { timestampSec: t, key: t.toFixed(2), rel, abs, cached: false };
    });
    frameJobs.set(jobKey, job);
    job.finally(() => {
      if (frameJobs.get(jobKey) === job) frameJobs.delete(jobKey);
    }).catch(() => {});
    return job;
  }

  async function tagUploadFrame(session, upload, frame, { force = false } = {}) {
    const cfg = effectiveAdcast(paths);
    const ready = vision.ready();
    if (!cfg.visionEnabled || !ready) {
      return { autoTag: null, cached: false, vision: { enabled: cfg.visionEnabled, ready } };
    }
    const key = frame.key || Number(frame.timestampSec).toFixed(2);
    const cached = upload.autoTags?.[key];
    if (cached && !force) {
      return { autoTag: cached, cached: true, vision: { enabled: true, ready: true } };
    }
    const catalog = cli.getCatalog();
    const result = await vision.autoTag({
      imagePath: frame.abs,
      mime: 'image/jpeg',
      catalog,
      scratchDir: path.join(store.dirOf(session.id), 'frames'),
    });
    const checked = director.validateBaseTags(result.tags, catalog);
    const suggestions = (result.suggestions || [])
      .filter((item) => !(catalog.base?.[item.field] || []).includes(item.label))
      .slice(0, 3);
    const autoTag = {
      frameKey: key,
      timestampSec: frame.timestampSec,
      tags: checked.tags,
      missing: checked.missing,
      warnings: checked.warnings,
      suggestions,
      description: result.description || '',
      confidence: result.confidence,
      model: result.model,
      usage: result.usage || null,
      latencyMs: result.latencyMs,
      at: new Date().toISOString(),
    };
    upload.autoTags = { ...(upload.autoTags || {}), [key]: autoTag };
    upload.autoTag = autoTag;
    store.save(session);
    store.atomicWriteJson(path.join(store.dirOf(session.id), 'input.json'), session.input);
    return { autoTag, cached: false, vision: { enabled: true, ready: true } };
  }

  // 视频素材必须已有口播帧；recordImageRel 对无帧视频会回退到 mp4。
  function usableReferenceRel(kind, record) {
    if (!record) return '';
    if (kind === 'material' && record.kind === 'video' && !record.frame?.path) return '';
    return store.recordImageRel(record, kind);
  }

  function publicSession(session) {
    const deco = decorate();
    const copy = JSON.parse(JSON.stringify(session || {}));
    for (const attempt of [
      ...(copy.generation?.attempts || []),
      ...(copy.sceneGeneration?.attempts || []),
      ...(copy.video?.attempts || []),
    ]) {
      if (attempt.asset) {
        delete attempt.asset.localPath;
        delete attempt.asset.remoteUrl;
        if (!attempt.assetUrl && attempt.asset.rel) {
          attempt.assetUrl = `/api/adcast/sessions/${copy.id}/file?path=${encodeURIComponent(attempt.asset.rel)}`;
        }
      }
    }
    if (copy.video) {
      const speechViewData = speechView(copy, copy.video.settings || {});
      Object.assign(copy.video, speechViewData);
      const speech = copy.video.speech || {};
      const asset = speech.asset || null;
      const fileUrl = (rel) => (rel ? `/api/adcast/sessions/${copy.id}/file?path=${encodeURIComponent(rel)}` : '');
      copy.video.speech = {
        status: speech.status || 'idle',
        audioId: speech.audioId || null,
        stale: Boolean(speechViewData.speechStale),
        durationSeconds: asset?.durationSeconds || null,
        referenceDurationSeconds: asset?.referenceDurationSeconds || null,
        truncated: Boolean(asset?.truncated),
        padded: Boolean(asset?.padded),
        assetUrl: fileUrl(asset?.rel),
        referenceUrl: fileUrl(asset?.referenceRel || asset?.rel),
        error: speech.error || null,
        warnings: Array.isArray(speech.warnings) ? speech.warnings.slice(0, 5) : [],
        startedAt: speech.startedAt || null,
        finishedAt: speech.finishedAt || null,
      };
    }
    if (copy.reference && refId(copy.reference)) {
      const kind = refKind(copy.reference);
      const id = refId(copy.reference);
      copy.reference.kind = kind;
      copy.reference.id = id;
      copy.reference.imageUrl = deco.libraryImageUrl(kind, id);
      copy.reference.tags = tagsView(copy.reference.snapshot?.base_tags);
    }
    if (copy.recommendation?.cards) {
      copy.recommendation.cards = copy.recommendation.cards.map((card) => {
        const cardId = String(card.id || card.material_id || '');
        const cardKind = card.kind === 'character' || /^CH\d{4,}$/.test(cardId) ? 'character' : 'material';
        return { ...card, id: cardId, kind: cardKind };
      });
    }
    if (copy.input?.uploads) {
      copy.input.uploads = copy.input.uploads.map((upload) => decorateUpload(copy, upload));
    }
    return copy;
  }

  function uploadView(session, upload) {
    return decorateUpload(session, upload);
  }

  // raw 上传与远程下载共用：探测媒体、写入 session.input.uploads；视频帧改为滑轨按需截取。
  async function registerUpload(session, { dest, originalName, kind, saved, sourceUrl = '' }) {
    const uploadId = `${stamp()}-${shortId()}`;
    const ext = path.extname(dest).toLowerCase() || (kind === 'video' ? '.mp4' : '.jpg');
    const media = kind === 'video' ? await probeAsync(dest) : null;
    if (kind === 'video' && !media) {
      removeFileQuiet(dest);
      throw new HttpError(422, '读不了这个视频（ffprobe 失败）');
    }
    // 视频不再自动抽 8 帧；前端滑轨松手时按精确时间点截取单帧。
    const upload = {
      uploadId,
      originalName: String(originalName || 'download').slice(0, 160),
      kind,
      ext,
      bytes: Number(saved?.bytes || fs.statSync(dest).size),
      sha256: saved?.sha256 || '',
      rel: path.relative(store.dirOf(session.id), dest).replace(/\\/g, '/'),
      media,
      frames: [],
      uploadedAt: new Date().toISOString(),
    };
    if (sourceUrl) upload.sourceUrl = String(sourceUrl).slice(0, 500);
    session.input.uploads = [...(session.input.uploads || []), upload];
    store.save(session);
    store.atomicWriteJson(path.join(store.dirOf(session.id), 'input.json'), session.input);
    return upload;
  }

  function materialView(record) {
    return libraryItem(decorate(), store.publicRecord(record, 'material'));
  }

  function characterView(record) {
    return libraryItem(decorate(), store.publicRecord(record, 'character'));
  }

  function resetSceneVideo(session) {
    const keepSpeechReference = session.video?.settings?.useSpeechReference === true;
    const keepSceneMode = normalizeVideoSceneMode(session.video?.settings?.sceneMode);
    const keepShootStyle = normalizeVideoShootStyle(session.video?.settings?.shootStyle);
    const keepShootStyleCustom = normalizeVideoShootStyleCustom(session.video?.settings?.shootStyleCustom);
    const rawVideoModel = String(session.video?.settings?.videoModel || '').trim();
    const keepVideoModel = /^[A-Za-z0-9._:/-]{1,80}$/u.test(rawVideoModel) ? rawVideoModel : '';
    session.scenePrompt = {
      draft: '',
      final: '',
      size: DEFAULT_SCENE_SIZE,
      stale: true,
      source: '',
      rationale: '',
      history: [],
      validation: { ok: false, missing: [] },
    };
    session.sceneGeneration = { activeAttemptId: null, selectedSceneAttemptId: null, attempts: [] };
    session.video = {
      prompt: { draft: '', final: '', stale: true, source: '', validation: { ok: false, missing: [] }, history: [] },
      settings: {
        duration: 10,
        ratio: '16:9',
        resolution: '720P',
        audio: true,
        useSpeechReference: keepSpeechReference,
        sceneMode: keepSceneMode,
        shootStyle: keepShootStyle,
        shootStyleCustom: keepShootStyleCustom,
        videoModel: keepVideoModel,
      },
      assets: { characterAttemptId: null, sceneAttemptId: null, compositeAttemptId: null, imageMode: null, confirmed: false },
      speech: { ...DEFAULT_VIDEO_SPEECH },
      attempts: [],
      activeAttemptId: null,
      selectedAttemptId: null,
      lastError: null,
    };
    if (session.reference) session.reference.sceneContext = null;
  }

  function blankImagePrompt(mode, framing) {
    return {
      draft: '',
      final: '',
      size: mode === 'single' ? DEFAULT_SCENE_SIZE : DEFAULT_IMAGE_SIZE,
      stale: true,
      source: '',
      rationale: '',
      history: [],
      validation: { ok: false, missing: [] },
      imageMode: mode,
      compositeFraming: framing,
    };
  }

  function clearImagePipeline(session, mode, framing) {
    const sceneContext = session.reference?.sceneContext || null;
    const previousSettings = session.video?.settings ? { ...session.video.settings } : null;
    resetSceneVideo(session);
    session.prompt = blankImagePrompt(mode, framing);
    session.scenePrompt = {
      draft: '',
      final: '',
      size: DEFAULT_SCENE_SIZE,
      stale: true,
      source: '',
      rationale: '',
      history: [],
      validation: { ok: false, missing: [] },
    };
    session.generation = { activeAttemptId: null, selectedAttemptId: null, attempts: [] };
    if (previousSettings) session.video.settings = { ...session.video.settings, ...previousSettings };
    session.video.assets = {
      characterAttemptId: null,
      sceneAttemptId: null,
      compositeAttemptId: null,
      imageMode: null,
      confirmed: false,
    };
    session.commit = {
      characterId: null,
      deduped: false,
      materialId: null,
      materialDeduped: false,
      materialArchived: false,
      imageMode: mode,
      compositeFraming: framing,
      pending: null,
      committedAt: null,
    };
    session.workspace = { preparedKey: null, materialId: null, characterId: null, runId: null };
    session.imageMode = mode;
    session.compositeFraming = framing;
    if (session.reference) session.reference.sceneContext = sceneContext;
    session.state = session.reference ? 'reference_ready' : session.brief?.parsed ? 'analyzed' : 'draft';
    session.step = session.reference ? 3 : session.brief?.parsed ? 2 : 1;
    session.lastError = null;
  }

  // 输入框允许自由填写；入库/保存本次标签前把未知 label 批量写进 tags.yaml。
  async function ensureKnownTags(rawTags, rawFit, catalog) {
    const missing = [];
    const seen = new Set();
    const add = (field, value) => {
      const label = String(value || '').trim();
      if (!label) return;
      const allowed = BASE_TAG_FIELDS.includes(field) ? catalog.base?.[field] || [] : catalog.fit?.[field] || [];
      if (allowed.includes(label)) return;
      const key = `${field}:${label}`;
      if (seen.has(key)) return;
      seen.add(key);
      missing.push({ field, label });
    };
    for (const field of BASE_TAG_FIELDS) {
      if (field === 'marks') continue;
      add(field, rawTags?.[field]);
    }
    const marks = rawTags?.marks;
    for (const item of Array.isArray(marks) ? marks : marks ? [marks] : []) add('marks', item);
    for (const field of FIT_TAG_FIELDS) add(field, rawFit?.[field]);
    if (!missing.length) return { catalog, newTags: [] };
    if (missing.length > 6) throw new HttpError(400, '一次最多新增 6 个标签');
    const result = await tagService.addMany(missing);
    broadcast('adcast.library', { kind: 'catalog', id: null, op: 'tag-added' });
    return { catalog: result.catalog, newTags: result.added };
  }

  async function handle(req, res, url, pathname, role) {
    if (!pathname.startsWith('/api/adcast/')) return false;
    const method = req.method;
    writeGuard(method, role);

    if (pathname === '/api/adcast/digital-humans' || pathname.startsWith('/api/adcast/digital-humans/')) {
      if (await dh.handle(req, res, url, pathname, role)) return true;
    }

    // ---------------------------------------------------------- 配置 / skill / 偏好
    if (pathname === '/api/adcast/config' && method === 'GET') {
      sendJson(res, 200, publicAdcastConfig(paths, detectCapabilities(paths)));
      return true;
    }
    if (pathname === '/api/adcast/config' && method === 'POST') {
      const body = await readJsonBody(req);
      saveAdcastSettings(paths, body);
      sendJson(res, 200, publicAdcastConfig(paths, detectCapabilities(paths, { force: true })));
      return true;
    }

    if (pathname === '/api/adcast/skills' && method === 'GET') {
      const skills = director.loadSkills().map(({ text, body, ...rest }) => rest);
      sendJson(res, 200, { skills });
      return true;
    }
    const skillMatch = pathname.match(/^\/api\/adcast\/skills\/([A-Za-z0-9-]+)$/);
    if (skillMatch && method === 'GET') {
      const name = skillMatch[1];
      if (!SKILL_NAMES.includes(name)) throw new HttpError(404, '未知 skill');
      const file = path.join(paths.pluginDir, name, 'SKILL.md');
      sendJson(res, 200, { name, text: fs.readFileSync(file, 'utf8') });
      return true;
    }

    if (pathname === '/api/adcast/preferences' && method === 'GET') {
      sendJson(res, 200, readPreferences(paths));
      return true;
    }
    if (pathname === '/api/adcast/preferences' && method === 'PUT') {
      const body = await readJsonBody(req);
      sendJson(res, 200, writePreferences(paths, String(body.text || '')));
      return true;
    }

    if (pathname === '/api/adcast/library/catalog' && method === 'GET') {
      const catalog = cli.getCatalog();
      sendJson(res, 200, {
        base: catalog.base,
        fit: catalog.fit,
        fitTagIds: catalog.fitTagIds || {},
        required: REQUIRED_TAG_FIELDS,
        multi: { marks: 3 },
        fields: BASE_TAG_FIELDS,
        fitFields: FIT_TAG_FIELDS,
        custom: tagService.customIndex(catalog),
        version: tagService.version(),
      });
      return true;
    }
    if (pathname === '/api/adcast/library/catalog/tags' && method === 'POST') {
      const body = await readJsonBody(req);
      const result = await tagService.add(body);
      broadcast('adcast.library', { kind: 'catalog', id: null, op: result.added ? 'tag-added' : 'tag-exists' });
      sendJson(res, 200, { ...result, custom: tagService.customIndex(result.catalog), version: tagService.version() });
      return true;
    }
    if (pathname === '/api/adcast/csv/parse' && method === 'POST') {
      const body = await readJsonBody(req);
      const text = String(body.text || '');
      if (!text.trim()) throw new HttpError(400, 'CSV 内容是空的');
      sendJson(res, 200, parseLinks(text));
      return true;
    }

    // ---------------------------------------------------------- 全局库
    if (pathname === '/api/adcast/library/materials' && method === 'GET') {
      const result = store.listLibrary('material', {
        status: url.searchParams.get('status') || 'active',
        query: url.searchParams.get('query') || '',
        gender: url.searchParams.get('gender') || '',
        age_band: url.searchParams.get('age_band') || '',
        role: url.searchParams.get('role') || '',
        limit: url.searchParams.get('limit'),
        offset: url.searchParams.get('offset'),
      });
      sendJson(res, 200, { ...result, items: result.items.map((item) => libraryItem(decorate(), item)) });
      return true;
    }
    const materialMatch = pathname.match(/^\/api\/adcast\/library\/materials\/(M\d{4,})(?:\/(image|source))?$/);
    if (materialMatch && method === 'GET') {
      const [, id, variant] = materialMatch;
      if (variant === 'image') {
        await serveRaw(req, res, store.imageAbs('material', id, 'image'));
        return true;
      }
      if (variant === 'source') {
        await serveRaw(req, res, store.imageAbs('material', id, 'source'));
        return true;
      }
      const { record } = store.getRecord('material', id);
      sendJson(res, 200, {
        ...materialView(record),
        base_tags: record.base_tags || {},
        fit: record.fit || {},
        notes: record.notes || '',
      });
      return true;
    }

    if (pathname === '/api/adcast/library/characters' && method === 'GET') {
      const result = store.listLibrary('character', {
        status: url.searchParams.get('status') || 'active',
        query: url.searchParams.get('query') || '',
        gender: url.searchParams.get('gender') || '',
        age_band: url.searchParams.get('age_band') || '',
        role: url.searchParams.get('role') || '',
        limit: url.searchParams.get('limit'),
        offset: url.searchParams.get('offset'),
      });
      sendJson(res, 200, { ...result, items: result.items.map((item) => libraryItem(decorate(), item)) });
      return true;
    }
    const characterMatch = pathname.match(/^\/api\/adcast\/library\/characters\/(CH\d{4,})(?:\/images\/(\d+))?$/);
    if (characterMatch && method === 'GET') {
      const [, id, index] = characterMatch;
      if (index != null) {
        await serveRaw(req, res, store.imageAbs('character', id, 'ref', Number(index)));
        return true;
      }
      const { record, public: item } = store.getRecord('character', id);
      const prompts = record.prompts || null;
      sendJson(res, 200, {
        ...libraryItem(decorate(), item),
        base_tags: record.base_tags || {},
        fit: record.fit || {},
        identity: record.identity || null,
        rights: record.rights || null,
        prompts,
        imageUrls: (record.reference_images || []).map((_, i) => `/api/adcast/library/characters/${id}/images/${i}`),
      });
      return true;
    }

    if (pathname === '/api/adcast/library/archive' && method === 'POST') {
      const body = await readJsonBody(req);
      const kind = body.kind === 'character' ? 'character' : body.kind === 'material' ? 'material' : null;
      if (!kind) throw new HttpError(400, 'kind 只能是 material / character');
      const id = safeSeg(body.id, 'ID');
      const args = [kind === 'material' ? 'materials' : 'characters', 'archive', '--id', id];
      const payload = cli.ok(cli.runSync(args, { timeout: 60_000 }).payload);
      broadcast('adcast.library', { kind, id, op: 'archived' });
      sendJson(res, 200, payload.data || { id, status: 'archived' });
      return true;
    }

    if (pathname === '/api/adcast/library/importable' && method === 'GET') {
      sendJson(res, 200, { runs: store.importableRuns() });
      return true;
    }
    if (pathname === '/api/adcast/library/import' && method === 'POST') {
      const body = await readJsonBody(req);
      const ws = store.runWorkspace(body.runName);
      const index = store.readJson(path.join(ws, 'library', 'materials', 'index.json'), { entries: [] });
      const entries = (index.entries || []).filter((entry) => entry.status === 'active');
      const added = [];
      const deduped = [];
      const failed = [];
      for (const entry of entries) {
        const record = store.readJson(path.join(ws, 'library', 'materials', `${entry.id}.json`), null);
        if (!record) {
          failed.push({ id: entry.id, error: '记录缺失' });
          continue;
        }
        const rel = store.recordImageRel(record, 'material');
        if (!rel) {
          failed.push({ id: entry.id, error: '没有图片' });
          continue;
        }
        let abs;
        try {
          abs = within(ws, rel);
        } catch {
          failed.push({ id: entry.id, error: '路径越界' });
          continue;
        }
        if (!fs.existsSync(abs)) {
          failed.push({ id: entry.id, error: '图片不存在' });
          continue;
        }
        try {
          const payload = cli.ok(cli.runSync(
            [
              'materials', 'add',
              '--file', abs,
              ...cli.tagArgs(tagsView(record.base_tags)),
              ...cli.fitArgs(record.fit || {}),
              '--name', record.display_name || entry.id,
              '--merge-tags',
            ],
            { timeout: 120_000 },
          ).payload);
          if (payload.data?.deduped) deduped.push(payload.data.material_id);
          else added.push(payload.data.material_id);
        } catch (error) {
          failed.push({ id: entry.id, error: String(error.message || error) });
        }
      }
      broadcast('adcast.library', { kind: 'material', id: null, op: 'import' });
      sendJson(res, 200, { added, deduped, failed });
      return true;
    }

    // ---------------------------------------------------------- 会话集合
    if (pathname === '/api/adcast/sessions' && method === 'GET') {
      sendJson(res, 200, { items: store.list(url.searchParams.get('limit')) });
      return true;
    }
    if (pathname === '/api/adcast/sessions' && method === 'POST') {
      const body = await readJsonBody(req);
      const session = store.create(body);
      broadcast('adcast.session', { id: session.id, state: session.state, step: session.step, revision: session.revision });
      sendJson(res, 201, { session: publicSession(session) });
      return true;
    }

    // ---------------------------------------------------------- 单个会话
    const sessionBase = pathname.match(/^\/api\/adcast\/sessions\/([0-9]{8}-[0-9]{6}-[0-9]{3}-[0-9a-f]{4})(?:\/(.+))?$/);
    if (sessionBase) {
      const [, id, rest] = sessionBase;
      const session = store.get(id);

      if (!rest && method === 'GET') {
        sendJson(res, 200, publicSession(session));
        return true;
      }
      if (!rest && method === 'DELETE') {
        if (pipeline.isBusy(id)) throw new HttpError(409, '会话还有操作在跑，不能删除');
        await fsp.rm(store.dirOf(id), { recursive: true, force: true });
        sendJson(res, 200, { deleted: true, id });
        return true;
      }
      if (rest === 'input' && method === 'PATCH') {
        const body = await readJsonBody(req);
        if (['generating', 'committing'].includes(session.state)) throw new HttpError(409, '生成/入库中不能改输入');
        const next = { ...session.input };
        for (const key of ['briefText', 'audience', 'platform', 'contentForm', 'notes']) {
          if (typeof body[key] === 'string') next[key] = body[key].trim();
        }
        if (body.product && typeof body.product === 'object') next.product = body.product;
        session.input = next;
        if (body.reset) {
          session.reference = null;
          session.recommendation = null;
          session.prompt = {
            draft: '', final: '', stale: true, history: [],
            validation: { ok: false, hasHalfBody: false, hasThreeView: false, missing: [] },
          };
          resetSceneVideo(session);
          session.generation.selectedAttemptId = null;
          session.commit = { characterId: null, deduped: false, materialId: null, materialDeduped: false, materialArchived: false, pending: null, committedAt: null };
          session.state = 'draft';
          session.lastError = null;
        } else if (session.state === 'analyzed') {
          session.brief.stale = true;
        }
        store.save(session);
        store.atomicWriteJson(path.join(store.dirOf(id), 'input.json'), session.input);
        sendJson(res, 200, publicSession(session));
        return true;
      }

      if (rest === 'brief' && method === 'POST') {
        if (['generating', 'committing'].includes(session.state)) throw new HttpError(409, '生成/入库中不能重新解析');
        const skills = director.loadSkills();
        if (skills.length !== SKILL_NAMES.length) throw new HttpError(503, '插件 skill 不完整，检查 plugins/adcast');
        const catalog = cli.getCatalog();
        const preference = director.readPreference(paths);
        director.copySkillsToSession(session, skills);
        broadcast('adcast.session', { id, state: 'analyzing', step: 2, revision: session.revision });
        const result = await director.parseBrief({ session, skills, catalog, preference });
        session.brief = { parsed: result.parsed, warnings: result.warnings, stale: false, complete: result.complete, at: new Date().toISOString() };
        session.skills = {
          readAt: new Date().toISOString(),
          items: skills.map(({ text, body, ...rest }) => rest),
        };
        session.preference = {
          included: preference.included,
          sha256: preference.sha256,
          bytes: preference.bytes,
        };
        session.reference = null;
        session.recommendation = null;
        session.prompt = {
          draft: '', final: '', stale: true, history: [],
          validation: { ok: false, hasHalfBody: false, hasThreeView: false, missing: [] },
        };
        resetSceneVideo(session);
        session.generation.selectedAttemptId = null;
        session.state = 'analyzed';
        session.lastError = null;
        store.save(session);
        broadcast('adcast.session', { id, state: session.state, step: session.step, revision: session.revision });
        sendJson(res, 200, {
          brief: session.brief,
          skills: session.skills,
          preference: session.preference,
          warnings: result.warnings,
          complete: result.complete,
          session: publicSession(session),
        });
        return true;
      }

      if (rest === 'recommend-reference' && method === 'POST') {
        if (!session.brief?.parsed) throw new HttpError(409, '先解析 brief');
        if (['generating', 'committing'].includes(session.state)) throw new HttpError(409, '生成/入库中不能重新推荐');

        const catalog = cli.getCatalog();
        const materials = store.activeMaterials();
        const characters = store.activeCharacters();
        const entries = [];
        const skipped = { noImage: 0, inactive: 0, missing: 0 };
        for (const [libraryKind, list] of [['material', materials], ['character', characters]]) {
          for (const indexed of list) {
            try {
              const { record, public: item } = store.getRecord(libraryKind, indexed.id);
              if (record.status !== 'active') {
                skipped.inactive += 1;
                continue;
              }
              const rel = usableReferenceRel(libraryKind, record);
              if (!rel) {
                skipped.noImage += 1;
                continue;
              }
              try {
                if (!fs.existsSync(within(paths.globalWs, rel))) {
                  skipped.noImage += 1;
                  continue;
                }
              } catch {
                skipped.noImage += 1;
                continue;
              }
              entries.push(item);
            } catch {
              skipped.missing += 1;
            }
          }
        }

        const recalled = recallReferences({
          entries,
          brief: session.brief.parsed,
          fitTagIds: catalog.fitTagIds || {},
          limit: 10,
          libraryCount: materials.length + characters.length,
        });
        const cards = recalled.items.map((item, index) => ({
          ...libraryItem(decorate(), item),
          kind: item.kind,
          id: item.id,
          score: item.score,
          matched: item.matched,
          reason: item.reason,
          primary: index === 0,
          rank: index + 1,
        }));
        const warnings = [...recalled.warnings];
        if (skipped.noImage) warnings.push(`${skipped.noImage} 条素材/角色没有可用图片，已跳过。`);
        if (skipped.missing) warnings.push(`${skipped.missing} 条记录读取失败，已跳过。`);
        if (session.brief.parsed.fit && Object.keys(session.brief.parsed.fit).length && !Object.keys(catalog.fitTagIds || {}).length) {
          warnings.push('fit 标签映射不可用，已只按基础标签/关键词召回。');
        }
        const result = {
          source: 'rules',
          expectedTags: expectedTagsView(session.brief.parsed),
          cards,
          candidates: {
            count: cards.length,
            total: entries.length,
            skippedNoImage: skipped.noImage,
            skippedInactive: skipped.inactive,
            skippedMissing: skipped.missing,
            skippedDuplicates: recalled.skippedDuplicates,
          },
          libraryCount: { materials: materials.length, characters: characters.length },
          warnings,
        };
        session.recommendation = { ...result, at: new Date().toISOString() };
        store.save(session);
        sendJson(res, 200, { ...result, at: session.recommendation.at });
        return true;
      }

      if (rest === 'reference' && method === 'DELETE') {
        if (['generating', 'committing', 'committed'].includes(session.state)) {
          throw new HttpError(409, session.state === 'committed' ? '已入库，不能清除参考' : '当前不能清除参考');
        }
        session.reference = null;
        session.prompt = {
          draft: '', final: '', stale: true, history: [],
          validation: { ok: false, hasHalfBody: false, hasThreeView: false, missing: [] },
        };
        resetSceneVideo(session);
        session.generation.selectedAttemptId = null;
        session.workspace = { preparedKey: null, materialId: null, characterId: null, runId: null };
        session.state = session.brief?.parsed ? 'analyzed' : 'draft';
        store.save(session);
        broadcast('adcast.session', { id, state: session.state, step: session.step, revision: session.revision });
        sendJson(res, 200, publicSession(session));
        return true;
      }

      if (rest === 'reference' && method === 'POST') {
        const body = await readJsonBody(req);
        const rawId = body.id || body.characterId || body.materialId;
        const id = safeSeg(rawId, '参考 ID');
        const explicitKind = body.kind === 'character' || body.kind === 'material' ? body.kind : '';
        const kind = explicitKind || (/^CH\d{4,}$/.test(id) ? 'character' : 'material');
        const idRe = kind === 'character' ? /^CH\d{4,}$/ : /^M\d{4,}$/;
        if (!idRe.test(id)) throw new HttpError(400, `${kind === 'character' ? '角色' : '素材'} ID 不合法`);
        const { record } = store.getRecord(kind, id);
        if (record.status !== 'active') throw new HttpError(409, kind === 'character' ? '这个角色已归档' : '这条素材已归档');
        const rel = usableReferenceRel(kind, record);
        if (!rel) throw new HttpError(400, kind === 'character' ? '这个角色没有可用的封面图' : '这条素材没有可用的参考图');
        let fileExists = false;
        try {
          fileExists = fs.existsSync(within(paths.globalWs, rel));
        } catch {
          fileExists = false;
        }
        if (!fileExists) throw new HttpError(400, kind === 'character' ? '这个角色的封面图文件不存在' : '这条素材的参考图文件不存在');
        const catalog = cli.getCatalog();
        let overrideTags = null;
        if (body.tagsOverride) {
          const check = director.validateBaseTags(body.tagsOverride, catalog);
          if (!check.complete) throw new HttpError(400, `标签缺少：${check.missing.join('、')}`);
          overrideTags = check.tags;
        }
        let overrideFit = null;
        if (body.fitOverride) {
          const check = validateFit(body.fitOverride, catalog);
          overrideFit = check.fit;
        }
        if (['generating', 'committing', 'committed'].includes(session.state)) {
          throw new HttpError(409, session.state === 'committed' ? '已入库，不能换参考' : '当前不能换参考');
        }
        session.reference = {
          kind,
          id,
          ...(kind === 'material' ? { materialId: id } : {}),
          snapshot: store.publicRecord(record, kind),
          imageRel: rel,
          reason: recommendationReason(session.recommendation, kind, id),
          selectedAt: new Date().toISOString(),
          overrideTags,
          overrideFit,
          useBackgroundVlm: true,
        };
        session.prompt = {
          draft: '', final: '', stale: true, history: [],
          validation: { ok: false, hasHalfBody: false, hasThreeView: false, missing: [] },
        };
        resetSceneVideo(session);
        session.generation.selectedAttemptId = null;
        session.workspace = { preparedKey: null, materialId: null, characterId: null, runId: null };
        session.state = 'reference_ready';
        session.lastError = null;
        store.save(session);
        broadcast('adcast.session', { id, state: session.state, step: session.step, revision: session.revision });
        sendJson(res, 200, publicSession(session));
        return true;
      }

      if (rest === 'reference/tags' && method === 'PATCH') {
        if (!session.reference) throw new HttpError(409, '还没有选参考');
        if (['generating', 'committing', 'committed'].includes(session.state)) {
          throw new HttpError(409, session.state === 'committed' ? '已入库，不能调整本次标签' : '生成/入库中不能调整标签');
        }
        const body = await readJsonBody(req);
        const ensured = await ensureKnownTags(body.baseTags || {}, body.fit || {}, cli.getCatalog());
        const catalog = ensured.catalog;
        if (body.baseTags) {
          const check = director.validateBaseTags(body.baseTags, catalog);
          if (!check.complete) throw new HttpError(400, `标签缺少：${check.missing.join('、')}`);
          session.reference.overrideTags = check.tags;
        }
        if (body.fit) session.reference.overrideFit = validateFit(body.fit, catalog).fit;
        session.prompt.stale = true;
        session.scenePrompt && (session.scenePrompt.stale = true);
        session.state = 'reference_ready';
        store.save(session);
        sendJson(res, 200, { session: publicSession(session), newTags: ensured.newTags });
        return true;
      }

      if (rest === 'background-vlm' && method === 'PATCH') {
        if (!session.reference) throw new HttpError(409, '先选参考素材');
        if (refKind(session.reference) !== 'character') {
          throw new HttpError(400, '只有角色库参考支持“VLM 提取背景”开关');
        }
        if (pipeline.isBusy(id)) throw new HttpError(409, '当前会话正在生成，不能修改背景提取选项');
        if (!['reference_ready', 'prompt_ready'].includes(session.state)) {
          throw new HttpError(409, '当前状态不能修改背景提取选项；请新建会话或重新选择参考');
        }
        const body = await readJsonBody(req);
        if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'enabled 必须是布尔值');
        session.reference.useBackgroundVlm = body.enabled;
        if (!body.enabled) session.reference.sceneContext = null;
        session.prompt.stale = true;
        if (session.scenePrompt) session.scenePrompt.stale = true;
        session.state = 'reference_ready';
        store.save(session);
        broadcast('adcast.session', { id, state: session.state, step: session.step, revision: session.revision });
        sendJson(res, 200, {
          enabled: body.enabled,
          session: publicSession(session),
        });
        return true;
      }

      if (rest === 'image-mode' && method === 'PATCH') {
        if (!session.reference) throw new HttpError(409, '先选参考素材');
        if (pipeline.isBusy(id)) throw new HttpError(409, '当前会话正在生成，不能切换图片模式');
        if (['generating', 'committing', 'committed'].includes(session.state)) {
          throw new HttpError(409, '已入库或正在生成，不能切换图片模式；请新建会话');
        }
        if (!['reference_ready', 'prompt_ready', 'preview_ready'].includes(session.state)) {
          throw new HttpError(409, '当前状态不能切换图片模式');
        }
        const body = await readJsonBody(req);
        if (body.imageMode !== undefined && !['separate', 'single'].includes(String(body.imageMode))) {
          throw new HttpError(400, 'imageMode 只支持 separate / single');
        }
        if (body.framing !== undefined && !['half_body', 'full_body'].includes(String(body.framing))) {
          throw new HttpError(400, 'framing 只支持 half_body / full_body');
        }
        if (body.compositeFraming !== undefined && !['half_body', 'full_body'].includes(String(body.compositeFraming))) {
          throw new HttpError(400, 'compositeFraming 只支持 half_body / full_body');
        }
        const currentMode = normalizeImageMode(session.imageMode);
        const currentFraming = normalizeCompositeFraming(session.compositeFraming);
        const nextMode = body.imageMode === undefined ? currentMode : normalizeImageMode(body.imageMode);
        const nextFraming = normalizeCompositeFraming(
          body.framing === undefined ? (body.compositeFraming === undefined ? currentFraming : body.compositeFraming) : body.framing,
        );
        const changed = nextMode !== currentMode || (nextMode === 'single' && nextFraming !== currentFraming);
        if (changed) {
          clearImagePipeline(session, nextMode, nextFraming);
        } else {
          session.imageMode = nextMode;
          session.compositeFraming = nextFraming;
        }
        store.save(session);
        broadcast('adcast.session', { id, state: session.state, step: session.step, revision: session.revision });
        sendJson(res, 200, {
          imageMode: session.imageMode,
          compositeFraming: session.compositeFraming,
          cleared: changed,
          session: publicSession(session),
        });
        return true;
      }

      if (rest === 'prompt' && method === 'POST') {
        if (!session.reference) throw new HttpError(409, '先选参考素材');
        if (['generating', 'committing'].includes(session.state)) throw new HttpError(409, '生成/入库中不能重写 prompt');
        const body = await readJsonBody(req);
        const cfg = effectiveAdcast(paths);
        const size = body.size || cfg.imageSize || DEFAULT_IMAGE_SIZE;
        const sceneSize = ALLOWED_SCENE_SIZES.includes(String(body.sceneSize || ''))
          ? String(body.sceneSize)
          : cfg.sceneSize || DEFAULT_SCENE_SIZE;
        let sceneContext = session.reference.sceneContext || null;
        let sceneWarning = '';
        const referenceKind = refKind(session.reference);
        const characterBackground = referenceKind === 'character'
          ? (body.useCharacterBackgroundVlm === undefined
              ? session.reference.useBackgroundVlm !== false
              : body.useCharacterBackgroundVlm !== false)
          : false;
        if (referenceKind === 'character') {
          session.reference.useBackgroundVlm = characterBackground;
          if (!characterBackground) {
            // 明确关闭时，不沿用之前可能提取过的角色卡背景。
            sceneContext = null;
            session.reference.sceneContext = null;
          }
        }
        if (!sceneContext && referenceKind === 'character' && !characterBackground) {
          sceneWarning = '已关闭角色卡背景提取，场景 prompt 将按产品语境生成。';
        } else if (!sceneContext && (referenceKind !== 'character' || characterBackground) && cfg.visionEnabled && vision.ready()) {
          try {
            const imagePath = store.imageAbs(referenceKind, refId(session.reference));
            const described = await vision.describeScene({
              imagePath,
              scratchDir: path.join(store.dirOf(id), 'frames'),
            });
            sceneContext = { ...described, at: new Date().toISOString() };
            session.reference.sceneContext = sceneContext;
          } catch (error) {
            sceneWarning = `背景描述失败，导演按标签/产品语境写场景：${error.message}`;
          }
        } else if (!sceneContext && referenceKind === 'character') {
          sceneWarning = 'VLM 未启用或未配置，角色卡背景不会作为参考；场景 prompt 将按产品语境生成。';
        }
        const imageMode = normalizeImageMode(session.imageMode);
        const framing = normalizeCompositeFraming(session.compositeFraming);
        if (imageMode === 'single') {
          const result = await director.writeCompositePrompt({
            session,
            skills: director.loadSkills(),
            catalog: cli.getCatalog(),
            preference: director.readPreference(paths),
            size: sceneSize,
            framing,
            sceneContext,
            extraInstruction: body.extraInstruction || '',
          });
          session.prompt = {
            draft: result.prompt,
            final: result.prompt,
            size: sceneSize,
            stale: false,
            source: result.fallback ? 'template' : 'director',
            rationale: result.rationale || '',
            imageMode: 'single',
            compositeFraming: framing,
            history: [...(session.prompt.history || []).slice(-9), { at: new Date().toISOString(), by: 'director', sha256: sha256Fileless(result.prompt), imageMode: 'single', framing }],
            validation: result.validation,
          };
          session.scenePrompt = {
            draft: '',
            final: '',
            size: DEFAULT_SCENE_SIZE,
            stale: true,
            source: '',
            rationale: '',
            history: [],
            validation: { ok: false, missing: [] },
          };
          session.imageMode = 'single';
          session.compositeFraming = framing;
          session.state = 'prompt_ready';
          session.lastError = null;
          store.save(session);
          broadcast('adcast.session', { id, state: session.state, step: session.step, revision: session.revision });
          sendJson(res, 200, {
            prompt: session.prompt,
            scenePrompt: session.scenePrompt,
            validation: result.validation,
            sceneValidation: { ok: false, missing: [] },
            sceneContext,
            sceneWarning,
            fallback: result.fallback,
            sceneFallback: false,
            imageMode: 'single',
            framing,
            session: publicSession(session),
          });
          return true;
        }
        const result = await director.writePrompt({
          session,
          skills,
          catalog,
          preference,
          size,
          sceneSize,
          sceneContext,
          characterBackground,
          extraInstruction: body.extraInstruction || '',
        });
        session.prompt = {
          draft: result.prompt,
          final: result.prompt,
          size,
          stale: false,
          source: result.fallback ? 'template' : 'director',
          rationale: result.rationale || '',
          history: [...(session.prompt.history || []).slice(-9), { at: new Date().toISOString(), by: 'director', sha256: sha256Fileless(result.prompt) }],
          validation: result.validation,
        };
        session.scenePrompt = {
          ...(session.scenePrompt || {}),
          draft: result.scenePrompt,
          final: result.scenePrompt,
          size: sceneSize,
          stale: false,
          source: result.sceneFallback ? 'template' : 'director',
          rationale: result.rationale || '',
          history: [...((session.scenePrompt?.history) || []).slice(-9), { at: new Date().toISOString(), by: 'director', sha256: sha256Fileless(result.scenePrompt) }],
          validation: result.sceneValidation,
        };
        session.state = 'prompt_ready';
        session.lastError = null;
        store.save(session);
        broadcast('adcast.session', { id, state: session.state, step: session.step, revision: session.revision });
        sendJson(res, 200, {
          prompt: session.prompt,
          scenePrompt: session.scenePrompt,
          validation: result.validation,
          sceneValidation: result.sceneValidation,
          sceneContext,
          sceneWarning,
          fallback: result.fallback,
          sceneFallback: result.sceneFallback,
          session: publicSession(session),
        });
        return true;
      }
      if (rest === 'prompt' && method === 'PATCH') {
        if (['generating', 'committing'].includes(session.state)) throw new HttpError(409, '生成/入库中不能改 prompt');
        const body = await readJsonBody(req);
        const text = String(body.text || '').trim();
        if (!text) throw new HttpError(400, 'prompt 不能为空');
        if (text.length > 12_000) throw new HttpError(400, 'prompt 太长');
        const imageMode = normalizeImageMode(session.imageMode);
        const framing = normalizeCompositeFraming(session.compositeFraming);
        const validation = imageMode === 'single'
          ? director.compositePromptValidation(text, framing)
          : director.promptValidation(text);
        session.prompt = {
          ...session.prompt,
          final: text,
          stale: false,
          source: 'user',
          imageMode,
          compositeFraming: framing,
          updatedAt: new Date().toISOString(),
          history: [...(session.prompt.history || []).slice(-9), { at: new Date().toISOString(), by: 'user', sha256: sha256Fileless(text) }],
          validation,
        };
        if (imageMode === 'single') {
          session.scenePrompt = {
            draft: '',
            final: '',
            size: DEFAULT_SCENE_SIZE,
            stale: true,
            source: '',
            rationale: '',
            history: [],
            validation: { ok: false, missing: [] },
          };
        }
        if (session.state !== 'generating') session.state = 'prompt_ready';
        store.save(session);
        sendJson(res, 200, { prompt: session.prompt, validation, session: publicSession(session) });
        return true;
      }
      if (rest === 'scene-prompt' && method === 'PATCH') {
        if (normalizeImageMode(session.imageMode) === 'single') {
          throw new HttpError(409, '单图模式没有独立场景 prompt；请切换回“独立角色卡 + 场景图”或直接重写合成图 prompt');
        }
        if (['generating', 'committing', 'video_generating'].includes(session.state)) throw new HttpError(409, '当前不能改场景 prompt');
        const body = await readJsonBody(req);
        const text = String(body.text || '').trim();
        if (!text) throw new HttpError(400, '场景 prompt 不能为空');
        if (text.length > 12_000) throw new HttpError(400, '场景 prompt 太长');
        const validation = director.scenePromptValidation(text);
        session.scenePrompt = {
          ...(session.scenePrompt || {}),
          final: text,
          stale: false,
          source: 'user',
          updatedAt: new Date().toISOString(),
          history: [...((session.scenePrompt?.history) || []).slice(-9), { at: new Date().toISOString(), by: 'user', sha256: sha256Fileless(text) }],
          validation,
        };
        store.save(session);
        sendJson(res, 200, { scenePrompt: session.scenePrompt, validation, session: publicSession(session) });
        return true;
      }
      if (rest === 'scene-prompt' && method === 'POST') {
        if (normalizeImageMode(session.imageMode) === 'single') {
          throw new HttpError(409, '单图模式没有独立场景 prompt；请切换回“独立角色卡 + 场景图”或直接重写合成图 prompt');
        }
        if (!session.reference) throw new HttpError(409, '先选参考素材');
        if (['generating', 'committing', 'video_generating'].includes(session.state)) throw new HttpError(409, '当前不能重写场景 prompt');
        const body = await readJsonBody(req);
        const cfg = effectiveAdcast(paths);
        let sceneContext = session.reference.sceneContext || null;
        const referenceKind = refKind(session.reference);
        const characterBackground = referenceKind === 'character'
          ? (body.useCharacterBackgroundVlm === undefined
              ? session.reference.useBackgroundVlm !== false
              : body.useCharacterBackgroundVlm !== false)
          : false;
        if (referenceKind === 'character') {
          session.reference.useBackgroundVlm = characterBackground;
          if (!characterBackground) {
            sceneContext = null;
            session.reference.sceneContext = null;
          }
        }
        if (!sceneContext && (referenceKind === 'material' || characterBackground) && cfg.visionEnabled && vision.ready()) {
          try {
            const described = await vision.describeScene({
              imagePath: store.imageAbs(referenceKind, refId(session.reference)),
              scratchDir: path.join(store.dirOf(id), 'frames'),
            });
            sceneContext = { ...described, at: new Date().toISOString() };
            session.reference.sceneContext = sceneContext;
          } catch {
            /* 用标签/产品语境兜底 */
          }
        }
        const result = await director.writePrompt({
          session,
          skills: director.loadSkills(),
          catalog: cli.getCatalog(),
          preference: director.readPreference(paths),
          size: session.prompt?.size || cfg.imageSize,
          sceneSize: body.sceneSize || cfg.sceneSize,
          sceneContext,
          characterBackground,
          extraInstruction: `只重写场景 prompt，角色 prompt 保持原意。${body.extraInstruction || ''}`,
        });
        session.scenePrompt = {
          ...(session.scenePrompt || {}),
          draft: result.scenePrompt,
          final: result.scenePrompt,
          size: body.sceneSize || session.scenePrompt?.size || cfg.sceneSize,
          stale: false,
          source: result.sceneFallback ? 'template' : 'director',
          rationale: result.rationale || '',
          history: [...((session.scenePrompt?.history) || []).slice(-9), { at: new Date().toISOString(), by: 'director', sha256: sha256Fileless(result.scenePrompt) }],
          validation: result.sceneValidation,
        };
        store.save(session);
        sendJson(res, 200, { scenePrompt: session.scenePrompt, validation: result.sceneValidation, sceneContext, session: publicSession(session) });
        return true;
      }

      if (rest === 'generate' && method === 'POST') {
        if (!['prompt_ready', 'preview_ready', 'committed'].includes(session.state)) throw new HttpError(409, '当前状态不能生图');
        const body = await readJsonBody(req);
        if (!session.prompt?.final) throw new HttpError(400, 'prompt 还没有生成');
        const cfg = effectiveAdcast(paths);
        const singleMode = normalizeImageMode(session.imageMode) === 'single';
        const framing = normalizeCompositeFraming(session.compositeFraming);
        let provider;
        if (singleMode) {
          if (body.provider === 'wan') throw new HttpError(400, '单图模式只支持 gpt-image 或 mock，不支持旧 Wan 生图');
          provider = body.provider === 'mock' ? 'mock' : 'gpt-image';
        } else {
          provider = ['gpt-image', 'mock', 'wan'].includes(body.provider) ? body.provider : cfg.provider;
        }
        if (provider === 'gpt-image' && (!cfg.gptImageApiKey || !cfg.gptImageBaseUrl)) throw new HttpError(400, 'gpt-image-2 需要 Base URL 和 Key');
        if (provider === 'wan' && (!cfg.apiKey || !cfg.baseUrl)) throw new HttpError(400, '真实生图需要 DashScope Key 和 Base URL');
        if (body.prompt && String(body.prompt).trim() && String(body.prompt).trim() !== session.prompt.final) {
          session.prompt.final = String(body.prompt).trim();
          session.prompt.validation = singleMode
            ? director.compositePromptValidation(session.prompt.final, framing)
            : director.promptValidation(session.prompt.final);
          store.save(session);
        }
        if (!singleMode && body.scenePrompt && String(body.scenePrompt).trim() && String(body.scenePrompt).trim() !== session.scenePrompt.final) {
          session.scenePrompt.final = String(body.scenePrompt).trim();
          session.scenePrompt.validation = director.scenePromptValidation(session.scenePrompt.final);
          store.save(session);
        }
        const size = singleMode
          ? (ALLOWED_SCENE_SIZES.includes(String(body.sceneSize || ''))
              ? String(body.sceneSize)
              : session.prompt.size || cfg.sceneSize || DEFAULT_SCENE_SIZE)
          : body.size || session.prompt.size || cfg.imageSize;
        const seed = Number.isFinite(body.seed) ? Number(body.seed) : undefined;
        const scope = singleMode ? 'single' : body.scope === 'character' ? 'character' : 'both';
        const promise = singleMode
          ? pipeline.generate(session, { provider, size, seed, imageMode: 'single', framing })
          : scope === 'both'
            ? pipeline.generateAll(session, { provider, size, seed, scope })
            : pipeline.generate(session, { provider, size, seed });
        promise.catch((error) => {
          session.state = session.generation.attempts.some((item) => item.status === 'succeeded') ? 'preview_ready' : 'prompt_ready';
          session.lastError = { code: error.code || 'GENERATE_FAILED', message: String(error.message || error), hint: error.hint || '', at: new Date().toISOString() };
          session.generation.activeAttemptId = null;
          store.save(session);
          broadcast('adcast.session', { id, state: session.state, step: session.step, revision: session.revision, lastError: session.lastError });
        });
        const attempt = session.generation.attempts[session.generation.attempts.length - 1];
        sendJson(res, 202, {
          accepted: true,
          scope,
          imageMode: singleMode ? 'single' : 'separate',
          attempt: attempt ? { ...attempt, asset: attempt.asset ? { ...attempt.asset, localPath: undefined } : null } : null,
          session: publicSession(store.get(id)),
        });
        return true;
      }
      if (rest === 'scene-generate' && method === 'POST') {
        if (normalizeImageMode(session.imageMode) === 'single') {
          throw new HttpError(409, '单图模式不生成独立场景图；如需场景请切换回双图模式');
        }
        if (!['prompt_ready', 'preview_ready', 'committed'].includes(session.state)) throw new HttpError(409, '当前状态不能生成场景图');
        if (!session.scenePrompt?.final) throw new HttpError(400, '场景 prompt 还没有生成');
        const body = await readJsonBody(req);
        const cfg = effectiveAdcast(paths);
        const provider = body.provider === 'mock' ? 'mock' : 'gpt-image';
        if (provider === 'gpt-image' && (!cfg.gptImageApiKey || !cfg.gptImageBaseUrl)) throw new HttpError(400, '场景图需要 gpt-image-2 的 Base URL / Key');
        const promise = pipeline.generateScene(session, {
          size: body.size || cfg.sceneSize,
          provider,
          prompt: body.prompt ? String(body.prompt).trim() : undefined,
        });
        promise.catch((error) => {
          session.sceneGeneration.lastError = { code: error.code || 'SCENE_GENERATE_FAILED', message: String(error.message || error), hint: error.hint || '', at: new Date().toISOString() };
          store.save(session);
        });
        const attempt = session.sceneGeneration.attempts[session.sceneGeneration.attempts.length - 1];
        sendJson(res, 202, { accepted: true, attempt: attempt ? { ...attempt, asset: attempt.asset ? { ...attempt.asset, localPath: undefined } : null } : null, session: publicSession(store.get(id)) });
        return true;
      }

      if (rest === 'video/speech' && method === 'POST') {
        if (session.state !== 'committed') throw new HttpError(409, '先完成第 7 步入库');
        if (pipeline.isBusy(id)) throw new HttpError(409, '当前会话正在生成其他内容，不能同时生成配音');
        await pipeline.generateSpeech(session);
        const view = publicSession(store.get(id));
        sendJson(res, 200, { speech: view.video?.speech || null, session: view });
        return true;
      }
      if (rest === 'video/settings' && method === 'PATCH') {
        if (session.state !== 'committed') throw new HttpError(409, '先完成第 7 步入库');
        if (pipeline.isBusy(id)) throw new HttpError(409, '当前会话正在生成，不能改视频设置');
        const body = await readJsonBody(req);
        const settings = pipeline.applyVideoSettings(session, body);
        store.save(session);
        sendJson(res, 200, { settings, session: publicSession(store.get(id)) });
        return true;
      }
      if (rest === 'video/prompt' && method === 'POST') {
        if (pipeline.isBusy(id)) throw new HttpError(409, '当前会话正在生成，不能重写视频 prompt');
        if (session.state !== 'committed') throw new HttpError(409, '先完成第 7 步入库，再写视频 prompt');
        if (!session.video) throw new HttpError(409, '视频数据还没初始化');
        const singleMode = normalizeImageMode(session.imageMode) === 'single';
        const framing = normalizeCompositeFraming(session.compositeFraming);
        const char = (session.generation.attempts || []).find(
          (item) => item.attemptId === (session.generation.selectedAttemptId || '') && item.status === 'succeeded',
        ) || [...(session.generation.attempts || [])].reverse().find((item) => item.status === 'succeeded');
        const scene = singleMode ? null : (session.sceneGeneration.attempts || []).find(
          (item) => item.attemptId === (session.sceneGeneration.selectedSceneAttemptId || '') && item.status === 'succeeded',
        ) || [...(session.sceneGeneration.attempts || [])].reverse().find((item) => item.status === 'succeeded');
        if (!char || (!singleMode && !scene)) {
          throw new HttpError(409, singleMode ? '需要先有一张成功的合成图' : '需要先有成功的角色图和场景图');
        }
        const body = await readJsonBody(req);
        const sceneMode = normalizeVideoSceneMode(
          body.sceneMode === undefined ? session.video.settings?.sceneMode : body.sceneMode,
        );
        const shootStyle = normalizeVideoShootStyle(
          body.shootStyle === undefined ? session.video.settings?.shootStyle : body.shootStyle,
        );
        const shootStyleCustom = normalizeVideoShootStyleCustom(
          body.shootStyleCustom === undefined ? session.video.settings?.shootStyleCustom : body.shootStyleCustom,
        );
        const result = await director.writeVideoPrompt({
          session,
          skills: director.loadSkills(),
          catalog: cli.getCatalog(),
          preference: director.readPreference(paths),
          character: char,
          scene,
          duration: Number(body.duration) || session.video.settings?.duration || 10,
          sceneMode,
          imageMode: singleMode ? 'single' : 'separate',
          compositeFraming: framing,
          shootStyle,
          shootStyleCustom,
          extraInstruction: body.extraInstruction || '',
        });
        session.video.settings = {
          ...(session.video.settings || {}),
          sceneMode,
          shootStyle,
          shootStyleCustom,
        };
        session.video.prompt = {
          draft: result.prompt,
          final: result.prompt,
          stale: false,
          source: result.fallback ? 'template' : 'director',
          validation: result.validation,
          audioProfile: result.audioProfile || null,
          sceneMode,
          imageMode: singleMode ? 'single' : 'separate',
          shootStyle: result.shootStyle || { key: shootStyle, custom: shootStyleCustom, label: '' },
          history: [...(session.video.prompt.history || []).slice(-9), {
            at: new Date().toISOString(),
            by: 'director',
            sha256: sha256Fileless(result.prompt),
            sceneMode,
            imageMode: singleMode ? 'single' : 'separate',
            shootStyle,
          }],
        };
        session.video.assets = {
          characterAttemptId: char.attemptId,
          compositeAttemptId: singleMode ? char.attemptId : null,
          sceneAttemptId: singleMode ? null : scene.attemptId,
          imageMode: singleMode ? 'single' : 'separate',
          confirmed: false,
        };
        if (session.video.speech?.status === 'succeeded') {
          session.video.speech.stale = !speechMatchesSession(session);
        }
        store.save(session);
        sendJson(res, 200, {
          videoPrompt: session.video.prompt,
          validation: result.validation,
          warnings: result.warnings || [],
          fallback: result.fallback,
          session: publicSession(session),
        });
        return true;
      }
      if (rest === 'video/prompt' && method === 'PATCH') {
        if (pipeline.isBusy(id)) throw new HttpError(409, '当前会话正在生成，不能改视频 prompt');
        if (session.state !== 'committed') throw new HttpError(409, '先完成入库');
        const body = await readJsonBody(req);
        const text = String(body.text || '').trim();
        if (!text) throw new HttpError(400, '视频 prompt 不能为空');
        if (text.length > 12_000) throw new HttpError(400, '视频 prompt 太长');
        const validation = director.videoPromptValidation(text);
        session.video.prompt = {
          ...session.video.prompt,
          final: text,
          stale: false,
          source: 'user',
          updatedAt: new Date().toISOString(),
          validation,
          history: [...(session.video.prompt.history || []).slice(-9), { at: new Date().toISOString(), by: 'user', sha256: sha256Fileless(text) }],
        };
        if (session.video.speech?.status === 'succeeded') {
          session.video.speech.stale = !speechMatchesSession(session);
        }
        store.save(session);
        sendJson(res, 200, { videoPrompt: session.video.prompt, validation, session: publicSession(session) });
        return true;
      }
      if (rest === 'video/generate' && method === 'POST') {
        if (session.state !== 'committed') throw new HttpError(409, '先完成第 7 步入库');
        const body = await readJsonBody(req);
        if (!body.confirmed) throw new HttpError(400, '请先确认使用当前角色图和场景图');
        const cfg = effectiveAdcast(paths);
        if (!cfg.videoApiKey || !cfg.videoBaseUrl) throw new HttpError(400, 'Wan 3.0 需要 DashScope Base URL / Key');
        if (pipeline.isBusy(id)) throw new HttpError(409, '当前会话正在生成其他内容，请稍后再试');
        // 同步 preflight：配音缺失/过期、参考文件缺失或超限必须在 202 之前返回 409/422。
        const preflight = pipeline.preflightVideo(session, { ...body, confirmed: true });
        store.save(session); // preflight 已把 settings 合并进 session
        const promise = pipeline.generateVideo(session, { ...body, confirmed: true }, preflight);
        promise.catch((error) => {
          try {
            const latest = store.get(id);
            latest.video.lastError = { code: error.code || 'VIDEO_FAILED', message: String(error.message || error), hint: error.hint || '', at: new Date().toISOString() };
            latest.video.activeAttemptId = null;
            store.save(latest);
          } catch {
            /* ignore */
          }
        });
        const attempt = session.video.attempts[session.video.attempts.length - 1];
        sendJson(res, 202, {
          accepted: true,
          attempt: attempt ? { ...attempt, asset: attempt.asset ? { ...attempt.asset, localPath: undefined } : null } : null,
          session: publicSession(store.get(id)),
        });
        return true;
      }
      if (rest === 'video/cancel' && method === 'POST') {
        const cancelled = pipeline.cancelVideo(session);
        sendJson(res, 200, { cancelled, session: publicSession(store.get(id)) });
        return true;
      }
      const videoAttemptMatch = rest?.match(/^video\/attempts\/(V[0-9A-Za-z-]+)(?:\/(poll|select))?$/);
      if (videoAttemptMatch) {
        const [, videoAttemptId, action] = videoAttemptMatch;
        if (!action && method === 'GET') {
          const attempt = (session.video.attempts || []).find((item) => item.videoAttemptId === videoAttemptId);
          if (!attempt) throw new HttpError(404, '找不到视频任务');
          const copy = { ...attempt };
          if (copy.asset) {
            copy.asset = { ...copy.asset, url: `/api/adcast/sessions/${id}/file?path=${encodeURIComponent(copy.asset.rel)}` };
            delete copy.asset.localPath;
          }
          sendJson(res, 200, copy);
          return true;
        }
        if (action === 'poll' && method === 'POST') {
          const attempt = await pipeline.pollVideoAttempt(id, videoAttemptId);
          sendJson(res, 200, { attempt, session: publicSession(store.get(id)) });
          return true;
        }
        if (action === 'select' && method === 'POST') {
          const attempt = (session.video.attempts || []).find((item) => item.videoAttemptId === videoAttemptId);
          if (!attempt || attempt.status !== 'succeeded') throw new HttpError(409, '只能选择成功的视频');
          session.video.selectedAttemptId = videoAttemptId;
          store.save(session);
          sendJson(res, 200, publicSession(session));
          return true;
        }
      }

      if (rest === 'cancel' && method === 'POST') {
        pipeline.cancel(session);
        sendJson(res, 200, publicSession(store.get(id)));
        return true;
      }

      if (rest === 'commit' && method === 'POST') {
        if (!['preview_ready', 'committed'].includes(session.state)) throw new HttpError(409, '当前状态不能入库');
        const body = await readJsonBody(req);
        const catalog = cli.getCatalog();
        let tags = null;
        if (body.baseTags) {
          const check = director.validateBaseTags(body.baseTags, catalog);
          if (!check.complete) throw new HttpError(400, `标签缺少：${check.missing.join('、')}`);
          tags = check.tags;
        }
        let fit = null;
        if (body.fit) fit = validateFit(body.fit, catalog).fit;
        const result = await pipeline.commit(session, {
          attemptId: body.attemptId,
          name: body.name,
          baseTags: tags,
          fit,
          applyTags: Boolean(body.applyTags),
        });
        sendJson(res, 200, { ...result, session: publicSession(store.get(id)) });
        return true;
      }

      if (rest === 'file' && method === 'GET') {
        const rel = String(url.searchParams.get('path') || '');
        if (!/^(uploads|frames|artifacts|attempts|prompts)\//.test(rel)) throw new HttpError(400, '不允许读取这个路径');
        await serveRaw(req, res, resolveInside(store.dirOf(id), rel));
        return true;
      }

      const attemptMatch = rest?.match(/^attempts\/([AS][0-9A-Za-z-]+)(?:\/(poll|select))?$/);
      if (attemptMatch) {
        const [, attemptId, action] = attemptMatch;
        if (!action && method === 'GET') {
          const attempt = store.attempt(session, attemptId);
          const copy = { ...attempt };
          if (copy.asset) delete copy.asset.localPath;
          sendJson(res, 200, copy);
          return true;
        }
        if (action === 'poll' && method === 'POST') {
          const found = store.attempt(session, attemptId);
          if (found.kind === 'scene') throw new HttpError(409, '场景图是同步生成，不需要轮询');
          const attempt = await pipeline.pollAttempt(id, attemptId);
          const copy = { ...attempt };
          if (copy.asset) delete copy.asset.localPath;
          sendJson(res, 200, copy);
          return true;
        }
        if (action === 'select' && method === 'POST') {
          const attempt = store.attempt(session, attemptId);
          if (attempt.status !== 'succeeded') throw new HttpError(409, '只能选择成功的结果');
          if (attempt.kind === 'scene') {
            session.sceneGeneration.selectedSceneAttemptId = attemptId;
          } else {
            session.generation.selectedAttemptId = attemptId;
            if (session.state !== 'generating') session.state = 'preview_ready';
          }
          store.save(session);
          sendJson(res, 200, publicSession(session));
          return true;
        }
      }

      // ---------------------------------------------------------- 上传
      if (rest === 'uploads' && method === 'POST') {
        const originalName = String(url.searchParams.get('filename') || 'upload');
        const kind = kindForName(originalName);
        if (!kind) throw new HttpError(400, '只支持图片 jpg/png/webp/gif/bmp 或视频 mp4/mov/m4v/webm/mkv/avi');
        const caps = detectCapabilities(paths);
        if (kind === 'video' && (!caps.ffmpeg || !caps.ffprobe)) throw new HttpError(422, '视频上传需要 ffmpeg / ffprobe，本机未找到');
        const uploads = session.input.uploads || [];
        if (uploads.length >= SESSION_UPLOAD_MAX) throw new HttpError(413, `单个会话最多 ${SESSION_UPLOAD_MAX} 个上传`);
        const totalBytes = uploads.reduce((sum, item) => sum + Number(item.bytes || 0), 0);
        const maxBytes = kind === 'image' ? IMAGE_MAX_BYTES : VIDEO_MAX_BYTES;
        if (totalBytes + maxBytes > SESSION_UPLOAD_BYTES) {
          const remaining = Math.max(1, Math.floor((SESSION_UPLOAD_BYTES - totalBytes) / 1024 / 1024));
          throw new HttpError(413, `会话上传总量上限 ${Math.round(SESSION_UPLOAD_BYTES / 1024 / 1024 / 1024)}GB，剩余约 ${remaining}MB`);
        }
        const uploadId = `${stamp()}-${shortId()}`;
        const ext = path.extname(originalName).toLowerCase() || (kind === 'video' ? '.mp4' : '.jpg');
        const dest = path.join(store.dirOf(id), 'uploads', `${uploadId}${ext}`);
        ensureDir(path.dirname(dest));
        const saved = await saveUpload(req, dest, maxBytes);
        const sniffed = sniff(dest);
        if (sniffed !== kind) {
          removeFileQuiet(dest);
          throw new HttpError(400, `文件内容和扩展名不一致（识别为 ${sniffed || '未知'}）`);
        }
        let upload;
        try {
          upload = await registerUpload(session, { dest, originalName, kind, saved });
        } catch (error) {
          removeFileQuiet(dest);
          throw error;
        }
        sendJson(res, 200, uploadView(session, upload));
        return true;
      }

      if (rest === 'uploads/from-url' && method === 'POST') {
        const body = await readJsonBody(req);
        const uploads = session.input.uploads || [];
        if (uploads.length >= SESSION_UPLOAD_MAX) throw new HttpError(413, `单个会话最多 ${SESSION_UPLOAD_MAX} 个上传`);
        const totalBytes = uploads.reduce((sum, item) => sum + Number(item.bytes || 0), 0);
        if (totalBytes >= SESSION_UPLOAD_BYTES) {
          throw new HttpError(413, `会话上传总量已满（${Math.round(SESSION_UPLOAD_BYTES / 1024 / 1024 / 1024)}GB）`);
        }
        const caps = detectCapabilities(paths);
        const destDir = path.join(store.dirOf(id), 'uploads');
        ensureDir(destDir);
        const dl = await downloadToFile({
          paths,
          url: String(body.url || ''),
          destDir,
          maxBytes: VIDEO_MAX_BYTES,
          cookiesFromBrowser: effectiveAdcast(paths).ytdlpCookiesFromBrowser,
          hasYtdlp: Boolean(caps.ytdlp),
        });
        if (totalBytes + dl.bytes > SESSION_UPLOAD_BYTES) {
          removeFileQuiet(dl.file);
          throw new HttpError(413, '会话上传总量超过上限');
        }
        let upload;
        try {
          upload = await registerUpload(session, {
            dest: dl.file,
            originalName: String(body.name || dl.originalName || 'download'),
            kind: dl.kind,
            saved: dl,
            sourceUrl: dl.sourceUrl,
          });
        } catch (error) {
          removeFileQuiet(dl.file);
          throw error;
        }
        sendJson(res, 200, { ...uploadView(session, upload), via: dl.via });
        return true;
      }

      const uploadMatch = rest?.match(/^uploads\/([0-9]{8}-[0-9]{6}-[0-9]{3}-[0-9a-f]{4})(?:\/(file|ingest|auto-tag|frame))?$/);
      if (uploadMatch) {
        const [, uploadId, action] = uploadMatch;
        const upload = (session.input.uploads || []).find((item) => item.uploadId === uploadId);
        if (!upload) throw new HttpError(404, '找不到这个上传');
        if (!action && method === 'GET') {
          sendJson(res, 200, upload);
          return true;
        }
        if (action === 'file' && method === 'GET') {
          const t = url.searchParams.get('t');
          if (t != null && upload.kind === 'video') {
            const frames = upload.frames || [];
            if (frames.length) {
              const wanted = Number(t);
              const frame = frames.reduce((best, item) => {
                if (!best) return item;
                return Math.abs(Number(item.timestampSec) - wanted) < Math.abs(Number(best.timestampSec) - wanted) ? item : best;
              }, null);
              if (!frame) throw new HttpError(404, '没有这一帧');
              await serveRaw(req, res, resolveInside(store.dirOf(id), frame.rel));
              return true;
            }
            if (upload.selectedFrameRel) {
              await serveRaw(req, res, resolveInside(store.dirOf(id), upload.selectedFrameRel));
              return true;
            }
            throw new HttpError(404, '还没有选择帧');
          }
          await serveRaw(req, res, resolveInside(store.dirOf(id), upload.rel));
          return true;
        }
        if (action === 'frame' && method === 'POST') {
          const body = await readJsonBody(req);
          const wanted = body.timestampSec != null ? Number(body.timestampSec) : upload.selectedTimestampSec;
          const frame = await ensureVideoFrame(session, upload, wanted, { force: Boolean(body.force) });
          let autoTag = null;
          let cached = false;
          let autoTagError = '';
          let visionState = { enabled: false, ready: false };
          if (body.tag !== false) {
            try {
              const tagged = await tagUploadFrame(session, upload, frame, { force: Boolean(body.force) });
              autoTag = tagged.autoTag;
              cached = tagged.cached;
              visionState = tagged.vision;
            } catch (error) {
              autoTagError = String(error?.message || error);
              const cfg = effectiveAdcast(paths);
              visionState = { enabled: cfg.visionEnabled, ready: vision.ready() };
            }
          } else {
            const cfg = effectiveAdcast(paths);
            visionState = { enabled: cfg.visionEnabled, ready: vision.ready() };
          }
          const view = decorateUpload(session, upload);
          sendJson(res, 200, {
            upload: view,
            frame: { timestampSec: frame.timestampSec, key: frame.key, url: view.selectedFrameUrl },
            autoTag,
            cached,
            vision: visionState,
            autoTagError,
          });
          return true;
        }
        if (action === 'auto-tag' && method === 'POST') {
          const body = await readJsonBody(req);
          const cfg = effectiveAdcast(paths);
          if (!cfg.visionEnabled) throw new HttpError(400, '自动识别已在设置里关闭');
          if (!vision.ready()) {
            throw new HttpError(400, '视觉接口还没有配置 Key / Base URL；可在「生图设置 → 自动识别」里填写');
          }
          let frame;
          if (upload.kind === 'video') {
            const wanted = body.timestampSec != null
              ? Number(body.timestampSec)
              : Number(upload.selectedTimestampSec ?? (upload.media?.durationSeconds ? upload.media.durationSeconds / 2 : 0));
            const extracted = await ensureVideoFrame(session, upload, wanted);
            frame = { rel: extracted.rel, key: extracted.key, timestampSec: extracted.timestampSec, mime: 'image/jpeg', abs: extracted.abs };
          } else {
            frame = { rel: upload.rel, key: 'image', timestampSec: null, mime: mimeForImage(upload.rel) };
          }
          const cached = upload.autoTags?.[frame.key];
          if (cached && !body.force) {
            sendJson(res, 200, { autoTag: cached, cached: true, upload: uploadView(session, upload) });
            return true;
          }
          const imagePath = frame.abs || resolveInside(store.dirOf(id), frame.rel);
          if (!fs.existsSync(imagePath)) throw new HttpError(404, '要识别的图片/帧不存在');
          const catalog = cli.getCatalog();
          const result = await vision.autoTag({
            imagePath,
            mime: frame.mime,
            catalog,
            scratchDir: path.join(store.dirOf(id), 'frames'),
          });
          const checked = director.validateBaseTags(result.tags, catalog);
          const suggestions = (result.suggestions || [])
            .filter((item) => !(catalog.base?.[item.field] || []).includes(item.label))
            .slice(0, 3);
          const autoTag = {
            frameKey: frame.key,
            timestampSec: frame.timestampSec,
            tags: checked.tags,
            missing: checked.missing,
            warnings: checked.warnings,
            suggestions,
            description: result.description || '',
            confidence: result.confidence,
            model: result.model,
            usage: result.usage || null,
            latencyMs: result.latencyMs,
            at: new Date().toISOString(),
          };
          upload.autoTags = { ...(upload.autoTags || {}), [frame.key]: autoTag };
          upload.autoTag = autoTag;
          store.save(session);
          store.atomicWriteJson(path.join(store.dirOf(id), 'input.json'), session.input);
          sendJson(res, 200, { autoTag, upload: uploadView(session, upload) });
          return true;
        }
        if (action === 'ingest' && method === 'POST') {
          const body = await readJsonBody(req);
          const rawTags = body.tags && typeof body.tags === 'object' ? body.tags : {};
          for (const field of REQUIRED_TAG_FIELDS) {
            if (!String(rawTags[field] || '').trim()) {
              throw new HttpError(400, `标签缺少：${REQUIRED_TAG_FIELDS.filter((key) => !String(rawTags[key] || '').trim()).join('、')}。需要 gender / age_band / role。`);
            }
          }
          const ensured = await ensureKnownTags(rawTags, body.fit, cli.getCatalog());
          const catalog = ensured.catalog;
          const check = director.validateBaseTags(rawTags, catalog);
          if (!check.complete) throw new HttpError(400, `标签缺少：${check.missing.join('、')}。需要 gender / age_band / role。`);
          const fit = body.fit ? validateFit(body.fit, catalog).fit : {};
          const abs = resolveInside(store.dirOf(id), upload.rel);
          if (!fs.existsSync(abs)) throw new HttpError(404, '上传文件已被清理');
          const args = ['materials', 'add', '--file', abs, ...cli.tagArgs(check.tags), ...cli.fitArgs(fit)];
          if (upload.kind === 'video') {
            const fallbackTime = upload.media?.durationSeconds ? upload.media.durationSeconds / 2 : 0;
            const t = body.timestampSec != null
              ? Number(body.timestampSec)
              : Number(upload.selectedTimestampSec ?? fallbackTime);
            const duration = Number(upload.media?.durationSeconds || 0);
            if (duration && (t < 0 || t >= duration)) throw new HttpError(400, `时间点需在 0–${duration} 秒之间`);
            args.push('--timestamp', String(t));
          }
          if (body.name) args.push('--name', String(body.name).slice(0, 80));
          if (body.notes) args.push('--notes', String(body.notes).slice(0, 500));
          if (body.mergeTags) args.push('--merge-tags');
          const payload = cli.ok(cli.runSync(args, { timeout: 180_000 }).payload);
          const record = payload.data;
          if (!record?.material_id) throw new HttpError(502, '入库没有返回 material_id');
          upload.ingestedMaterialId = record.material_id;
          store.save(session);
          store.atomicWriteJson(path.join(store.dirOf(id), 'input.json'), session.input);
          broadcast('adcast.library', { kind: 'material', id: record.material_id, op: record.deduped ? 'deduped' : 'added' });
          sendJson(res, 200, {
            materialId: record.material_id,
            deduped: Boolean(record.deduped),
            material: materialView(record),
            warnings: check.warnings,
            newTags: ensured.newTags,
            session: publicSession(store.get(id)),
          });
          return true;
        }
      }
    }

    // 未匹配的 /api/adcast/* 交给 server 的 3040/3050 fallback。
    return false;
  }

  async function init() {
    initAdcastPaths(paths);
    const recovered = store.recover();
    const dhRecovered = dh.init();
    detectCapabilities(paths, { force: true });
    return { recovered, dhRecovered };
  }

  return {
    paths,
    store,
    cli,
    director,
    pipeline,
    dh,
    init,
    handle,
    publicConfig: () => publicAdcastConfig(paths, detectCapabilities(paths)),
    killAll: () => cli.killAll(),
  };
}

// prompt 文本的短哈希（避免额外引入 crypto 依赖）
function sha256Fileless(text) {
  let h = 2166136261;
  const s = String(text || '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}
