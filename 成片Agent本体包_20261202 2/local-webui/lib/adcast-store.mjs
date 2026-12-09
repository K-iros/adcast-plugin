// adcast 会话存储 + 全局库读取模型。会话只存相对路径，绝对路径不返回给浏览器。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {
  DEFAULT_SCENE_SIZE,
  atomicWriteJson,
  atomicWriteText,
  effectiveAdcast,
  ensureDir,
  readJson,
  shortId,
  stamp,
  within,
} from './adcast-paths.mjs';
import { refKind, refId } from './adcast-reference.mjs';
import { speechInputs } from './adcast-speech.mjs';
import {
  normalizeCompositeFraming,
  normalizeImageMode,
  normalizeVideoSceneMode,
  normalizeVideoShootStyle,
  normalizeVideoShootStyleCustom,
  videoPromptValidation,
} from './adcast-director.mjs';

export class AdcastStoreError extends Error {
  constructor(status, message, { code = 'STORE_ERROR', hint = '' } = {}) {
    super(message);
    this.name = 'AdcastStoreError';
    this.status = status;
    this.code = code;
    this.hint = hint;
  }
}

const SESSION_ID_RE = /^[0-9]{8}-[0-9]{6}-[0-9]{3}-[0-9a-f]{4}$/;
export const DEFAULT_VIDEO_SPEECH = Object.freeze({
  status: 'idle',
  audioId: null,
  prompt: '',
  asset: null,
  fingerprint: null,
  stale: false,
  error: null,
  startedAt: null,
  finishedAt: null,
});
const STATE_STEPS = {
  draft: 1,
  analyzed: 2,
  reference_ready: 3,
  prompt_ready: 4,
  generating: 5,
  preview_ready: 6,
  committing: 7,
  committed: 7,
  interrupted: 0,
};

function publicInput(body = {}) {
  const product = body.product && typeof body.product === 'object' ? { ...body.product } : {};
  return {
    briefText: String(body.briefText || '').trim(),
    product,
    audience: String(body.audience || '').trim(),
    platform: String(body.platform || '').trim(),
    contentForm: String(body.contentForm || '').trim(),
    notes: String(body.notes || '').trim(),
    uploads: Array.isArray(body.uploads) ? body.uploads : [],
  };
}

function labelMap(baseTags) {
  const out = {};
  for (const [field, value] of Object.entries(baseTags || {})) {
    if (field === 'marks') {
      out[field] = (Array.isArray(value) ? value : [value]).map((item) => item?.label).filter(Boolean);
    } else if (value && typeof value === 'object') {
      out[field] = value.label || value.tag_id || '';
    } else {
      out[field] = String(value || '');
    }
  }
  return out;
}

