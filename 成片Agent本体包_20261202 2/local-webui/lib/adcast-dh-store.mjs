// 数字人模板库 + 数字人生成会话：JS 独立维护，不碰 Python 的 material/character 库。
import fs from 'node:fs';
import path from 'node:path';
import {
  atomicWriteJson,
  ensureDir,
  readJson,
  sha256File,
  sha256Text,
  shortId,
  stamp,
  within,
} from './adcast-paths.mjs';

export class DhStoreError extends Error {
  constructor(status, message, { code = 'DH_STORE_ERROR', hint = '' } = {}) {
    super(message);
    this.name = 'DhStoreError';
    this.status = status;
    this.code = code;
    this.hint = hint;
  }
}

const DH_ID_RE = /^DH\d{4,}$/;
const DH_SESSION_RE = /^[0-9]{8}-[0-9]{6}-[0-9]{3}-[0-9a-f]{4}$/;
const DH_ATTEMPT_RE = /^DHV[0-9A-Za-z-]+$/;

export function audioVoiceSha256(audio) {
  return typeof audio?.voiceSha256 === 'string' ? audio.voiceSha256 : sha256Text('');
}

export function audioMatchesSession(session) {
  return Boolean(session?.audio)
    && session.audio.linesSha256 === session.linesSha256
    && audioVoiceSha256(session.audio) === session.voiceSha256;
}

function flattenText(value) {
  if (Array.isArray(value)) return value.join(' ');
  if (value && typeof value === 'object') return Object.values(value).map(flattenText).join(' ');
  return value == null ? '' : String(value);
}

function recordHaystack(record) {
  return [
    record.digital_human_id,
    record.display_name,
    record.identity?.description,
    flattenText(record.base_tags),
    flattenText(record.fit),
  ]
    .join(' ')
    .toLowerCase();
}

function indexEntry(record) {
  return {
    id: record.digital_human_id,
    kind: 'digital-human',
    status: record.status,
    created_at: record.created_at,
    dedup_key: record.dedup_key,
    display_name: record.display_name,
    base_tags: record.base_tags || {},
    fit: record.fit || {},
    identity: record.identity || null,
    reference: record.reference_image
      ? {
          timestampSeconds: record.reference_image.timestamp_seconds,
          width: record.reference_image.width,
          height: record.reference_image.height,
        }
      : null,
  };
}

