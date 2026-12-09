// adcast 生图/入库 pipeline：会话临时 workspace + casting 强制角色 + Wan/mock + 幂等入库。
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  BASE_TAG_FIELDS,
  DEFAULT_IMAGE_SIZE,
  DEFAULT_SCENE_SIZE,
  FIXED_NEGATIVE,
  REQUIRED_TAG_FIELDS,
  ensureDir,
  effectiveAdcast,
  sha256File,
  shortId,
  stamp,
  within,
} from './adcast-paths.mjs';
import { AdcastCliError } from './adcast-cli.mjs';
import {
  normalizeCompositeFraming,
  normalizeImageMode,
  normalizeVideoSceneMode,
  normalizeVideoShootStyle,
  normalizeVideoShootStyleCustom,
  parseVideoPromptSections,
  promptValidation,
  replaceVideoDialogues,
  videoPromptValidation,
} from './adcast-director.mjs';
import { createImageClient } from './adcast-image.mjs';
import { createVideoClient } from './adcast-video.mjs';
import { probeAsync, probeMediaAsync, sniff, trimAudioAsync } from './adcast-media.mjs';
import { refKind, refId } from './adcast-reference.mjs';
import { buildAdcastSpeechPrompt, createAudioClient } from './adcast-audio.mjs';
import {
  MAX_SPEECH_PROMPT_CHARS,
  REFERENCE_AUDIO_MAX_BYTES,
  REFERENCE_AUDIO_MAX_SECONDS,
  isReferenceAudioRejection,
  planSpeechVideo,
  speechInputs,
  speechMatchesSession,
} from './adcast-speech.mjs';

function labelsOf(baseTags) {
  const out = {};
  for (const field of BASE_TAG_FIELDS) {
    const value = baseTags?.[field];
    if (field === 'marks') {
      const list = (Array.isArray(value) ? value : [value]).map((item) => item?.label || item?.tag_id || item).filter(Boolean);
      if (list.length) out.marks = list;
    } else if (value && typeof value === 'object') {
      const label = value.label || value.tag_id;
      if (label) out[field] = label;
    } else if (value) {
      out[field] = String(value);
    }
  }
  return out;
}

function normalizeSize(text) {
  const size = String(text || DEFAULT_IMAGE_SIZE).trim();
  if (!/^\d{3,5}\*\d{3,5}$/.test(size)) throw new AdcastCliError('INVALID_INPUT', '尺寸格式应为 宽*高', { status: 400 });
  const [w, h] = size.split('*').map(Number);
  if (w * h < 589824 || w * h > 1638400) throw new AdcastCliError('INVALID_INPUT', '尺寸像素需在 589824–1638400 之间', { status: 400 });
  const ratio = w / h;
  if (ratio < 0.25 || ratio > 4) throw new AdcastCliError('INVALID_INPUT', '尺寸比例需在 1:4–4:1 之间', { status: 400 });
  return size;
}

function randomSeed() {
  return crypto.randomInt(1, 2 ** 31 - 1);
}

function extensionOf(file) {
  const ext = path.extname(file || '').toLowerCase();
  if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) return ext === '.jpeg' ? '.jpg' : ext;
  return '.png';
}