function normalizeSession(session) {
  if (!session || typeof session !== 'object') return session;
  session.imageMode = normalizeImageMode(session.imageMode);
  session.compositeFraming = normalizeCompositeFraming(session.compositeFraming);
  if (session.reference && typeof session.reference.useBackgroundVlm !== 'boolean') {
    // 角色库参考默认允许 VLM 提取背景；旧会话按默认开启处理。
    session.reference.useBackgroundVlm = true;
  }
  const rawVideo = session.video && typeof session.video === 'object' ? session.video : {};
  const rawSettings = rawVideo.settings && typeof rawVideo.settings === 'object' ? rawVideo.settings : {};
  const rawSpeech = rawVideo.speech && typeof rawVideo.speech === 'object' ? rawVideo.speech : {};
  session.scenePrompt = {
    draft: '',
    final: '',
    size: DEFAULT_SCENE_SIZE,
    stale: true,
    source: '',
    rationale: '',
    history: [],
    validation: { ok: false, missing: [] },
    ...(session.scenePrompt || {}),
  };
  session.sceneGeneration = {
    activeAttemptId: null,
    selectedSceneAttemptId: null,
    attempts: [],
    ...(session.sceneGeneration || {}),
  };
  if (!Array.isArray(session.sceneGeneration.attempts)) session.sceneGeneration.attempts = [];
  session.video = {
    prompt: { draft: '', final: '', stale: true, source: '', validation: { ok: false, missing: [] }, history: [] },
    settings: { duration: 10, ratio: '16:9', resolution: '720P', audio: true, sceneMode: 'static', shootStyle: 'auto', shootStyleCustom: '' },
    assets: { characterAttemptId: null, sceneAttemptId: null, compositeAttemptId: null, imageMode: null, confirmed: false },
    attempts: [],
    activeAttemptId: null,
    selectedAttemptId: null,
    lastError: null,
    ...(session.video || {}),
  };
  session.video.prompt = {
    draft: '',
    final: '',
    stale: true,
    source: '',
    validation: { ok: false, missing: [] },
    history: [],
    ...(session.video.prompt || {}),
  };
  session.video.settings = {
    duration: 10,
    ratio: '16:9',
    resolution: '720P',
    audio: true,
    sceneMode: 'static',
    shootStyle: 'auto',
    shootStyleCustom: '',
    videoModel: '',
    ...(session.video.settings || {}),
  };
  session.video.settings.sceneMode = normalizeVideoSceneMode(session.video.settings.sceneMode);
  session.video.settings.shootStyle = normalizeVideoShootStyle(session.video.settings.shootStyle);
  session.video.settings.shootStyleCustom = normalizeVideoShootStyleCustom(session.video.settings.shootStyleCustom);
  const promptText = session.video.prompt.final || session.video.prompt.draft || '';
  if (promptText) session.video.prompt.validation = videoPromptValidation(promptText);
  if (typeof rawSettings.useSpeechReference !== 'boolean') {
    // 老会话没有开关字段：有配音资产/生成记录的继续走参考配音，否则用 Wan 原生音频。
    session.video.settings.useSpeechReference = Boolean(rawSpeech.asset) || ['succeeded', 'generating'].includes(rawSpeech.status);
  }
  session.video.assets = {
    characterAttemptId: null,
    sceneAttemptId: null,
    compositeAttemptId: null,
    imageMode: null,
    confirmed: false,
    ...(session.video.assets || {}),
  };
  session.video.speech = { ...DEFAULT_VIDEO_SPEECH, ...(session.video.speech || {}) };
  if (!Array.isArray(session.video.attempts)) session.video.attempts = [];
  for (const attempt of session.video.attempts) {
    if (!attempt.attemptId && attempt.videoAttemptId) attempt.attemptId = attempt.videoAttemptId;
  }
  return session;
}

function matchesTags(entry, filters) {
  const tags = entry.base_tags || {};
  for (const key of ['gender', 'age_band', 'role']) {
    const wanted = filters[key];
    if (!wanted) continue;
    const value = tags[key];
    const text = value && typeof value === 'object' ? value.label || value.tag_id || '' : String(value || '');
    if (text !== wanted) return false;
  }
  return true;
}

function matchesQuery(entry, query) {
  if (!query) return true;
  const q = String(query).toLowerCase();
  const labels = labelMap(entry.base_tags);
  const text = [
    entry.id,
    entry.display_name,
    entry.kind,
    ...Object.values(labels).flat().map(String),
    ...Object.values(entry.fit || {}).map(String),
  ]
    .join(' ')
    .toLowerCase();
  return text.includes(q);
}