export function createDigitalHumanStore(paths) {
  const libraryDir = paths.digitalHumansDir;
  const indexFile = path.join(libraryDir, 'index.json');
  const sessionsDir = paths.digitalHumanSessionsDir;

  function recordPath(id) {
    if (!DH_ID_RE.test(String(id || ''))) throw new DhStoreError(400, '数字人 ID 不合法', { code: 'INVALID_ID' });
    return path.join(libraryDir, `${id}.json`);
  }

  function sessionIdCheck(id) {
    if (!DH_SESSION_RE.test(String(id || ''))) throw new DhStoreError(400, '数字人会话 ID 不合法', { code: 'INVALID_SESSION' });
    return String(id);
  }

  function sessionDir(id) {
    return path.join(sessionsDir, sessionIdCheck(id));
  }

  function attemptDir(sessionId, attemptId) {
    if (!DH_ATTEMPT_RE.test(String(attemptId || ''))) throw new DhStoreError(400, '数字人视频 attempt ID 不合法', { code: 'INVALID_ATTEMPT' });
    return path.join(sessionDir(sessionId), 'attempts', String(attemptId));
  }

  function readIndex() {
    const index = readJson(indexFile, null);
    if (index && Array.isArray(index.entries)) {
      return { schema_version: index.schema_version || 'adcast.digital-human-index/1.0', next_seq: Number(index.next_seq) || 1, entries: index.entries };
    }
    return { schema_version: 'adcast.digital-human-index/1.0', next_seq: 1, entries: [] };
  }

  function writeIndex(index) {
    ensureDir(libraryDir);
    atomicWriteJson(indexFile, index);
  }

  function reconcileIndex() {
    const index = readIndex();
    if (!fs.existsSync(libraryDir)) return index;
    const seen = new Set(index.entries.map((entry) => entry.id));
    let changed = false;
    for (const name of fs.readdirSync(libraryDir)) {
      if (!/^DH\d{4,}\.json$/u.test(name)) continue;
      const id = name.replace(/\.json$/u, '');
      if (seen.has(id)) continue;
      const record = readJson(path.join(libraryDir, name), null);
      if (!record) continue;
      index.entries.push(indexEntry(record));
      seen.add(id);
      changed = true;
      index.next_seq = Math.max(index.next_seq, Number(id.replace(/^DH/u, '')) + 1);
    }
    if (changed) writeIndex(index);
    return index;
  }

  function init() {
    ensureDir(libraryDir);
    ensureDir(sessionsDir);
    reconcileIndex();
  }

  function get(id) {
    const record = readJson(recordPath(id), null);
    if (!record) throw new DhStoreError(404, `找不到数字人 ${id}`, { code: 'NOT_FOUND' });
    return record;
  }

  function publicRecord(record, { detail = false } = {}) {
    const promptText = String(record.video_prompt?.text || '');
    return {
      id: record.digital_human_id,
      kind: 'digital-human',
      status: record.status,
      display_name: record.display_name || '',
      base_tags: record.base_tags || {},
      fit: record.fit || {},
      created_at: record.created_at,
      updated_at: record.updated_at,
      imageRel: record.reference_image?.path || '',
      imageAvailable: Boolean(record.reference_image?.path),
      identity: record.identity || null,
      reference: record.reference_image || null,
      source: record.source || null,
      promptPreview: promptText.replace(/\s+/gu, ' ').slice(0, 240),
      videoPrompt: detail ? record.video_prompt || null : null,
    };
  }

  function list({ status = 'active', query = '', limit = 60, offset = 0 } = {}) {
    const index = readIndex();
    const q = String(query || '').trim().toLowerCase();
    const entries = index.entries
      .filter((entry) => (status === 'all' ? true : entry.status === status))
      .filter((entry) => (q ? flattenText([entry.id, entry.display_name, entry.identity?.description, entry.base_tags, entry.fit]).toLowerCase().includes(q) : true))
      .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
    const page = entries.slice(Math.max(0, Number(offset) || 0), Math.max(0, Number(offset) || 0) + Math.max(1, Math.min(100, Number(limit) || 60)));
    const items = [];
    for (const entry of page) {
      try {
        items.push(publicRecord(get(entry.id)));
      } catch {
        /* skip missing record */
      }
    }
    return { total: entries.length, offset: Number(offset) || 0, limit: Number(limit) || 60, items };
  }

  function archive(id) {
    const record = get(id);
    record.status = 'archived';
    record.updated_at = new Date().toISOString();
    atomicWriteJson(recordPath(id), record);
    const index = readIndex();
    const entry = index.entries.find((item) => item.id === id);
    if (entry) {
      entry.status = 'archived';
      writeIndex(index);
    }
    return record;
  }

  function findByDedup(dedupKey) {
    if (!dedupKey) return null;
    const index = reconcileIndex();
    const entry = index.entries.find((item) => item.status === 'active' && item.dedup_key === dedupKey);
    return entry ? get(entry.id) : null;
  }

  function putAssetFromFile(file, { ext = '.jpg', contentType = 'image/jpeg', width = null, height = null, timestampSeconds = null } = {}) {
    if (!fs.existsSync(file)) throw new DhStoreError(404, '参考帧文件不存在', { code: 'ASSET_MISSING' });
    const sha256 = sha256File(file);
    const extSafe = String(ext || '.jpg').startsWith('.') ? String(ext || '.jpg').toLowerCase() : `.${String(ext).toLowerCase()}`;
    const rel = `assets/${sha256.slice(0, 2)}/${sha256.slice(2, 4)}/${sha256}${extSafe}`;
    const abs = within(paths.globalWs, rel);
    if (fs.existsSync(abs)) {
      try {
        fs.unlinkSync(file);
      } catch {
        /* ignore */
      }
    } else {
      ensureDir(path.dirname(abs));
      try {
        fs.renameSync(file, abs);
      } catch {
        fs.copyFileSync(file, abs);
        try {
          fs.unlinkSync(file);
        } catch {
          /* ignore */
        }
      }
    }
    return {
      asset_id: `A${sha256.slice(0, 16)}`,
      path: rel,
      sha256,
      size_bytes: fs.statSync(abs).size,
      content_type: contentType,
      width,
      height,
      timestamp_seconds: timestampSeconds == null ? null : Number(timestampSeconds),
    };
  }

  function createTemplate({ displayName, baseTags, fit, referenceImage, videoPrompt, identity, source }) {
    if (!referenceImage?.sha256) throw new DhStoreError(400, '模板缺少参考帧', { code: 'INVALID_TEMPLATE' });
    const promptText = String(videoPrompt?.text || '').trim();
    if (!promptText) throw new DhStoreError(400, '模板缺少视频 prompt', { code: 'INVALID_TEMPLATE' });
    const dedupKey = sha256Text(`${referenceImage.sha256}\n${promptText}`);
    const index = reconcileIndex();
    const existing = findByDedup(dedupKey);
    if (existing) return { record: existing, deduped: true };
    let seq = Math.max(1, Number(index.next_seq) || 1);
    while (fs.existsSync(path.join(libraryDir, `DH${String(seq).padStart(4, '0')}.json`))) seq += 1;
    const id = `DH${String(seq).padStart(4, '0')}`;
    const now = new Date().toISOString();
    const record = {
      schema_version: 'adcast.digital-human/1.0',
      digital_human_id: id,
      status: 'active',
      display_name: String(displayName || id).trim(),
      base_tags: baseTags || {},
      fit: fit || {},
      reference_image: referenceImage,
      video_prompt: {
        text: promptText,
        source: videoPrompt?.source || 'video-attempt',
        validation: videoPrompt?.validation || null,
      },
      identity: identity || null,
      source: source || null,
      dedup_key: dedupKey,
      created_at: now,
      updated_at: now,
    };
    atomicWriteJson(recordPath(id), record);
    index.entries.push(indexEntry(record));
    index.next_seq = seq + 1;
    writeIndex(index);
    return { record, deduped: false };
  }

  function normalizeSession(session) {
    const out = session && typeof session === 'object' ? session : {};
    out.audio = out.audio || {};
    out.audio.status = out.audio.status || 'idle';
    out.audio.stale = Boolean(out.audio.stale);
    out.audio.subtitles = Array.isArray(out.audio.subtitles) ? out.audio.subtitles : [];
    out.video = out.video || {};
    out.video.attempts = Array.isArray(out.video.attempts) ? out.video.attempts : [];
    out.video.activeAttemptId = out.video.activeAttemptId || null;
    out.video.selectedAttemptId = out.video.selectedAttemptId || null;
    out.video.lastError = out.video.lastError || null;
    out.prompt = out.prompt || { final: '', validation: { ok: false }, warnings: [] };
    out.state = out.state || 'lines_ready';
    out.lines = String(out.lines || '');
    out.voice = String(out.voice || '').trim();
    const rawVideoModel = String(out.videoModel || '').trim();
    out.videoModel = /^[A-Za-z0-9._:/-]{1,80}$/u.test(rawVideoModel) ? rawVideoModel : '';
    out.voiceSha256 = typeof out.voiceSha256 === 'string' ? out.voiceSha256 : sha256Text(out.voice);
    out.audio.voiceSha256 = typeof out.audio.voiceSha256 === 'string' ? out.audio.voiceSha256 : sha256Text('');
    return out;
  }

  function createSession({ template, lines, prompt, promptValidation, voice = '', warnings = [] }) {
    const id = `${stamp()}-${shortId()}`;
    const dir = sessionDir(id);
    ensureDir(dir);
    ensureDir(path.join(dir, 'audio'));
    ensureDir(path.join(dir, 'attempts'));
    const now = new Date().toISOString();
    const snapshot = {
      digital_human_id: template.digital_human_id,
      display_name: template.display_name,
      base_tags: template.base_tags || {},
      fit: template.fit || {},
      identity: template.identity || null,
      reference_image: template.reference_image || null,
      video_prompt: template.video_prompt || null,
      source: template.source || null,
    };
    const session = normalizeSession({
      schema_version: 'adcast.digital-human-session/1.0',
      id,
      revision: 1,
      state: 'lines_ready',
      templateId: template.digital_human_id,
      templateSnapshot: snapshot,
      lines: String(lines || ''),
      linesSha256: sha256Text(String(lines || '')),
      voice: String(voice || '').trim(),
      voiceSha256: sha256Text(String(voice || '').trim()),
      videoModel: '',
      prompt: { final: prompt || '', validation: promptValidation || { ok: false }, warnings, updatedAt: now },
      audio: { status: 'idle', audioId: null, linesSha256: null, voiceSha256: sha256Text(''), stale: false, prompt: '', asset: null, subtitles: [], requestId: '', usage: null, error: null, startedAt: null, finishedAt: null },
      video: { attempts: [], activeAttemptId: null, selectedAttemptId: null, lastError: null },
      warnings,
      createdAt: now,
      updatedAt: now,
    });
    atomicWriteJson(path.join(dir, 'session.json'), session);
    return session;
  }

  function getSession(id) {
    const session = readJson(path.join(sessionDir(id), 'session.json'), null);
    if (!session) throw new DhStoreError(404, `找不到数字人会话 ${id}`, { code: 'NOT_FOUND' });
    return normalizeSession(session);
  }

  function saveSession(session) {
    const id = sessionIdCheck(session?.id);
    session.updatedAt = new Date().toISOString();
    session.revision = Number(session.revision || 1) + 1;
    atomicWriteJson(path.join(sessionDir(id), 'session.json'), normalizeSession(session));
    return session;
  }

  function updateSession(id, fn) {
    const session = getSession(id);
    fn(session);
    return saveSession(session);
  }

  function listSessions(limit = 30) {
    if (!fs.existsSync(sessionsDir)) return [];
    const items = [];
    for (const name of fs.readdirSync(sessionsDir)) {
      if (!DH_SESSION_RE.test(name)) continue;
      const session = readJson(path.join(sessionsDir, name, 'session.json'), null);
      if (!session) continue;
      items.push({
        id: session.id,
        state: session.state,
        templateId: session.templateId,
        displayName: session.templateSnapshot?.display_name || '',
        linesPreview: String(session.lines || '').slice(0, 100),
        audioStatus: session.audio?.status || 'idle',
        videoStatus: session.video?.attempts?.at(-1)?.status || null,
        updatedAt: session.updatedAt,
      });
    }
    items.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
    return items.slice(0, Math.max(1, Math.min(100, Number(limit) || 30)));
  }

  function recover() {
    init();
    if (!fs.existsSync(sessionsDir)) return { recovered: 0 };
    let recovered = 0;
    for (const name of fs.readdirSync(sessionsDir)) {
      if (!DH_SESSION_RE.test(name)) continue;
      const file = path.join(sessionsDir, name, 'session.json');
      const session = readJson(file, null);
      if (!session) continue;
      let changed = false;
      if (session.audio?.status === 'generating') {
        session.audio.status = session.audio.asset ? 'succeeded' : 'failed';
        session.audio.error = session.audio.asset
          ? null
          : { code: 'RESTARTED', message: '服务重启时配音还在生成，请重新生成', at: new Date().toISOString() };
        session.audio.finishedAt = new Date().toISOString();
        session.state = session.audio.asset ? 'audio_ready' : 'lines_ready';
        changed = true;
      }
      for (const attempt of session.video?.attempts || []) {
        if (['submitting', 'submitted', 'polling'].includes(attempt.status)) {
          attempt.status = 'unknown_after_restart';
          attempt.note = '服务重启，任务状态未知；taskId 已保留，可继续查询';
          changed = true;
        }
      }
      if (session.video?.activeAttemptId) {
        session.video.activeAttemptId = null;
        changed = true;
      }
      if (changed) {
        session.updatedAt = new Date().toISOString();
        atomicWriteJson(file, normalizeSession(session));
        recovered += 1;
      }
    }
    return { recovered };
  }

  function assetAbs(rel) {
    return within(paths.globalWs, rel);
  }

  function sessionAssetAbs(sessionId, rel) {
    return within(sessionDir(sessionId), rel);
  }

  return {
    paths,
    libraryDir,
    sessionsDir,
    init,
    recover,
    list,
    get,
    publicRecord,
    archive,
    findByDedup,
    putAssetFromFile,
    createTemplate,
    createSession,
    getSession,
    saveSession,
    updateSession,
    listSessions,
    sessionDir,
    attemptDir,
    assetAbs,
    sessionAssetAbs,
  };
}