export function createAdcastPipeline({
  paths,
  store,
  cli,
  notify = () => {},
  audioClient = null,
  videoClient = null,
  imageClient = null,
  serializeSession = (session) => session,
}) {
  const activeSessions = new Set();
  const committing = new Set();
  const speechJobs = new Set();
  const imageClientFinal = imageClient || createImageClient(paths);
  const videoClientFinal = videoClient || createVideoClient(paths);
  const audioClientFinal = audioClient || createAudioClient(paths);
  const cancelledVideos = new Set();
  let wanActive = 0;
  let gptActive = 0;
  let videoActive = 0;
  const maxWan = Math.max(1, Number(process.env.ADCAST_MAX_WAN_JOBS) || 1);
  const maxGpt = Math.max(1, Number(process.env.ADCAST_MAX_GPT_IMAGE_JOBS) || 1);
  const maxVideo = Math.max(1, Number(process.env.ADCAST_MAX_VIDEO_JOBS) || 1);
  const videoPollMs = Math.max(3000, Number(process.env.ADCAST_VIDEO_POLL_SECONDS || 6) * 1000);
  const videoTimeoutMs = Math.max(60_000, Number(process.env.ADCAST_VIDEO_TIMEOUT_SECONDS || 1500) * 1000);

  function sessionDir(session) {
    return store.dirOf(session.id);
  }

  function workspaceOf(session) {
    return path.join(sessionDir(session), 'workspace');
  }

  function artifactsOf(session) {
    return path.join(sessionDir(session), 'artifacts');
  }

  function ensureLayout(session) {
    const dir = sessionDir(session);
    ensureDir(path.join(dir, 'workspace', 'refs'));
    ensureDir(path.join(dir, 'artifacts'));
    ensureDir(path.join(dir, 'prompts'));
    ensureDir(path.join(dir, 'attempts'));
    return dir;
  }

  function emit(session, extra = {}) {
    try {
      notify('adcast.session', {
        id: session.id,
        state: session.state,
        step: session.step,
        revision: session.revision,
        updatedAt: session.updatedAt,
        lastError: session.lastError || null,
        ...extra,
      });
    } catch {
      /* ignore */
    }
  }

  function emitAttempt(session, attempt) {
    try {
      notify('adcast.attempt', {
        sessionId: session.id,
        attemptId: attempt.attemptId,
        kind: attempt.kind || 'character',
        status: attempt.status,
        provider: attempt.provider,
        model: attempt.model || '',
        seed: attempt.seed,
        size: attempt.size || '',
        taskId: attempt.taskId || null,
        taskStatus: attempt.taskStatus || null,
        jobId: attempt.jobId || null,
        polls: attempt.polls || 0,
        asset: attempt.asset
          ? {
              rel: attempt.asset.rel,
              sha256: attempt.asset.sha256,
              width: attempt.asset.width,
              height: attempt.asset.height,
              provider: attempt.asset.provider,
              jobId: attempt.asset.jobId,
              url: attempt.asset.rel ? `/api/adcast/sessions/${session.id}/file?path=${encodeURIComponent(attempt.asset.rel)}` : null,
            }
          : null,
        error: attempt.error || null,
      });
    } catch {
      /* ignore */
    }
  }

  function emitVideo(session, attempt) {
    try {
      notify('adcast.video', {
        sessionId: session.id,
        attempt: {
          ...attempt,
          asset: attempt.asset
            ? {
                rel: attempt.asset.rel,
                sha256: attempt.asset.sha256,
                width: attempt.asset.width,
                height: attempt.asset.height,
                durationSeconds: attempt.asset.durationSeconds,
                bytes: attempt.asset.bytes,
                provider: attempt.asset.provider,
                url: `/api/adcast/sessions/${session.id}/file?path=${encodeURIComponent(attempt.asset.rel)}`,
              }
            : null,
          remoteUrl: undefined,
        },
      });
    } catch {
      /* ignore */
    }
  }

  function emitSpeech(session) {
    try {
      const speech = session.video?.speech || {};
      notify('adcast.speech', {
        sessionId: session.id,
        speech: {
          status: speech.status || 'idle',
          audioId: speech.audioId || null,
          stale: Boolean(speech.stale),
          durationSeconds: speech.asset?.durationSeconds || null,
          referenceDurationSeconds: speech.asset?.referenceDurationSeconds || null,
          truncated: Boolean(speech.asset?.truncated),
          error: speech.error || null,
        },
        session: serializeSession(session),
      });
    } catch {
      /* ignore */
    }
  }

  function emitLog(session, line) {
    try {
      notify('adcast.log', { sessionId: session.id, stream: 'cli', line: String(line || '').slice(0, 2000), at: new Date().toISOString() });
    } catch {
      /* ignore */
    }
  }

  function effectiveTags(session) {
    return session.reference?.overrideTags || labelsOf(session.reference?.snapshot?.base_tags);
  }

  function effectiveFit(session) {
    return session.reference?.overrideFit || session.reference?.snapshot?.fit || {};
  }

  function productForCasting(session) {
    const parsed = session.brief?.parsed || {};
    const inputProduct = session.input?.product || {};
    const out = {
      name: parsed.product_name || inputProduct.name || '',
      category: parsed.category || inputProduct.category || '',
      audience: parsed.audience || inputProduct.audience || session.input?.audience || '',
      platform: parsed.platform || inputProduct.platform || session.input?.platform || '',
      content_form: parsed.content_form || inputProduct.content_form || session.input?.contentForm || '',
      scene: inputProduct.scene || '',
    };
    if (Array.isArray(parsed.selling_points) && parsed.selling_points.length) out.selling_points = parsed.selling_points;
    for (const key of Object.keys(out)) if (!out[key]) delete out[key];
    return out;
  }

  function briefForCasting(session) {
    const parsed = session.brief?.parsed || {};
    const bits = [
      session.input?.briefText || '',
      parsed.product_name ? `产品：${parsed.product_name}` : '',
      parsed.audience ? `人群：${parsed.audience}` : '',
      parsed.visual_direction ? `视觉方向：${parsed.visual_direction}` : '',
      parsed.facts?.length ? `事实：${parsed.facts.join('；')}` : '',
    ].filter(Boolean);
    return bits.join('\n') || '口播角色参考资产。';
  }

  async function prepare(session) {
    const ref = session.reference;
    const kind = refKind(ref);
    const id = refId(ref);
    if (!id) throw new AdcastCliError('INVALID_INPUT', '还没有选择参考素材或角色', { status: 400 });
    const { record } = store.getRecord(kind, id);
    if (record.status !== 'active') throw new AdcastCliError('NOT_FOUND', `参考${kind === 'character' ? '角色' : '素材'} ${id} 已归档`, { status: 404 });
    if (kind === 'material' && record.kind === 'video' && !record.frame?.path) {
      throw new AdcastCliError('NOT_FOUND', '这条视频素材还没有可用的口播帧', { status: 404 });
    }
    const rel = store.recordImageRel(record, kind);
    if (!rel) throw new AdcastCliError('NOT_FOUND', '参考素材或角色没有图片', { status: 404 });
    const src = within(paths.globalWs, rel);
    if (!fs.existsSync(src)) throw new AdcastCliError('NOT_FOUND', '参考图文件不存在', { status: 404 });

    const dir = ensureLayout(session);
    const ws = workspaceOf(session);
    const refExt = extensionOf(src);
    const refCopy = path.join(ws, 'refs', `ref${refExt}`);
    ensureDir(path.dirname(refCopy));
    fs.copyFileSync(src, refCopy);
    cli.ensureWorkspace(ws, `adcast-session-${session.id}`);

    const tags = effectiveTags(session);
    const key = `${kind}:${id}:${JSON.stringify(tags)}`;
    const legacyKey = kind === 'material' ? `${id}:${JSON.stringify(tags)}` : '';
    const preparedKey = session.workspace?.preparedKey;
    if ((preparedKey === key || (legacyKey && preparedKey === legacyKey)) && session.workspace.materialId && session.workspace.characterId) {
      return session.workspace;
    }

    const missing = REQUIRED_TAG_FIELDS.filter((field) => !tags[field]);
    if (missing.length) throw new AdcastCliError('INVALID_INPUT', `参考标签缺少：${missing.join('、')}`, { status: 400 });
    const fit = effectiveFit(session);

    emitLog(session, `准备会话 workspace：${path.basename(ws)}`);
    const added = cli.ok((await cli.runAsync(
      [
        'materials', 'add',
        '--file', refCopy,
        ...cli.tagArgs(tags),
        ...cli.fitArgs(fit),
        '--name', String(ref.snapshot?.display_name || record.display_name || id),
        '--merge-tags',
      ],
      { workspace: ws, artifactsDir: artifactsOf(session), timeout: 120_000 },
    )).payload);
    const materialId = added.data?.material_id;
    if (!materialId) throw new AdcastCliError('INTERNAL', 'materials add 没有返回 material_id', { status: 502 });

    const produced = cli.ok((await cli.runAsync(
      [
        'characters', 'produce',
        '--material', materialId,
        ...cli.tagArgs(tags),
        ...cli.fitArgs(fit),
        '--name', `adcast-session-${session.id}`,
        '--merge-tags',
      ],
      { workspace: ws, artifactsDir: artifactsOf(session), timeout: 120_000 },
    )).payload);
    const characterId = produced.data?.character_id;
    if (!characterId) throw new AdcastCliError('INTERNAL', 'characters produce 没有返回 character_id', { status: 502 });

    session.workspace = { preparedKey: key, materialId, characterId, runId: null };
    store.save(session);
    return session.workspace;
  }

  async function castingRun(session, attempt) {
    const ws = workspaceOf(session);
    const briefFile = path.join(sessionDir(session), 'prompts', `brief-${attempt.attemptId}.txt`);
    fs.writeFileSync(briefFile, briefForCasting(session), 'utf8');
    const product = productForCasting(session);
    const tags = effectiveTags(session);
    const payload = cli.ok((await cli.runAsync(
      [
        'casting', 'run',
        '--brief-file', briefFile,
        '--product-json', JSON.stringify(product),
        '--character', session.workspace.characterId,
        '--top-k', '1',
        ...cli.tagArgs(tags),
      ],
      { workspace: ws, artifactsDir: artifactsOf(session), timeout: 120_000 },
    )).payload);
    const data = payload.data || {};
    const status = String(data.status || '');
    if (!['ready', 'low_confidence'].includes(status)) {
      const hints = (payload.next_actions || []).join('；');
      throw new AdcastCliError('NO_MATCH', `选角未就绪：${status || 'unknown'}${hints ? `（${hints}）` : ''}`, {
        status: 422,
        hint: hints,
      });
    }
    const runId = data.run_id || payload.run_id;
    if (!runId) throw new AdcastCliError('INTERNAL', 'casting run 没有返回 run_id', { status: 502 });
    attempt.runId = runId;
    attempt.characterId = data.selected_character_id || session.workspace.characterId;
    store.saveAttempt(session, attempt);
    if (data.selected_character_id && data.selected_character_id !== session.workspace.characterId) {
      store.appendOp(session.id, `选角选中了 ${data.selected_character_id}，不是工作角色 ${session.workspace.characterId}`);
      session.workspace.characterId = data.selected_character_id;
    }
    return runId;
  }

  function pickAsset(payload) {
    const data = payload.data || {};
    if (data.status === 'generated' && data.asset) return { asset: data.asset, jobId: data.job_id, cached: Boolean(data.cached), state: 'generated' };
    if (data.status === 'ok') {
      const item = (data.items || [])[0] || {};
      if (item.status === 'generated' && item.asset) return { asset: item.asset, jobId: item.job_id, cached: Boolean(item.cached), state: 'generated' };
      if (item.status === 'submitted' || item.status === 'running') return { jobId: item.job_id, state: 'submitted', item };
      if (item.status === 'failed') return { state: 'failed', error: item.error || '生成失败', jobId: item.job_id };
      return { state: 'unknown', item };
    }
    if (data.status === 'submitted' || data.status === 'running') return { jobId: data.job_id || data.jobId, state: 'submitted' };
    if (data.status === 'failed') return { state: 'failed', error: data.error || data.note || '生成失败', jobId: data.job_id };
    return { state: 'unknown', data };
  }

  async function generateOnce(session, attempt) {
    const ws = workspaceOf(session);
    const payload = cli.ok((await cli.runAsync(
      [
        'images', 'generate',
        '--run', attempt.runId,
        '--character', attempt.characterId,
        '--prompt', attempt.prompt,
        '--size', attempt.size,
        '--seed', String(attempt.seed),
        '--provider', attempt.provider,
        '--wait-seconds', '0',
      ],
      { workspace: ws, artifactsDir: artifactsOf(session), timeout: 180_000 },
    )).payload);
    return pickAsset(payload);
  }

  async function pollOnce(session, attempt) {
    const ws = workspaceOf(session);
    const payload = cli.ok((await cli.runAsync(
      ['images', 'poll', '--run', attempt.runId, '--job-id', attempt.jobId, '--wait-seconds', '60'],
      { workspace: ws, artifactsDir: artifactsOf(session), timeout: 120_000 },
    )).payload);
    return pickAsset(payload);
  }

  function persistAsset(session, attempt, asset) {
    const source = String(asset?.local_path || '');
    if (!source || !fs.existsSync(source)) {
      throw new AdcastCliError('INTERNAL', `生成图文件不存在：${source || '（空）'}`, { status: 502 });
    }
    const dir = ensureDir(path.join(sessionDir(session), 'attempts', attempt.attemptId));
    const ext = extensionOf(source);
    const dest = path.join(dir, `result${ext}`);
    if (path.resolve(source) !== path.resolve(dest)) fs.copyFileSync(source, dest);
    const sha = sha256File(dest);
    attempt.asset = {
      rel: `attempts/${attempt.attemptId}/result${ext}`,
      localPath: dest,
      sha256: sha,
      width: asset?.width ?? null,
      height: asset?.height ?? null,
      provider: attempt.provider,
      jobId: attempt.jobId,
    };
    attempt.status = 'succeeded';
    attempt.finishedAt = new Date().toISOString();
    attempt.error = null;
    attempt.assetUrl = `/api/adcast/sessions/${session.id}/file?path=${encodeURIComponent(attempt.asset.rel)}`;
    store.saveAttempt(session, attempt);
    session.generation.selectedAttemptId = session.generation.selectedAttemptId || attempt.attemptId;
    session.state = 'preview_ready';
    session.lastError = null;
    store.save(session);
    emitAttempt(session, attempt);
    emit(session);
    return attempt;
  }

  function attemptRel(attempt, file) {
    return `attempts/${attempt.attemptId}/${file}`;
  }

  function referenceImagePath(session) {
    const kind = refKind(session.reference);
    const id = refId(session.reference);
    if (!id) throw new AdcastCliError('REFERENCE_REQUIRED', '还没有选参考素材或角色', { status: 422 });
    try {
      const { record } = store.getRecord(kind, id);
      if (record.status !== 'active') throw new Error('参考已归档');
      if (kind === 'material' && record.kind === 'video' && !record.frame?.path) throw new Error('视频素材还没有可用的口播帧');
      const file = store.imageAbs(kind, id);
      if (!fs.existsSync(file)) throw new Error('文件不存在');
      return file;
    } catch (error) {
      throw new AdcastCliError('REFERENCE_REQUIRED', `参考图不可用：${error.message}`, { status: 422 });
    }
  }

  async function runGptCharacter(session, attempt) {
    attempt.status = 'submitting';
    store.saveAttempt(session, attempt);
    store.save(session);
    emitAttempt(session, attempt);
    const ref = referenceImagePath(session);
    const dest = path.join(ensureDir(path.join(sessionDir(session), 'attempts', attempt.attemptId)), 'result.png');
    emitLog(session, `gpt-image-2 edit：${attempt.size}，参考 ${path.basename(ref)}`);
    const result = await imageClientFinal.edit({
      imagePath: ref,
      prompt: attempt.prompt,
      size: attempt.size,
      dest,
      sizeKind: attempt.imageMode === 'single' ? 'scene' : 'character',
    });
    attempt.model = result.model;
    attempt.asset = {
      rel: attemptRel(attempt, 'result.png'),
      localPath: dest,
      sha256: result.sha256,
      width: result.width,
      height: result.height,
      provider: 'gpt-image',
      model: result.model,
    };
    attempt.assetUrl = `/api/adcast/sessions/${session.id}/file?path=${encodeURIComponent(attempt.asset.rel)}`;
    attempt.status = 'succeeded';
    attempt.finishedAt = new Date().toISOString();
    attempt.error = null;
    store.saveAttempt(session, attempt);
    session.generation.selectedAttemptId = session.generation.selectedAttemptId || attempt.attemptId;
    session.state = 'preview_ready';
    session.lastError = null;
    store.save(session);
    emitAttempt(session, attempt);
    emit(session);
    return attempt;
  }

  function makeMockScene(session, attempt, dest) {
    const ref = referenceImagePath(session);
    const [w, h] = attempt.size.split('*').map(Number);
    const r = spawnSync(
      'ffmpeg',
      ['-hide_banner', '-y', '-i', ref, '-vf', `scale=${w}:${h}`, '-frames:v', '1', dest],
      { windowsHide: true, timeout: 60_000, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 },
    );
    if (r.error || r.status !== 0 || !fs.existsSync(dest)) fs.copyFileSync(ref, dest);
  }

  async function runMockComposite(session, attempt) {
    try {
      attempt.status = 'submitting';
      store.saveAttempt(session, attempt);
      store.save(session);
      emitAttempt(session, attempt);
      const dest = path.join(ensureDir(path.join(sessionDir(session), 'attempts', attempt.attemptId)), 'result.png');
      makeMockScene(session, attempt, dest);
      const info = await probeAsync(dest);
      attempt.model = 'mock';
      attempt.asset = {
        rel: attemptRel(attempt, 'result.png'),
        localPath: dest,
        sha256: sha256File(dest),
        width: info?.width ?? null,
        height: info?.height ?? null,
        provider: 'mock',
        model: 'mock',
      };
      attempt.assetUrl = `/api/adcast/sessions/${session.id}/file?path=${encodeURIComponent(attempt.asset.rel)}`;
      attempt.status = 'succeeded';
      attempt.finishedAt = new Date().toISOString();
      attempt.error = null;
      store.saveAttempt(session, attempt);
      session.generation.selectedAttemptId = session.generation.selectedAttemptId || attempt.attemptId;
      session.state = 'preview_ready';
      session.lastError = null;
      store.save(session);
      emitAttempt(session, attempt);
      emit(session);
      return attempt;
    } catch (error) {
      attempt.status = 'failed';
      attempt.error = String(error.message || error);
      attempt.finishedAt = new Date().toISOString();
      store.saveAttempt(session, attempt);
      session.generation.activeAttemptId = null;
      session.state = session.generation.attempts.some((item) => item.status === 'succeeded') ? 'preview_ready' : 'prompt_ready';
      session.lastError = {
        code: error.code || 'COMPOSITE_MOCK_FAILED',
        message: attempt.error,
        hint: error.hint || '',
        at: new Date().toISOString(),
      };
      store.save(session);
      emitAttempt(session, attempt);
      emit(session);
      return attempt;
    }
  }

  async function runSceneAttempt(session, attempt) {
    try {
      attempt.status = 'submitting';
      store.saveAttempt(session, attempt);
      store.save(session);
      emitAttempt(session, attempt);
      const dest = path.join(ensureDir(path.join(sessionDir(session), 'attempts', attempt.attemptId)), 'scene.png');
      let result;
      if (attempt.provider === 'mock') {
        makeMockScene(session, attempt, dest);
        const info = await probeAsync(dest);
        result = { path: dest, sha256: sha256File(dest), width: info?.width ?? null, height: info?.height ?? null, model: 'mock' };
      } else {
        result = await imageClientFinal.generate({ prompt: attempt.prompt, size: attempt.size, dest });
      }
      attempt.model = result.model;
      attempt.asset = {
        rel: attemptRel(attempt, 'scene.png'),
        localPath: dest,
        sha256: result.sha256,
        width: result.width,
        height: result.height,
        provider: attempt.provider,
        model: result.model,
      };
      attempt.assetUrl = `/api/adcast/sessions/${session.id}/file?path=${encodeURIComponent(attempt.asset.rel)}`;
      attempt.status = 'succeeded';
      attempt.finishedAt = new Date().toISOString();
      attempt.error = null;
      store.saveAttempt(session, attempt);
      session.sceneGeneration.selectedSceneAttemptId = session.sceneGeneration.selectedSceneAttemptId || attempt.attemptId;
      store.save(session);
      emitAttempt(session, attempt);
      return attempt;
    } catch (error) {
      attempt.status = 'failed';
      attempt.error = String(error.message || error);
      attempt.finishedAt = new Date().toISOString();
      store.saveAttempt(session, attempt);
      session.sceneGeneration.lastError = { code: error.code || 'SCENE_GENERATE_FAILED', message: attempt.error, hint: error.hint || '', at: new Date().toISOString() };
      store.save(session);
      emitAttempt(session, attempt);
      return attempt;
    }
  }

  function normalizeAnySize(text, fallback = DEFAULT_IMAGE_SIZE) {
    const size = String(text || fallback).trim();
    if (!/^\d{3,5}\*\d{3,5}$/.test(size)) throw new AdcastCliError('INVALID_INPUT', '尺寸格式应为 宽*高', { status: 400 });
    return size;
  }

  async function generateScene(session, { size, provider, prompt } = {}) {
    const cfg = effectiveAdcast(paths);
    if (session.sceneGeneration.activeAttemptId) throw new AdcastCliError('CONFLICT', '场景图还在生成', { status: 409 });
    if (activeSessions.has(session.id) || committing.has(session.id)) throw new AdcastCliError('CONFLICT', '这个会话正在执行其它操作', { status: 409 });
    const text = String(prompt || session.scenePrompt?.final || '').trim();
    if (!text) throw new AdcastCliError('INVALID_INPUT', '场景 prompt 还没有生成', { status: 400 });
    const selectedProvider = provider === 'mock' ? 'mock' : 'gpt-image';
    if (selectedProvider === 'gpt-image') {
      if (!imageClientFinal.ready()) throw new AdcastCliError('MISSING_CONFIG', '场景图需要 gpt-image-2 的 Base URL / Key', { status: 400 });
      if (gptActive >= maxGpt) throw new AdcastCliError('RATE_LIMITED', `已有 ${gptActive} 个 gpt-image 任务在跑`, { status: 429 });
    }
    const attempt = {
      attemptId: `S${stamp()}-${shortId()}`,
      kind: 'scene',
      status: 'queued',
      provider: selectedProvider,
      model: selectedProvider === 'gpt-image' ? cfg.gptImageModel : 'mock',
      seed: null,
      size: normalizeAnySize(size || cfg.sceneSize || DEFAULT_SCENE_SIZE, DEFAULT_SCENE_SIZE),
      prompt: text,
      promptSha: crypto.createHash('sha256').update(text).digest('hex'),
      asset: null,
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    session.sceneGeneration.attempts.push(attempt);
    session.sceneGeneration.activeAttemptId = attempt.attemptId;
    store.save(session);
    store.saveAttempt(session, attempt);
    emitAttempt(session, attempt);

    activeSessions.add(session.id);
    if (selectedProvider === 'gpt-image') gptActive += 1;
    try {
      return await runSceneAttempt(session, attempt);
    } finally {
      activeSessions.delete(session.id);
      if (selectedProvider === 'gpt-image') gptActive = Math.max(0, gptActive - 1);
      session.sceneGeneration.activeAttemptId = null;
      store.save(session);
    }
  }

  async function generateAll(session, { provider, size, seed, scope = 'both' } = {}) {
    if (normalizeImageMode(session.imageMode) === 'single') {
      return generate(session, {
        provider,
        size,
        seed,
        imageMode: 'single',
        framing: session.compositeFraming,
      });
    }
    const character = await generate(session, { provider, size, seed });
    if (scope === 'both' && character?.status === 'succeeded' && session.scenePrompt?.final) {
      const cfg = effectiveAdcast(paths);
      await generateScene(session, {
        size: cfg.sceneSize || DEFAULT_SCENE_SIZE,
        provider: provider === 'mock' ? 'mock' : 'gpt-image',
      }).catch(() => {});
    }
    return character;
  }

  async function runAttempt(session, attempt) {
    try {
      if (attempt.imageMode === 'single' && attempt.provider === 'mock') return await runMockComposite(session, attempt);
      if (attempt.provider === 'gpt-image') return await runGptCharacter(session, attempt);
      attempt.status = 'preparing';
      store.saveAttempt(session, attempt);
      emitAttempt(session, attempt);
      await prepare(session);
      attempt.status = 'submitting';
      store.saveAttempt(session, attempt);
      const runId = await castingRun(session, attempt);
      session.workspace.runId = runId;
      store.save(session);
      emitLog(session, `casting run ${runId}；开始生图（${attempt.provider}，seed ${attempt.seed}）`);
      let result = await generateOnce(session, attempt);
      if (result.state === 'generated' && result.cached && attempt.polls === 0) {
        attempt.seed = randomSeed();
        store.saveAttempt(session, attempt);
        emitLog(session, `生图命中缓存，换 seed ${attempt.seed} 重试一次`);
        result = await generateOnce(session, attempt);
      }
      if (result.jobId && !attempt.jobId) attempt.jobId = result.jobId;
      if (result.state === 'submitted') {
        attempt.status = 'submitted';
        store.saveAttempt(session, attempt);
        emitAttempt(session, attempt);
        for (let i = 0; i < 3 && result.state === 'submitted'; i += 1) {
          attempt.polls = (attempt.polls || 0) + 1;
          attempt.status = 'polling';
          store.saveAttempt(session, attempt);
          emitAttempt(session, attempt);
          result = await pollOnce(session, attempt);
          if (result.jobId && !attempt.jobId) attempt.jobId = result.jobId;
        }
      }
      if (result.state === 'generated') {
        persistAsset(session, attempt, result.asset);
        return attempt;
      }
      if (result.state === 'submitted') {
        attempt.status = 'submitted';
        attempt.note = '还在生成；稍后点“继续查询”，不要重复提交。';
        attempt.finishedAt = null;
        store.saveAttempt(session, attempt);
        session.generation.activeAttemptId = null;
        session.state = session.generation.attempts.some((item) => item.status === 'succeeded') ? 'preview_ready' : 'prompt_ready';
        store.save(session);
        emitAttempt(session, attempt);
        emit(session);
        return attempt;
      }
      throw new AdcastCliError('PROVIDER_ERROR', result.error || '生图失败', { status: 502 });
    } catch (error) {
      attempt.status = 'failed';
      attempt.error = String(error.message || error);
      attempt.finishedAt = new Date().toISOString();
      store.saveAttempt(session, attempt);
      session.generation.activeAttemptId = null;
      session.state = session.generation.attempts.some((item) => item.status === 'succeeded') ? 'preview_ready' : 'prompt_ready';
      session.lastError = {
        code: error.code || 'GENERATE_FAILED',
        message: attempt.error,
        hint: error.hint || '',
        at: new Date().toISOString(),
      };
      store.save(session);
      emitAttempt(session, attempt);
      emit(session);
      return attempt;
    }
  }

  async function generate(session, { provider, size, seed, imageMode, framing } = {}) {
    if (session.generation.activeAttemptId) {
      throw new AdcastCliError('CONFLICT', '这个会话已有生成任务在跑', { status: 409 });
    }
    if (activeSessions.has(session.id) || committing.has(session.id)) {
      throw new AdcastCliError('CONFLICT', '这个会话正在执行其它操作', { status: 409 });
    }
    const cfg = effectiveAdcast(paths);
    const singleMode = normalizeImageMode(imageMode || session.imageMode) === 'single';
    if (singleMode && provider === 'wan') {
      throw new AdcastCliError('INVALID_INPUT', '单图模式只支持 gpt-image 或 mock，不支持旧 Wan 生图', { status: 400 });
    }
    const selectedProvider = singleMode
      ? (provider === 'mock' ? 'mock' : 'gpt-image')
      : ['gpt-image', 'wan', 'mock'].includes(provider) ? provider : 'gpt-image';
    if (selectedProvider === 'gpt-image') {
      if (!imageClientFinal.ready()) {
        throw new AdcastCliError('MISSING_CONFIG', 'gpt-image-2 还没有配置 Base URL / Key', {
          status: 400,
          hint: '在 3040「生图设置 → 生图（gpt-image-2）」里填写，或改用 mock。',
        });
      }
      if (gptActive >= maxGpt) throw new AdcastCliError('RATE_LIMITED', `已有 ${gptActive} 个 gpt-image 任务在跑`, { status: 429 });
    }
    if (selectedProvider === 'wan') {
      if (!cfg.apiKey) throw new AdcastCliError('MISSING_CONFIG', '真实生图需要 DashScope API Key', { status: 400, hint: '先在生图设置里填写 Key，或改用 mock。' });
      if (!cfg.baseUrl) throw new AdcastCliError('MISSING_CONFIG', '真实生图需要 DashScope Base URL', { status: 400, hint: '先在生图设置里填写工作区地址。' });
      if (wanActive >= maxWan) throw new AdcastCliError('RATE_LIMITED', `已有 ${wanActive} 个真实生图任务在跑，稍后再试`, { status: 429 });
    }
    if (!session.prompt?.final) throw new AdcastCliError('INVALID_INPUT', 'prompt 还没有生成', { status: 400 });
    const attempt = {
      attemptId: `A${stamp()}-${shortId()}`,
      kind: 'character',
      status: 'queued',
      provider: selectedProvider,
      model: selectedProvider === 'gpt-image' ? cfg.gptImageModel : selectedProvider === 'wan' ? cfg.model : 'mock',
      seed: Number.isFinite(seed) ? Number(seed) : randomSeed(),
      size:
        selectedProvider === 'gpt-image' || singleMode
          ? normalizeAnySize(size || session.prompt?.size || (singleMode ? cfg.sceneSize : cfg.imageSize) || (singleMode ? DEFAULT_SCENE_SIZE : undefined))
          : normalizeSize(size || session.prompt?.size || session.size || cfg.imageSize),
      imageMode: singleMode ? 'single' : 'separate',
      compositeFraming: singleMode ? normalizeCompositeFraming(framing || session.compositeFraming) : '',
      sourceMode: singleMode ? 'composite' : '',
      runId: null,
      characterId: null,
      jobId: null,
      taskId: null,
      prompt: session.prompt.final,
      promptSha: crypto.createHash('sha256').update(session.prompt.final).digest('hex'),
      polls: 0,
      cached: false,
      asset: null,
      error: null,
      note: '',
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    session.generation.attempts.push(attempt);
    session.generation.activeAttemptId = attempt.attemptId;
    session.state = 'generating';
    session.lastError = null;
    store.save(session);
    store.saveAttempt(session, attempt);
    emitAttempt(session, attempt);
    emit(session);

    activeSessions.add(session.id);
    if (selectedProvider === 'wan') wanActive += 1;
    if (selectedProvider === 'gpt-image') gptActive += 1;
    try {
      return await runAttempt(session, attempt);
    } finally {
      activeSessions.delete(session.id);
      if (selectedProvider === 'wan') wanActive = Math.max(0, wanActive - 1);
      if (selectedProvider === 'gpt-image') gptActive = Math.max(0, gptActive - 1);
      session.generation.activeAttemptId = null;
      store.save(session);
      emit(session);
    }
  }

  function videoInputs(session, characterAttemptId, sceneAttemptId) {
    const singleMode = normalizeImageMode(session.imageMode) === 'single';
    const char =
      (session.generation.attempts || []).find((item) => item.attemptId === (characterAttemptId || session.generation.selectedAttemptId)) ||
      [...(session.generation.attempts || [])].reverse().find((item) => item.status === 'succeeded');
    if (!char || char.status !== 'succeeded' || !char.asset?.rel) {
      throw new AdcastCliError(
        'REFERENCE_REQUIRED',
        singleMode ? '还没有可用的合成图，先生成并选中单图结果' : '还没有可用的角色图，先生成并选中角色结果',
        { status: 422 },
      );
    }
    const charPath = within(sessionDir(session), char.asset.rel);
    if (!fs.existsSync(charPath)) {
      throw new AdcastCliError('REFERENCE_REQUIRED', singleMode ? '合成图文件不存在' : '角色图文件不存在', { status: 422 });
    }
    if (singleMode) {
      return {
        imageMode: 'single',
        composite: char,
        compositePath: charPath,
        char,
        charPath,
        scene: null,
        scenePath: null,
      };
    }
    const scene =
      (session.sceneGeneration.attempts || []).find(
        (item) => item.attemptId === (sceneAttemptId || session.sceneGeneration.selectedSceneAttemptId),
      ) || [...(session.sceneGeneration.attempts || [])].reverse().find((item) => item.status === 'succeeded');
    if (!scene || scene.status !== 'succeeded' || !scene.asset?.rel) {
      throw new AdcastCliError('REFERENCE_REQUIRED', '还没有可用的场景图，先生成并选中场景结果', { status: 422 });
    }
    const scenePath = within(sessionDir(session), scene.asset.rel);
    if (!fs.existsSync(scenePath)) {
      throw new AdcastCliError('REFERENCE_REQUIRED', '场景图文件不存在', { status: 422 });
    }
    return { imageMode: 'separate', char, scene, charPath, scenePath };
  }

  function applyVideoSettings(session, opts = {}) {
    if (!session.video) session.video = {};
    const cfg = effectiveAdcast(paths);
    const current = session.video.settings || {};
    const raw = opts.settings && typeof opts.settings === 'object' ? opts.settings : opts;
    const durationValue = Number(raw.duration);
    const duration = Number.isFinite(durationValue) && durationValue > 0
      ? Math.max(2, Math.min(30, Math.round(durationValue)))
      : Math.max(2, Math.min(30, Math.round(Number(current.duration) || cfg.videoDuration || 10)));
    const ratio = ['16:9', '9:16', '1:1'].includes(raw.ratio) ? raw.ratio : current.ratio || cfg.videoRatio || '16:9';
    const resolution = ['720P'].includes(raw.resolution) ? raw.resolution : current.resolution || cfg.videoResolution || '720P';
    const audio = raw.audio === undefined ? current.audio !== false : Boolean(raw.audio);
    const useSpeechReference = raw.useSpeechReference === undefined
      ? current.useSpeechReference === true
      : raw.useSpeechReference === true;
    const sceneMode = normalizeVideoSceneMode(raw.sceneMode === undefined ? current.sceneMode : raw.sceneMode);
    const shootStyle = normalizeVideoShootStyle(raw.shootStyle === undefined ? current.shootStyle : raw.shootStyle);
    const shootStyleCustom = normalizeVideoShootStyleCustom(
      raw.shootStyleCustom === undefined ? current.shootStyleCustom : raw.shootStyleCustom,
    );
    let videoModel;
    if (raw.videoModel === undefined) {
      // 未传：保留当前会话选择；空字符串表示跟随全局设置。
      videoModel = String(current.videoModel || '').trim() || cfg.videoModel;
    } else {
      const requestedModel = String(raw.videoModel || '').trim();
      videoModel = requestedModel
        ? (/^[A-Za-z0-9._:/-]{1,80}$/u.test(requestedModel) ? requestedModel : (current.videoModel || cfg.videoModel))
        : '';
    }
    session.video.settings = {
      duration,
      ratio,
      resolution,
      audio,
      useSpeechReference,
      sceneMode,
      shootStyle,
      shootStyleCustom,
      videoModel,
    };
    return session.video.settings;
  }

  // 同步 preflight：路由必须在启动后台 promise 之前调用，保证 409 能作为 HTTP 状态返回。
  function preflightVideo(session, opts = {}) {
    if (session.state !== 'committed') {
      throw new AdcastCliError('INVALID_STATE', '先完成角色入库（第 7 步）再生成视频', { status: 409 });
    }
    if (!opts.confirmed) {
      throw new AdcastCliError(
        'INVALID_INPUT',
        normalizeImageMode(session.imageMode) === 'single' ? '请先确认使用当前合成参考图' : '请先确认使用当前角色图和场景图',
        { status: 400 },
      );
    }
    if (videoActive >= maxVideo) throw new AdcastCliError('RATE_LIMITED', `已有 ${videoActive} 个视频任务在跑`, { status: 429 });
    if (session.video?.activeAttemptId) throw new AdcastCliError('CONFLICT', '这个会话已有视频任务在跑', { status: 409 });
    if (speechJobs.has(session.id)) throw new AdcastCliError('CONFLICT', '配音正在生成，请稍后再生成视频', { status: 409 });
    const text = String(opts.prompt || session.video?.prompt?.final || '').trim();
    if (!text) throw new AdcastCliError('INVALID_INPUT', '视频 prompt 还没有生成', { status: 400 });
    const validation = videoPromptValidation(text);
    if (!validation.ok) {
      throw new AdcastCliError('INVALID_INPUT', `视频 prompt 缺少六段式标题：${validation.missing.join('、') || '内容'}`, { status: 400 });
    }
    const settings = applyVideoSettings(session, opts);
    const inputs = videoInputs(session, opts.characterAttemptId, opts.sceneAttemptId);
    const speech = speechInputs(session, { promptText: text, characterAttemptId: inputs.char.attemptId });
    const useSpeechReference = settings.useSpeechReference === true;
    const nativeMode = !useSpeechReference || speech.multiSpeaker || speech.ambiguous || speech.reason === 'no-lines';
    let audioMode = 'wan-native';
    let referenceAbs = null;
    let plan = null;
    let submittedPrompt = text;
    let duration = settings.duration;
    if (!nativeMode) {
      if (!speech.eligible) {
        throw new AdcastCliError('INVALID_INPUT', '当前视频 prompt 没有可用的单人台词分段', { status: 400 });
      }
      if (!speechMatchesSession(session, { promptText: text, characterAttemptId: inputs.char.attemptId })) {
        const stale = session.video?.speech?.status === 'succeeded';
        throw new AdcastCliError(
          stale ? 'SPEECH_STALE' : 'SPEECH_REQUIRED',
          stale ? '台词、角色或配音描述已改，请重新生成配音' : '先生成配音，再生成视频',
          { status: 409, hint: '第 8 步「台词配音」→「生成配音」' },
        );
      }
      const asset = session.video.speech.asset;
      const rel = asset.referenceRel || asset.rel;
      if (!rel) throw new AdcastCliError('SPEECH_FILE_MISSING', '配音文件不存在，请重新生成配音', { status: 409 });
      referenceAbs = within(sessionDir(session), rel);
      if (!fs.existsSync(referenceAbs)) {
        throw new AdcastCliError('SPEECH_FILE_MISSING', '参考配音文件不存在，请重新生成配音', { status: 409 });
      }
      const bytes = Number(asset.referenceBytes || fs.statSync(referenceAbs).size);
      const referenceDuration = Number(asset.referenceDurationSeconds || asset.durationSeconds);
      if (!(referenceDuration > 0) || referenceDuration > REFERENCE_AUDIO_MAX_SECONDS + 0.001 || bytes > REFERENCE_AUDIO_MAX_BYTES) {
        throw new AdcastCliError('SPEECH_INVALID', '参考配音超出 Wan 限制（1–15 秒 / ≤15MB），请重新生成', {
          status: 422,
          hint: '缩短台词或重新生成配音',
        });
      }
      plan = planSpeechVideo(referenceDuration);
      duration = plan.videoSeconds;
      audioMode = 'reference';
      // Audio 1 提示由 replaceVideoDialogues 的 audioReference:true 自动追加，只出现一次。
      submittedPrompt = replaceVideoDialogues(text, speech.displayLines, {
        requireLines: false,
        audioReference: true,
        preserveVisual: true,
      }).prompt;
    }
    const ratio = ['16:9', '9:16', '1:1'].includes(opts.ratio) ? opts.ratio : settings.ratio;
    const resolution = ['720P'].includes(opts.resolution) ? opts.resolution : settings.resolution;
    const audio = audioMode === 'reference' ? true : (opts.audio === undefined ? settings.audio : Boolean(opts.audio));
    return {
      text,
      inputs,
      speech,
      audioMode,
      plan,
      referenceAbs,
      submittedPrompt,
      duration,
      ratio,
      resolution,
      audio,
      settings,
      useSpeechReference,
      model: settings.videoModel,
      imageMode: inputs.imageMode,
    };
  }

  async function generateSpeech(session) {
    if (session.state !== 'committed') throw new AdcastCliError('INVALID_STATE', '先完成角色入库（第 7 步）再生成配音', { status: 409 });
    if (session.video?.settings?.useSpeechReference !== true) {
      throw new AdcastCliError('AUDIO_DISABLED', '未启用参考配音，当前走 Wan 原生音频，不需要生成 Seed-Audio', { status: 400 });
    }
    if (session.video?.activeAttemptId) throw new AdcastCliError('CONFLICT', '这个会话已有视频任务在跑', { status: 409 });
    if (speechJobs.has(session.id) || session.video?.speech?.status === 'generating') {
      throw new AdcastCliError('AUDIO_BUSY', '当前会话正在生成配音', { status: 409 });
    }
    const inputs = videoInputs(session);
    const current = speechInputs(session, { characterAttemptId: inputs.char.attemptId });
    if (!current.eligible) {
      if (current.reason === 'multi-speaker') {
        throw new AdcastCliError('MULTI_SPEAKER', '多人对白使用 Wan 原生音频，无需 Seed-Audio', { status: 422 });
      }
      if (current.reason === 'ambiguous-speaker') {
        throw new AdcastCliError('AMBIGUOUS_SPEAKER', '说话人格式不确定，使用 Wan 原生音频', { status: 422 });
      }
      if (current.reason === 'no-lines') throw new AdcastCliError('EMPTY_LINES', '当前视频 prompt 没有台词', { status: 400 });
      const missing = parseVideoPromptSections(current.text).missing;
      throw new AdcastCliError(
        'INVALID_INPUT',
        `当前视频 prompt 缺少六段式标题：${missing.join('、') || '【角色台词】'}`,
        { status: 400 },
      );
    }
    const audioPrompt = buildAdcastSpeechPrompt({
      profile: current.profile,
      tone: current.tone,
      pacing: current.pacing,
      style: current.style,
      spokenLines: current.spokenLines,
      durationHint: current.estimatedSeconds,
    });
    if (audioPrompt.length > MAX_SPEECH_PROMPT_CHARS) {
      throw new AdcastCliError('INVALID_INPUT', `配音文本超过 ${MAX_SPEECH_PROMPT_CHARS} 字符，请缩短台词`, { status: 400 });
    }
    const previous = session.video?.speech?.status === 'succeeded'
      && session.video.speech.fingerprint === current.fingerprint
      ? session.video.speech
      : null;
    const audioId = `SP${stamp()}-${shortId()}`;
    const attemptDir = ensureDir(path.join(sessionDir(session), 'attempts', audioId));
    const wavRel = `attempts/${audioId}/speech.wav`;
    const wavAbs = within(sessionDir(session), wavRel);
    speechJobs.add(session.id);
    const startedAt = new Date().toISOString();
    session.video.speech = {
      ...(previous || {}),
      status: 'generating',
      audioId,
      prompt: audioPrompt,
      fingerprint: current.fingerprint,
      stale: false,
      error: null,
      warnings: [],
      startedAt,
      finishedAt: null,
    };
    store.save(session);
    emitSpeech(session);
    try {
      const generated = await audioClientFinal.generate({
        text: audioPrompt,
        referenceImagePath: inputs.charPath,
        tempDir: path.join(attemptDir, '.prep'),
      });
      await audioClientFinal.download(generated.audioUrl, wavAbs);
      const info = await probeMediaAsync(wavAbs);
      if (!info?.hasAudio || !info.durationSeconds) {
        throw new AdcastCliError('AUDIO_INVALID', 'Seed-Audio 返回的音频无法解析', { status: 502 });
      }
      const duration = info.durationSeconds;
      let referenceRel = wavRel;
      let referenceBytes = fs.statSync(wavAbs).size;
      let referenceSha256 = sha256File(wavAbs);
      let referenceDuration = duration;
      let truncated = false;
      let padded = false;
      const warnings = [];
      if (duration > REFERENCE_AUDIO_MAX_SECONDS + 0.05) {
        const refRel = `attempts/${audioId}/reference.wav`;
        const refAbs = within(sessionDir(session), refRel);
        await trimAudioAsync(wavAbs, refAbs, { maxSeconds: 14.9, sampleRate: 44100, channels: 1 });
        const refInfo = await probeMediaAsync(refAbs);
        if (!refInfo?.hasAudio || !refInfo.durationSeconds || refInfo.durationSeconds > REFERENCE_AUDIO_MAX_SECONDS + 0.001) {
          throw new AdcastCliError('AUDIO_INVALID', '参考配音截断后仍超过 15 秒，请缩短台词', { status: 422 });
        }
        referenceRel = refRel;
        referenceBytes = fs.statSync(refAbs).size;
        referenceSha256 = sha256File(refAbs);
        referenceDuration = refInfo.durationSeconds;
        truncated = true;
        warnings.push(`配音 ${duration.toFixed(1)} 秒，已截断为 ${referenceDuration.toFixed(1)} 秒作为 Wan 参考，超出部分丢弃`);
      } else if (duration < 1) {
        const refRel = `attempts/${audioId}/reference.wav`;
        const refAbs = within(sessionDir(session), refRel);
        const paddedInfo = await trimAudioAsync(wavAbs, refAbs, { padToSeconds: 1, sampleRate: 44100, channels: 1 });
        referenceRel = refRel;
        referenceBytes = fs.statSync(refAbs).size;
        referenceSha256 = sha256File(refAbs);
        referenceDuration = paddedInfo.info.durationSeconds;
        padded = true;
        if (duration < 0.5) warnings.push('配音不足 0.5 秒，疑似生成异常；已补静音到 1 秒，请试听后确认');
      }
      if (referenceBytes > REFERENCE_AUDIO_MAX_BYTES) {
        throw new AdcastCliError('REFERENCE_AUDIO_TOO_LARGE', '参考配音超过 15MB，请缩短台词后重试', { status: 422 });
      }
      const latest = speechInputs(session, { characterAttemptId: inputs.char.attemptId });
      const asset = {
        rel: wavRel,
        referenceRel,
        sha256: sha256File(wavAbs),
        bytes: fs.statSync(wavAbs).size,
        referenceBytes,
        referenceSha256,
        durationSeconds: duration,
        referenceDurationSeconds: referenceDuration,
        truncated,
        padded,
        sampleRate: info.sampleRate,
        channels: info.channels,
        content_type: 'audio/wav',
      };
      session.video.speech = {
        ...session.video.speech,
        status: 'succeeded',
        audioId,
        prompt: audioPrompt,
        asset,
        fingerprint: current.fingerprint,
        durationSeconds: duration,
        referenceDurationSeconds: referenceDuration,
        truncated,
        padded,
        stale: latest.fingerprint !== current.fingerprint,
        error: null,
        warnings,
        finishedAt: new Date().toISOString(),
      };
      store.saveAttempt(session, {
        attemptId: audioId,
        kind: 'speech',
        status: 'succeeded',
        provider: 'seed-audio',
        model: generated.model || '',
        prompt: audioPrompt,
        asset,
        fingerprint: current.fingerprint,
        startedAt,
        finishedAt: session.video.speech.finishedAt,
      });
      store.save(session);
      emitSpeech(session);
      return { session, speech: session.video.speech, warnings };
    } catch (error) {
      const message = error?.message || String(error);
      const previousRel = previous?.asset?.rel;
      const previousExists = previousRel && fs.existsSync(within(sessionDir(session), previousRel));
      if (previous && previousExists) {
        session.video.speech = {
          ...previous,
          status: 'succeeded',
          stale: false,
          error: {
            code: error?.code || 'AUDIO_FAILED',
            message: `本次重新生成失败，保留上一版：${message}`,
            hint: error?.hint || '',
            at: new Date().toISOString(),
            kept: true,
          },
        };
      } else {
        session.video.speech = {
          ...session.video.speech,
          status: 'failed',
          error: { code: error?.code || 'AUDIO_FAILED', message, hint: error?.hint || '', at: new Date().toISOString() },
          finishedAt: new Date().toISOString(),
        };
      }
      store.save(session);
      emitSpeech(session);
      throw error;
    } finally {
      speechJobs.delete(session.id);
    }
  }

  async function finishVideoAttempt(session, attempt, videoUrl) {
    const dir = ensureDir(path.join(sessionDir(session), 'attempts', attempt.videoAttemptId));
    const dest = path.join(dir, 'clip.mp4');
    await videoClientFinal.download(videoUrl, dest);
    if (sniff(dest) !== 'video') {
      try {
        fs.unlinkSync(dest);
      } catch {
        /* ignore */
      }
      throw new AdcastCliError('BAD_RESPONSE', '视频下载结果不是可识别的视频文件', { status: 502 });
    }
    const info = await probeMediaAsync(dest);
    attempt.asset = {
      rel: `attempts/${attempt.videoAttemptId}/clip.mp4`,
      localPath: dest,
      sha256: sha256File(dest),
      bytes: fs.statSync(dest).size,
      width: info?.width ?? null,
      height: info?.height ?? null,
      durationSeconds: info?.durationSeconds ?? attempt.duration,
      videoDurationSeconds: info?.videoDurationSeconds ?? null,
      audioDurationSeconds: info?.audioDurationSeconds ?? null,
      hasAudio: Boolean(info?.hasAudio),
      provider: 'wan-video',
      model: attempt.model,
    };
    if (attempt.audioMode === 'reference' && !info?.hasAudio) {
      attempt.status = 'failed';
      attempt.error = 'Wan 参考音频模式没有返回音轨；请重试或改用 Wan 原生音频。';
      attempt.finishedAt = new Date().toISOString();
      session.video.lastError = {
        code: 'VIDEO_NO_AUDIO',
        message: attempt.error,
        hint: '已保留下载文件供排查',
        at: new Date().toISOString(),
      };
      store.saveAttempt(session, attempt);
      store.save(session);
      emitVideo(session, attempt);
      throw new AdcastCliError('VIDEO_NO_AUDIO', attempt.error, { status: 502, hint: '已保留下载文件供排查' });
    }
    if (attempt.audioMode !== 'reference' && !info?.hasAudio) {
      attempt.note = [attempt.note, 'Wan 原生音频模式没有返回音轨（可能关闭了音频或端点异常）'].filter(Boolean).join('；');
    }
    attempt.status = 'succeeded';
    attempt.taskStatus = 'SUCCEEDED';
    attempt.finishedAt = new Date().toISOString();
    attempt.error = null;
    store.saveAttempt(session, attempt);
    session.video.selectedAttemptId = attempt.videoAttemptId;
    session.video.lastError = null;
    store.save(session);
    emitVideo(session, attempt);
    return attempt;
  }

  async function generateVideo(session, opts = {}, preflight = null) {
    if (videoActive >= maxVideo) throw new AdcastCliError('RATE_LIMITED', `已有 ${videoActive} 个视频任务在跑`, { status: 429 });
    const plan = preflight || preflightVideo(session, opts);
    const inputs = plan.inputs;
    const cfg = effectiveAdcast(paths);
    const videoAttemptId = `V${stamp()}-${shortId()}`;
    const speechAsset = plan.audioMode === 'reference' ? session.video.speech?.asset : null;
    const speechSnapshot = speechAsset
      ? {
          audioId: session.video.speech.audioId || null,
          rel: speechAsset.rel,
          referenceRel: speechAsset.referenceRel,
          sha256: speechAsset.sha256,
          durationSeconds: speechAsset.durationSeconds,
          referenceDurationSeconds: speechAsset.referenceDurationSeconds,
          truncated: Boolean(speechAsset.truncated),
          padded: Boolean(speechAsset.padded),
        }
      : null;
    const attempt = {
      videoAttemptId,
      attemptId: videoAttemptId,
      kind: 'video',
      status: 'submitting',
      provider: 'wan-video',
      model: plan.model || cfg.videoModel,
      taskId: null,
      taskStatus: '',
      prompt: plan.audioMode === 'reference' ? plan.submittedPrompt : plan.text,
      sourcePrompt: plan.text,
      duration: plan.duration,
      ratio: plan.ratio,
      resolution: plan.resolution,
      audio: plan.audioMode === 'reference' ? true : plan.audio,
      audioMode: plan.audioMode,
      audioModeRequested: plan.audioMode,
      speech: speechSnapshot,
      imageMode: inputs.imageMode,
      characterAttemptId: inputs.char.attemptId,
      compositeAttemptId: inputs.imageMode === 'single' ? inputs.char.attemptId : null,
      sceneAttemptId: inputs.scene?.attemptId || null,
      polls: 0,
      usage: null,
      asset: null,
      error: null,
      note: '',
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    session.video.attempts.push(attempt);
    session.video.activeAttemptId = attempt.videoAttemptId;
    session.video.assets = {
      characterAttemptId: inputs.char.attemptId,
      compositeAttemptId: inputs.imageMode === 'single' ? inputs.char.attemptId : null,
      sceneAttemptId: inputs.scene?.attemptId || null,
      imageMode: inputs.imageMode,
      confirmed: true,
    };
    session.video.prompt.final = plan.text;
    session.video.lastError = null;
    store.save(session);
    store.saveAttempt(session, attempt);
    emitVideo(session, attempt);

    videoActive += 1;
    activeSessions.add(session.id);
    try {
      emitLog(session, `提交 ${attempt.model} 视频：${attempt.duration}s / ${attempt.ratio} / ${attempt.resolution} / audio=${attempt.audio} / mode=${attempt.audioMode}`);
      const submitOptions = inputs.imageMode === 'single'
        ? {
            model: attempt.model,
            prompt: attempt.prompt,
            images: [inputs.charPath],
            duration: attempt.duration,
            ratio: attempt.ratio,
            resolution: attempt.resolution,
            audio: attempt.audio,
          }
        : {
            model: attempt.model,
            prompt: attempt.prompt,
            characterImage: inputs.charPath,
            sceneImage: inputs.scenePath,
            duration: attempt.duration,
            ratio: attempt.ratio,
            resolution: attempt.resolution,
            audio: attempt.audio,
          };
      if (plan.audioMode === 'reference' && plan.referenceAbs) submitOptions.audioUris = [plan.referenceAbs];
      let submitted;
      try {
        submitted = await videoClientFinal.submit(submitOptions);
      } catch (error) {
        if (plan.audioMode !== 'reference' || !isReferenceAudioRejection(error)) throw error;
        attempt.audioMode = 'wan-native';
        attempt.audio = true;
        attempt.prompt = plan.text;
        attempt.note = 'Wan 拒绝参考音频，已回退 Wan 原生音频';
        store.saveAttempt(session, attempt);
        store.save(session);
        emitVideo(session, attempt);
        emitLog(session, 'Wan 拒绝 reference_audio，回退原生音频重试（不带 Audio 1 提示）');
        submitted = await videoClientFinal.submit({
          ...submitOptions,
          prompt: plan.text,
          audio: true,
          audioUris: [],
        });
      }
      attempt.taskId = submitted.taskId;
      attempt.taskStatus = submitted.taskStatus;
      attempt.status = 'submitted';
      store.saveAttempt(session, attempt);
      store.save(session);
      emitVideo(session, attempt);
      emitLog(session, `视频任务 ${attempt.taskId} 已提交`);

      const deadline = Date.now() + videoTimeoutMs;
      while (Date.now() < deadline) {
        if (cancelledVideos.has(attempt.videoAttemptId)) {
          attempt.status = 'cancelled';
          attempt.note = '已停止本地等待；远程任务可能继续生成并计费，可稍后继续查询。';
          attempt.finishedAt = new Date().toISOString();
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, videoPollMs));
        attempt.polls += 1;
        attempt.status = 'polling';
        const poll = await videoClientFinal.poll(attempt.taskId);
        attempt.taskStatus = poll.rawStatus;
        attempt.usage = poll.usage || attempt.usage;
        store.saveAttempt(session, attempt);
        if (poll.state !== 'succeeded') {
          if (poll.state === 'failed') {
            attempt.status = 'failed';
            attempt.error = `${poll.code || 'VIDEO_FAILED'}：${poll.message || '视频生成失败'}`;
            attempt.finishedAt = new Date().toISOString();
            break;
          }
          if (attempt.polls % 5 === 0) emitVideo(session, attempt);
          continue;
        }
        if (!poll.videoUrl) {
          attempt.status = 'failed';
          attempt.error = '视频任务成功但没有返回 video_url';
          attempt.finishedAt = new Date().toISOString();
          break;
        }
        await finishVideoAttempt(session, attempt, poll.videoUrl);
        break;
      }
      if (!['succeeded', 'failed', 'cancelled'].includes(attempt.status)) {
        attempt.status = 'failed';
        attempt.error = '视频任务等待超时；可稍后用“继续查询”凭 taskId 再查。';
        attempt.note = 'taskId 已保留，可继续查询';
        attempt.finishedAt = new Date().toISOString();
      }
    } catch (error) {
      attempt.status = 'failed';
      attempt.error = String(error.message || error);
      attempt.finishedAt = new Date().toISOString();
      session.video.lastError = { code: error.code || 'VIDEO_FAILED', message: attempt.error, hint: error.hint || '', at: new Date().toISOString() };
    } finally {
      session.video.activeAttemptId = null;
      store.saveAttempt(session, attempt);
      store.save(session);
      cancelledVideos.delete(attempt.videoAttemptId);
      activeSessions.delete(session.id);
      videoActive = Math.max(0, videoActive - 1);
      emitVideo(session, attempt);
    }
    return attempt;
  }

  async function pollVideoAttempt(sessionId, videoAttemptId) {
    const session = store.get(sessionId);
    const attempt = (session.video.attempts || []).find((item) => item.videoAttemptId === videoAttemptId);
    if (!attempt) throw new AdcastCliError('NOT_FOUND', '找不到视频任务', { status: 404 });
    if (!attempt.taskId) throw new AdcastCliError('INVALID_STATE', '这个视频任务没有 taskId，不能继续查询', { status: 409 });
    attempt.polls = (attempt.polls || 0) + 1;
    attempt.status = 'polling';
    store.saveAttempt(session, attempt);
    emitVideo(session, attempt);
    const poll = await videoClientFinal.poll(attempt.taskId);
    attempt.taskStatus = poll.rawStatus;
    attempt.usage = poll.usage || attempt.usage;
    if (poll.state === 'succeeded' && poll.videoUrl) {
      try {
        await finishVideoAttempt(session, attempt, poll.videoUrl);
      } catch (error) {
        if (attempt.status !== 'failed') {
          attempt.status = 'failed';
          attempt.error = String(error.message || error);
          attempt.finishedAt = new Date().toISOString();
        }
        session.video.lastError = {
          code: error.code || 'VIDEO_FAILED',
          message: attempt.error,
          hint: error.hint || '',
          at: new Date().toISOString(),
        };
        store.saveAttempt(session, attempt);
        store.save(session);
        emitVideo(session, attempt);
      }
    } else if (poll.state === 'failed') {
      attempt.status = 'failed';
      attempt.error = `${poll.code || 'VIDEO_FAILED'}：${poll.message || '视频生成失败'}`;
      attempt.finishedAt = new Date().toISOString();
      session.video.lastError = { code: poll.code || 'VIDEO_FAILED', message: attempt.error, at: new Date().toISOString() };
      store.saveAttempt(session, attempt);
      store.save(session);
      emitVideo(session, attempt);
    } else {
      attempt.status = 'submitted';
      store.saveAttempt(session, attempt);
      store.save(session);
      emitVideo(session, attempt);
    }
    return attempt;
  }

  function cancelVideo(session) {
    const attempt = (session.video.attempts || []).find((item) => item.videoAttemptId === session.video.activeAttemptId);
    if (!attempt) return false;
    cancelledVideos.add(attempt.videoAttemptId);
    attempt.note = '已请求停止本地等待；远程任务可能继续生成并计费。';
    store.saveAttempt(session, attempt);
    store.save(session);
    emitVideo(session, attempt);
    return true;
  }

  async function pollAttempt(sessionId, attemptId) {
    const session = store.get(sessionId);
    const attempt = store.attempt(session, attemptId);
    if (!['submitted', 'unknown_after_restart', 'polling'].includes(attempt.status) || !attempt.runId || !attempt.jobId) {
      throw new AdcastCliError('CONFLICT', '这个 attempt 不在可查询状态', { status: 409 });
    }
    activeSessions.add(session.id);
    try {
      let result = await pollOnce(session, attempt);
      if (result.state === 'submitted') {
        attempt.status = 'submitted';
        attempt.note = '还在生成；稍后再查。';
        store.saveAttempt(session, attempt);
        emitAttempt(session, attempt);
        return attempt;
      }
      if (result.state === 'generated') return persistAsset(session, attempt, result.asset);
      attempt.status = 'failed';
      attempt.error = result.error || '生成失败';
      attempt.finishedAt = new Date().toISOString();
      store.saveAttempt(session, attempt);
      session.state = session.generation.attempts.some((item) => item.status === 'succeeded') ? 'preview_ready' : 'prompt_ready';
      session.lastError = { code: 'GENERATE_FAILED', message: attempt.error, at: new Date().toISOString() };
      store.save(session);
      emitAttempt(session, attempt);
      emit(session);
      return attempt;
    } finally {
      activeSessions.delete(session.id);
    }
  }

  function cancel(session) {
    const aid = session.generation.activeAttemptId;
    const active = aid ? (session.generation.attempts || []).find((item) => item.attemptId === aid) : null;
    if (active?.provider === 'gpt-image') {
      active.note = 'gpt-image 是同步付费请求，无法安全中断；请等待返回，不要重复提交。';
      store.saveAttempt(session, active);
      emitAttempt(session, active);
      return session;
    }
    cli.killAll();
    if (aid) {
      const attempt = (session.generation.attempts || []).find((item) => item.attemptId === aid);
      if (attempt) {
        attempt.status = attempt.jobId ? 'submitted' : 'cancelled';
        attempt.note = attempt.jobId ? '已取消本地等待；远程可能还在生成，可继续查询。' : '已取消。';
        attempt.finishedAt = new Date().toISOString();
        store.saveAttempt(session, attempt);
        emitAttempt(session, attempt);
      }
    }
    session.generation.activeAttemptId = null;
    session.state = session.generation.attempts.some((item) => item.status === 'succeeded') ? 'preview_ready' : 'prompt_ready';
    store.save(session);
    emit(session);
    return session;
  }

  async function commit(session, { attemptId, name, baseTags, fit, applyTags } = {}) {
    if (committing.has(session.id) || activeSessions.has(session.id)) {
      throw new AdcastCliError('CONFLICT', '这个会话还有操作在跑', { status: 409 });
    }
    committing.add(session.id);
    try {
      return await commitInner(session, { attemptId, name, baseTags, fit, applyTags });
    } finally {
      committing.delete(session.id);
    }
  }

  async function commitInner(session, { attemptId, name, baseTags, fit, applyTags } = {}) {
    const targetId = attemptId || session.generation.selectedAttemptId;
    if (!targetId) throw new AdcastCliError('INVALID_INPUT', '还没有选中的生成结果', { status: 400 });
    const attempt = store.attempt(session, targetId);
    if ((attempt.kind && attempt.kind !== 'character') || !(session.generation.attempts || []).includes(attempt)) {
      throw new AdcastCliError('INVALID_INPUT', '只能把角色图入库；场景图和视频不入角色库', { status: 400 });
    }
    if (attempt.status !== 'succeeded' || !attempt.asset?.rel) {
      throw new AdcastCliError('CONFLICT', '只能入库成功生成的结果', { status: 409 });
    }
    const assetAbs = within(sessionDir(session), attempt.asset.rel);
    if (!fs.existsSync(assetAbs)) throw new AdcastCliError('NOT_FOUND', '生成图文件不存在', { status: 404 });
    const sha = sha256File(assetAbs);
    const tags = baseTags || effectiveTags(session);
    const missing = REQUIRED_TAG_FIELDS.filter((field) => !tags[field]);
    if (missing.length) throw new AdcastCliError('INVALID_INPUT', `入库标签缺少：${missing.join('、')}`, { status: 400 });
    const fitValue = fit || effectiveFit(session);

    const existing = store.findActiveCharacterBySha(sha);
    if (existing) {
      session.commit = {
        characterId: existing.character_id,
        deduped: true,
        materialId: null,
        materialDeduped: null,
        materialArchived: null,
        imageMode: normalizeImageMode(session.imageMode),
        compositeFraming: normalizeCompositeFraming(session.compositeFraming),
        pending: null,
        committedAt: new Date().toISOString(),
      };
      session.state = 'committed';
      store.save(session);
      emit(session);
      notify('adcast.library', { kind: 'character', id: existing.character_id, op: 'deduped' });
      return { characterId: existing.character_id, deduped: true, character: existing, material: null, tags, warnings: ['同一张图已在角色库里，未重复入库。'] };
    }

    session.state = 'committing';
    if (!session.commit.pending || session.commit.pending.assetSha !== sha) {
      session.commit.pending = { assetSha: sha, materialId: null, materialDeduped: null, characterId: null, archived: false };
    }
    store.save(session);
    emit(session);

    const displayName = String(name || `${session.brief?.parsed?.product_name || session.reference?.snapshot?.display_name || 'adcast'} · 已确认`).slice(0, 80);
    try {
      let materialId = session.commit.pending.materialId;
      if (!materialId) {
        const added = cli.ok((await cli.runAsync(
          [
            'materials', 'add',
            '--file', assetAbs,
            ...cli.tagArgs(tags),
            ...cli.fitArgs(fitValue),
            '--name', displayName,
            '--merge-tags',
          ],
          { workspace: paths.globalWs, artifactsDir: cli.defaultArtifacts, timeout: 120_000 },
        )).payload);
        materialId = added.data?.material_id;
        if (!materialId) throw new AdcastCliError('INTERNAL', '入库失败：materials add 没有返回 material_id', { status: 502 });
        session.commit.pending.materialId = materialId;
        session.commit.pending.materialDeduped = Boolean(added.data?.deduped);
        store.save(session);
      }

      let characterId = session.commit.pending.characterId;
      let deduped = false;
      if (!characterId) {
        const produced = cli.ok((await cli.runAsync(
          [
            'characters', 'produce',
            '--material', materialId,
            ...cli.tagArgs(tags),
            ...cli.fitArgs(fitValue),
            '--name', displayName,
            '--merge-tags',
          ],
          { workspace: paths.globalWs, artifactsDir: cli.defaultArtifacts, timeout: 120_000 },
        )).payload);
        characterId = produced.data?.character_id;
        deduped = Boolean(produced.data?.deduped);
        if (!characterId) throw new AdcastCliError('INTERNAL', '入库失败：characters produce 没有返回 character_id', { status: 502 });
        session.commit.pending.characterId = characterId;
        session.commit.pending.deduped = deduped;
        store.save(session);
      } else {
        deduped = Boolean(session.commit.pending.deduped);
      }

      if (applyTags && deduped) {
        cli.ok((await cli.runAsync(
          ['characters', 'update', '--id', characterId, ...cli.tagArgs(tags), ...cli.fitArgs(fitValue), '--name', displayName],
          { workspace: paths.globalWs, artifactsDir: cli.defaultArtifacts, timeout: 60_000 },
        )).payload);
      }

      if (!session.commit.pending.materialDeduped && !session.commit.pending.archived) {
        cli.ok((await cli.runAsync(
          ['materials', 'archive', '--id', materialId],
          { workspace: paths.globalWs, artifactsDir: cli.defaultArtifacts, timeout: 60_000 },
        )).payload);
        session.commit.pending.archived = true;
        store.save(session);
      }

      const record = store.characterRecord(characterId);
      session.commit = {
        characterId,
        deduped,
        materialId,
        materialDeduped: Boolean(session.commit.pending.materialDeduped),
        materialArchived: Boolean(session.commit.pending.archived),
        imageMode: normalizeImageMode(session.imageMode),
        compositeFraming: normalizeCompositeFraming(session.compositeFraming),
        pending: null,
        committedAt: new Date().toISOString(),
      };
      session.state = 'committed';
      session.lastError = null;
      store.save(session);
      emit(session);
      notify('adcast.library', { kind: 'character', id: characterId, op: deduped ? 'deduped' : 'committed' });
      return { characterId, deduped, character: record, material: { materialId, archived: session.commit.materialArchived }, tags, warnings: deduped ? ['角色库已有同一张图，本次返回已有角色。'] : [] };
    } catch (error) {
      session.state = 'preview_ready';
      session.lastError = { code: error.code || 'COMMIT_FAILED', message: String(error.message || error), hint: error.hint || '', at: new Date().toISOString() };
      store.save(session);
      emit(session);
      throw error;
    }
  }

  return {
    prepare,
    generate,
    generateAll,
    generateScene,
    generateSpeech,
    applyVideoSettings,
    generateVideo,
    preflightVideo,
    pollAttempt,
    pollVideoAttempt,
    cancelVideo,
    cancel,
    commit,
    sessionDir,
    workspaceOf,
    artifactsOf,
    effectiveTags,
    effectiveFit,
    labelsOf,
    isBusy: (sessionId) => activeSessions.has(sessionId) || speechJobs.has(sessionId),
  };
}

export { labelsOf as labelsFromTags, promptValidation, FIXED_NEGATIVE };