export function createAdcastStore(paths) {
  ensureDir(paths.sessionsDir);
  ensureDir(path.join(paths.globalWs, 'library', 'materials'));
  ensureDir(path.join(paths.globalWs, 'library', 'characters'));

  // -------------------------------------------------------------- 会话

  function dirOf(id) {
    if (!SESSION_ID_RE.test(String(id || ''))) throw new AdcastStoreError(400, '会话 ID 不合法');
    return within(paths.sessionsDir, id);
  }

  function create(body = {}) {
    const id = `${stamp()}-${shortId()}`;
    const dir = dirOf(id);
    ensureDir(dir);
    ensureDir(path.join(dir, 'uploads'));
    ensureDir(path.join(dir, 'frames'));
    ensureDir(path.join(dir, 'attempts'));
    ensureDir(path.join(dir, 'prompts'));
    ensureDir(path.join(dir, 'skills'));
    const at = new Date().toISOString();
    const session = {
      schema_version: 'adcast.session/1.0',
      id,
      revision: 0,
      state: 'draft',
      step: 1,
      imageMode: 'separate',
      compositeFraming: 'half_body',
      createdAt: at,
      updatedAt: at,
      input: publicInput(body),
      brief: { parsed: null, warnings: [], stale: true },
      skills: { readAt: null, items: [] },
      preference: { included: false, sha256: '', bytes: 0 },
      reference: null,
      prompt: {
        draft: '',
        final: '',
        stale: true,
        history: [],
        validation: { ok: false, hasHalfBody: false, hasThreeView: false, missing: [] },
      },
      scenePrompt: {
        draft: '',
        final: '',
        size: DEFAULT_SCENE_SIZE,
        stale: true,
        source: '',
        rationale: '',
        history: [],
        validation: { ok: false, missing: [] },
      },
      generation: { activeAttemptId: null, selectedAttemptId: null, attempts: [] },
      sceneGeneration: { activeAttemptId: null, selectedSceneAttemptId: null, attempts: [] },
      video: {
        prompt: { draft: '', final: '', stale: true, source: '', validation: { ok: false, missing: [] }, history: [] },
        settings: {
          duration: 10,
          ratio: '16:9',
          resolution: '720P',
          audio: true,
          useSpeechReference: Boolean(effectiveAdcast(paths).videoUseSpeechReference),
          sceneMode: 'static',
          shootStyle: 'auto',
          shootStyleCustom: '',
          videoModel: '',
        },
        assets: { characterAttemptId: null, sceneAttemptId: null, compositeAttemptId: null, imageMode: null, confirmed: false },
        speech: { ...DEFAULT_VIDEO_SPEECH },
        attempts: [],
        activeAttemptId: null,
        selectedAttemptId: null,
        lastError: null,
      },
      commit: {
        characterId: null,
        deduped: false,
        materialId: null,
        materialDeduped: false,
        materialArchived: false,
        pending: null,
        committedAt: null,
      },
      workspace: { preparedKey: null, materialId: null, characterId: null, runId: null },
      lastError: null,
    };
    atomicWriteJson(path.join(dir, 'session.json'), session);
    atomicWriteJson(path.join(dir, 'input.json'), session.input);
    appendOp(id, `创建会话：${session.input.briefText.slice(0, 120)}`);
    return session;
  }

  function get(id) {
    const dir = dirOf(id);
    const session = readJson(path.join(dir, 'session.json'), null);
    if (!session) throw new AdcastStoreError(404, `会话不存在：${id}`, { code: 'NOT_FOUND' });
    return normalizeSession(session);
  }

  function save(session) {
    const at = new Date().toISOString();
    session.updatedAt = at;
    session.revision = Number(session.revision || 0) + 1;
    session.step = STATE_STEPS[session.state] ?? session.step ?? 1;
    const dir = dirOf(session.id);
    atomicWriteJson(path.join(dir, 'session.json'), session);
    return session;
  }

  function update(id, fn) {
    const session = get(id);
    const next = fn(session) || session;
    return save(next);
  }

  function guard(session, allowed, action) {
    const states = Array.isArray(allowed) ? allowed : [allowed];
    if (!states.includes(session.state)) {
      throw new AdcastStoreError(409, `当前状态是 ${session.state}，不能${action || '执行这个操作'}`, {
        code: 'CONFLICT',
        hint: `需要状态：${states.join(' / ')}`,
      });
    }
  }

  function appendOp(id, line) {
    try {
      const dir = dirOf(id);
      fs.appendFileSync(path.join(dir, 'ops.log'), `${new Date().toISOString()} ${line}\n`, 'utf8');
    } catch {
      /* ignore */
    }
  }

  function list(limit = 30) {
    let dirs = [];
    try {
      dirs = fs.readdirSync(paths.sessionsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && SESSION_ID_RE.test(e.name))
        .map((e) => e.name);
    } catch {
      return [];
    }
    const items = [];
    for (const id of dirs) {
      const session = readJson(path.join(paths.sessionsDir, id, 'session.json'), null);
      if (session) items.push(normalizeSession(session));
    }
    items.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return items.slice(0, Math.max(1, Math.min(100, Number(limit) || 30))).map(summary);
  }

  function summary(session) {
    const attempts = session.generation?.attempts || [];
    const selected = attempts.find((a) => a.attemptId === session.generation?.selectedAttemptId);
    const latest = attempts.length ? attempts[attempts.length - 1] : null;
    return {
      id: session.id,
      state: session.state,
      step: session.step,
      imageMode: session.imageMode,
      compositeFraming: session.compositeFraming,
      revision: session.revision,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      input: {
        briefPreview: String(session.input?.briefText || '').slice(0, 140),
        productName: session.brief?.parsed?.product_name || session.input?.product?.name || '',
        uploadCount: session.input?.uploads?.length || 0,
      },
      reference: session.reference ? {
        kind: refKind(session.reference),
        id: refId(session.reference),
        materialId: refKind(session.reference) === 'material' ? refId(session.reference) : null,
        displayName: session.reference.snapshot?.display_name || '',
        baseTags: session.reference.snapshot?.base_tags || {},
      } : null,
      prompt: {
        preview: String(session.prompt?.final || '').slice(0, 140),
        validation: session.prompt?.validation || null,
      },
      generation: {
        activeAttemptId: session.generation?.activeAttemptId || null,
        latestStatus: latest?.status || null,
        attemptCount: attempts.length,
        selectedAttemptId: selected?.attemptId || null,
      },
      scene: {
        hasPrompt: Boolean(session.scenePrompt?.final),
        latestStatus: session.sceneGeneration?.attempts?.at(-1)?.status || null,
        attemptCount: session.sceneGeneration?.attempts?.length || 0,
        selectedAttemptId: session.sceneGeneration?.selectedSceneAttemptId || null,
      },
      video: {
        hasPrompt: Boolean(session.video?.prompt?.final),
        latestStatus: session.video?.attempts?.at(-1)?.status || null,
        attemptCount: session.video?.attempts?.length || 0,
        selectedAttemptId: session.video?.selectedAttemptId || null,
      },
      commit: session.commit?.characterId ? { characterId: session.commit.characterId, deduped: session.commit.deduped } : null,
      lastError: session.lastError || null,
    };
  }

  function attempt(session, attemptId) {
    const found = [
      ...(session.generation?.attempts || []),
      ...(session.sceneGeneration?.attempts || []),
      ...(session.video?.attempts || []),
    ].find((item) => item.attemptId === attemptId);
    if (!found) throw new AdcastStoreError(404, `找不到 attempt：${attemptId}`, { code: 'NOT_FOUND' });
    return found;
  }

  function saveAttempt(session, attempt) {
    const dir = path.join(dirOf(session.id), 'attempts', attempt.attemptId);
    ensureDir(dir);
    atomicWriteJson(path.join(dir, 'attempt.json'), attempt);
  }

  function recover() {
    let dirs = [];
    try {
      dirs = fs.readdirSync(paths.sessionsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && SESSION_ID_RE.test(e.name))
        .map((e) => e.name);
    } catch {
      return [];
    }
    const changed = [];
    for (const id of dirs) {
      const session = normalizeSession(readJson(path.join(paths.sessionsDir, id, 'session.json'), null));
      if (!session) continue;
      let dirty = false;
      if (['generating', 'committing'].includes(session.state)) {
        session.state = 'interrupted';
        session.lastError = {
          code: 'RESTARTED',
          message: '服务重启时这项操作还没结束；已保留任务信息，可继续查询或重试。',
          at: new Date().toISOString(),
        };
        dirty = true;
      }
      for (const attempt of session.generation?.attempts || []) {
        if (['queued', 'preparing', 'submitting', 'submitted', 'polling'].includes(attempt.status)) {
          attempt.status = 'unknown_after_restart';
          attempt.error = attempt.error || '服务重启，任务状态未知；已保留 jobId，可继续查询。';
          dirty = true;
        }
      }
      for (const attempt of session.sceneGeneration?.attempts || []) {
        if (['queued', 'submitting', 'submitted', 'polling', 'running'].includes(attempt.status)) {
          attempt.status = 'unknown_after_restart';
          attempt.error = attempt.error || '服务重启，场景生成状态未知；可重试。';
          dirty = true;
        }
      }
      for (const attempt of session.video?.attempts || []) {
        if (['queued', 'submitting', 'submitted', 'polling', 'running'].includes(attempt.status)) {
          attempt.status = 'unknown_after_restart';
          attempt.error = attempt.error || '服务重启，视频任务状态未知；已保留 taskId，可继续查询。';
          dirty = true;
        }
      }
      if (session.video?.speech?.status === 'generating') {
        const speech = session.video.speech;
        const rel = speech.asset?.rel || speech.asset?.referenceRel;
        let restored = false;
        try {
          if (rel && fs.existsSync(within(dirOf(id), rel))) {
            const current = speechInputs(session);
            restored = Boolean(speech.fingerprint) && current.fingerprint === speech.fingerprint;
          }
        } catch {
          restored = false;
        }
        if (restored) {
          speech.status = 'succeeded';
          speech.error = { code: 'RESTARTED', message: '上次生成中断，保留上一版配音。', at: new Date().toISOString() };
        } else {
          speech.status = 'failed';
          speech.error = { code: 'RESTARTED', message: '服务重启，配音未完成；请重新生成。', at: new Date().toISOString() };
        }
        dirty = true;
      }
      session.generation.activeAttemptId = null;
      session.sceneGeneration.activeAttemptId = null;
      session.video.activeAttemptId = null;
      if (dirty) {
        save(session);
        changed.push(id);
      }
    }
    return changed;
  }

  // -------------------------------------------------------------- 全局库读取

  function libraryDir(kind) {
    if (!['material', 'character'].includes(kind)) throw new AdcastStoreError(400, 'kind 只能是 material / character');
    return path.join(paths.globalWs, 'library', kind === 'material' ? 'materials' : 'characters');
  }

  function indexEntries(kind) {
    const dir = libraryDir(kind);
    const index = readJson(path.join(dir, 'index.json'), null);
    if (index?.entries) return index.entries;
    const prefix = kind === 'material' ? 'M' : 'CH';
    const out = [];
    try {
      for (const name of fs.readdirSync(dir)) {
        if (!new RegExp(`^${prefix}\\d{4,}\\.json$`).test(name)) continue;
        const record = readJson(path.join(dir, name), null);
        if (record) {
          out.push({
            id: record.material_id || record.character_id,
            kind,
            status: record.status,
            created_at: record.created_at,
            dedup_key: record.dedup_key,
            display_name: record.display_name,
            base_tags: record.base_tags,
            fit: record.fit,
          });
        }
      }
    } catch {
      return [];
    }
    return out;
  }

  function recordPath(kind, id) {
    const re = kind === 'material' ? /^M\d{4,}$/ : /^CH\d{4,}$/;
    if (!re.test(String(id || ''))) throw new AdcastStoreError(400, `${kind} ID 不合法`);
    return path.join(libraryDir(kind), `${id}.json`);
  }

  function recordImageRel(record, kind) {
    if (kind === 'material') return record?.frame?.path || record?.source?.path || '';
    return record?.reference_images?.[0]?.path || '';
  }

  function publicRecord(record, kind) {
    const rel = recordImageRel(record, kind);
    const base = {
      id: kind === 'material' ? record.material_id : record.character_id,
      kind,
      status: record.status,
      display_name: record.display_name || '',
      base_tags: record.base_tags || {},
      fit: record.fit || {},
      created_at: record.created_at,
      imageRel: rel,
      imageAvailable: Boolean(rel),
    };
    if (kind === 'material') {
      base.source_kind = record.kind;
      base.duration_seconds = record.source?.duration_seconds ?? null;
      base.frame_timestamp = record.frame?.timestamp_seconds ?? null;
      base.notes = record.notes || '';
    } else {
      base.reference_count = (record.reference_images || []).length;
      base.identity = record.identity || null;
      base.reference_rels = (record.reference_images || []).map((item) => item.path).filter(Boolean);
    }
    return base;
  }

  function listLibrary(kind, params = {}) {
    const status = params.status || 'active';
    const query = String(params.query || '').trim();
    const limit = Math.max(1, Math.min(100, Number(params.limit) || 60));
    const offset = Math.max(0, Number(params.offset) || 0);
    const entries = indexEntries(kind)
      .filter((entry) => (status === 'all' ? true : entry.status === status))
      .filter((entry) => matchesTags(entry, params))
      .filter((entry) => matchesQuery(entry, query));
    entries.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    const page = entries.slice(offset, offset + limit);
    const items = [];
    for (const entry of page) {
      const record = readJson(recordPath(kind, entry.id), null);
      if (record) items.push(publicRecord(record, kind));
    }
    return { total: entries.length, offset, limit, items };
  }

  function getRecord(kind, id) {
    const record = readJson(recordPath(kind, id), null);
    if (!record) throw new AdcastStoreError(404, `找不到 ${id}`, { code: 'NOT_FOUND' });
    return { record, public: publicRecord(record, kind) };
  }

  function imageAbs(kind, id, variant = 'image', refIndex = 0) {
    const { record } = getRecord(kind, id);
    let rel = recordImageRel(record, kind);
    if (kind === 'character' && variant === 'ref') {
      const index = Math.max(0, Number(refIndex) || 0);
      rel = record.reference_images?.[index]?.path || rel;
    }
    if (kind === 'material' && variant === 'source') rel = record.source?.path || rel;
    if (!rel) throw new AdcastStoreError(404, '这条记录没有图片');
    return within(paths.globalWs, rel);
  }

  function activeMaterials() {
    return indexEntries('material').filter((entry) => entry.status === 'active');
  }

  function activeCharacters() {
    return indexEntries('character').filter((entry) => entry.status === 'active');
  }

  function findActiveCharacterBySha(sha) {
    if (!sha) return null;
    for (const entry of activeCharacters()) {
      const record = readJson(recordPath('character', entry.id), null);
      if (!record) continue;
      if ((record.reference_images || []).some((ref) => ref.sha256 === sha)) return record;
    }
    return null;
  }

  function findActiveMaterialBySha(sha) {
    if (!sha) return null;
    for (const entry of activeMaterials()) {
      const record = readJson(recordPath('material', entry.id), null);
      if (!record) continue;
      if (record.source?.sha256 === sha || record.frame?.sha256 === sha) return record;
    }
    return null;
  }

  function materialRecord(id) {
    const record = readJson(recordPath('material', id), null);
    if (!record) throw new AdcastStoreError(404, `找不到素材 ${id}`, { code: 'NOT_FOUND' });
    return record;
  }

  function characterRecord(id) {
    const record = readJson(recordPath('character', id), null);
    if (!record) throw new AdcastStoreError(404, `找不到角色 ${id}`, { code: 'NOT_FOUND' });
    return record;
  }

  function importableRuns() {
    const runsDir = path.join(paths.filmRoot, 'runs');
    let dirs = [];
    try {
      dirs = fs.readdirSync(runsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      return [];
    }
    const out = [];
    for (const name of dirs) {
      const ws = path.join(runsDir, name, 'adcast-workspace');
      const matIndex = readJson(path.join(ws, 'library', 'materials', 'index.json'), null);
      const charIndex = readJson(path.join(ws, 'library', 'characters', 'index.json'), null);
      if (!matIndex && !charIndex) continue;
      out.push({
        runName: name,
        materials: (matIndex?.entries || []).filter((e) => e.status === 'active').length,
        characters: (charIndex?.entries || []).filter((e) => e.status === 'active').length,
        mtime: fs.existsSync(ws) ? fs.statSync(ws).mtime.toISOString() : null,
      });
    }
    out.sort((a, b) => String(b.mtime).localeCompare(String(a.mtime)));
    return out;
  }

  function runWorkspace(runName) {
    const name = String(runName || '');
    if (!/^[0-9A-Za-z][0-9A-Za-z._-]*$/.test(name) || name.includes('..') || name === '.' || name === '..') {
      throw new AdcastStoreError(400, 'runName 不合法');
    }
    const ws = path.join(paths.filmRoot, 'runs', runName, 'adcast-workspace');
    if (!fs.existsSync(path.join(ws, 'adcast.json'))) throw new AdcastStoreError(404, '这个运行没有 adcast workspace');
    return ws;
  }

  return {
    paths,
    create,
    get,
    save,
    update,
    guard,
    list,
    summary,
    attempt,
    saveAttempt,
    appendOp,
    recover,
    dirOf,
    listLibrary,
    getRecord,
    imageAbs,
    activeMaterials,
    activeCharacters,
    findActiveCharacterBySha,
    findActiveMaterialBySha,
    materialRecord,
    characterRecord,
    recordImageRel,
    publicRecord,
    importableRuns,
    runWorkspace,
    readJson,
    atomicWriteJson,
    atomicWriteText,
  };
}
