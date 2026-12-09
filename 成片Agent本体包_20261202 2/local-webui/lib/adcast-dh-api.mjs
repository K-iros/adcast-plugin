// 数字人模板库 + 数字人生成：API 路由与公共序列化。3040 可写，3050 由外层 writeGuard 拦截。
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, sha256Text, stamp, shortId, within } from './adcast-paths.mjs';
import { audioMatchesSession, audioVoiceSha256, createDigitalHumanStore } from './adcast-dh-store.mjs';
import { createAudioClient } from './adcast-audio.mjs';
import { createVideoClient } from './adcast-video.mjs';
import { createDigitalHumanPipeline, planDhVideo } from './adcast-dh-pipeline.mjs';
import { extractFrameAsync, probeMediaAsync } from './adcast-media.mjs';
import {
  parseVideoPromptSections,
  replaceVideoDialogues,
  videoPromptValidation,
  validateFit,
} from './adcast-director.mjs';

const TEMPLATE_RE = /^\/api\/adcast\/digital-humans\/(DH\d{4,})(?:\/(image|archive))?$/u;
const SESSION_RE = /^\/api\/adcast\/digital-humans\/sessions\/([^/]+)(?:\/(.+))?$/u;
const VIDEO_ATTEMPT_RE = /^video\/attempts\/(DHV[0-9A-Za-z-]+)(?:\/(poll|select|file))?$/u;

// 扫描最近 adcast 会话里可用的成功视频，供独立数字人页“从任意历史视频建模板”。
export function collectDhVideoSources({ store, director, limit = 40, scan = 80, fileExists = null } = {}) {
  let sessions = [];
  try {
    sessions = store.list(scan) || [];
  } catch {
    return { items: [], scanned: 0 };
  }
  const items = [];
  for (const summary of sessions) {
    let session;
    try {
      session = store.get(summary.id);
    } catch {
      continue;
    }
    const attempts = Array.isArray(session?.video?.attempts) ? session.video.attempts : [];
    for (const attempt of attempts) {
      if (attempt?.status !== 'succeeded' || !attempt.asset?.rel || !attempt.videoAttemptId) continue;
      const prompt = String(attempt.sourcePrompt || attempt.prompt || session.video?.prompt?.final || '').trim();
      if (!prompt) continue;
      let exists = true;
      if (typeof fileExists === 'function') {
        exists = Boolean(fileExists(session.id, attempt));
      } else {
        try {
          exists = fs.existsSync(within(store.dirOf(session.id), attempt.asset.rel));
        } catch {
          exists = false;
        }
      }
      if (!exists) continue;
      items.push({
        key: `${session.id}::${attempt.videoAttemptId}`,
        sessionId: session.id,
        videoAttemptId: attempt.videoAttemptId,
        displayName: session.reference?.snapshot?.display_name
          || session.brief?.parsed?.product_name
          || session.input?.product?.name
          || 'adcast 视频',
        durationSeconds: Number(attempt.asset.durationSeconds || attempt.duration || 0) || null,
        requestedDuration: attempt.duration || null,
        ratio: attempt.ratio || '16:9',
        finishedAt: attempt.finishedAt || attempt.startedAt || session.updatedAt || null,
        updatedAt: session.updatedAt || session.createdAt || '',
        prompt,
        promptPreview: prompt.replace(/\s+/gu, ' ').slice(0, 200),
        baseTags: director.labelsOf(session.reference?.overrideTags || session.reference?.snapshot?.base_tags || {}),
        fitTagIds: session.reference?.snapshot?.fit || {},
        videoUrl: `/api/adcast/sessions/${encodeURIComponent(session.id)}/file?path=${encodeURIComponent(attempt.asset.rel)}`,
      });
    }
  }
  items.sort((a, b) => String(b.finishedAt || b.updatedAt || '').localeCompare(String(a.finishedAt || a.updatedAt || '')));
  const max = Math.max(1, Math.min(100, Number(limit) || 40));
  return { items: items.slice(0, max), scanned: sessions.length };
}

export function createDigitalHumanService({
  paths,
  store,
  director,
  cli,
  helpers,
  notify = () => {},
  audioClient = null,
  videoClient = null,
}) {
  const { HttpError, sendJson, readJsonBody, safeSeg, serveRaw } = helpers;
  const dhStore = createDigitalHumanStore(paths);
  const audio = audioClient || createAudioClient(paths);
  const video = videoClient || createVideoClient(paths);
  const pipeline = createDigitalHumanPipeline({
    paths,
    dhStore,
    audioClient: audio,
    videoClient: video,
    notify,
    serializeSession: (session) => sessionView(session),
  });

  function asHttp(error) {
    if (error instanceof HttpError) return error;
    const status = Number(error?.status) >= 400 && Number(error?.status) <= 599 ? Number(error.status) : 502;
    const hint = error?.hint ? `（${error.hint}）` : '';
    return new HttpError(status, `${error?.message || String(error)}${hint}`);
  }

  function publicTemplate(record, { detail = false } = {}) {
    const view = dhStore.publicRecord(record, { detail });
    return {
      ...view,
      imageUrl: `/api/adcast/digital-humans/${encodeURIComponent(view.id)}/image?v=${encodeURIComponent(view.updated_at || '')}`,
    };
  }

  function publicAttempt(sessionId, attempt) {
    if (!attempt) return null;
    const copy = JSON.parse(JSON.stringify(attempt));
    delete copy.prompt;
    copy.promptPreview = String(attempt.sourcePrompt || attempt.prompt || '').replace(/\s+/gu, ' ').slice(0, 300);
    delete copy.audio?.rel;
    if (copy.asset) {
      delete copy.asset.localPath;
      copy.assetUrl = `/api/adcast/digital-humans/sessions/${encodeURIComponent(sessionId)}/video/attempts/${encodeURIComponent(attempt.videoAttemptId)}/file?v=${encodeURIComponent(attempt.videoAttemptId)}`;
    }
    if (copy.silent) delete copy.silent.rel;
    return copy;
  }

  function publicSession(session) {
    const copy = JSON.parse(JSON.stringify(session || {}));
    if (copy.templateSnapshot?.video_prompt) {
      const prompt = copy.templateSnapshot.video_prompt;
      copy.templateSnapshot.video_prompt = {
        source: prompt.source || '',
        validation: prompt.validation || null,
        preview: String(prompt.text || '').replace(/\s+/gu, ' ').slice(0, 300),
      };
    }
    if (copy.audio?.asset) {
      const asset = copy.audio.asset;
      delete asset.rel;
      copy.audio.url = `/api/adcast/digital-humans/sessions/${encodeURIComponent(copy.id)}/audio?v=${encodeURIComponent(copy.audio.audioId || asset.sha256 || '')}`;
    }
    copy.audio.subtitles = (copy.audio.subtitles || []).map((item) => ({
      index: item.index,
      bytes: item.bytes,
      url: `/api/adcast/digital-humans/sessions/${encodeURIComponent(copy.id)}/audio/subtitles/${item.index}`,
    }));
    copy.video.attempts = (copy.video.attempts || []).map((item) => publicAttempt(copy.id, item)).filter(Boolean);
    copy.template = {
      id: copy.templateId,
      displayName: copy.templateSnapshot?.display_name || '',
      baseTags: copy.templateSnapshot?.base_tags || {},
      fit: copy.templateSnapshot?.fit || {},
      identity: copy.templateSnapshot?.identity || null,
      imageUrl: `/api/adcast/digital-humans/${encodeURIComponent(copy.templateId)}/image`,
    };
    return copy;
  }

  function sessionView(session) {
    const view = publicSession(session);
    view.maxVideoSeconds = 30;
    view.videoEstimate = null;
    view.videoMode = null;
    view.audioTooLong = false;
    if (session.audio?.status === 'succeeded' && session.audio.asset?.durationSeconds) {
      try {
        const plan = planDhVideo(session.audio.asset);
        view.videoEstimate = pipeline.estimate(plan.seconds);
        view.videoMode = plan.useReferenceAudio ? 'reference' : 'mux';
      } catch {
        view.audioTooLong = true;
      }
    }
    return view;
  }

  async function readBody(req) {
    try {
      return await readJsonBody(req);
    } catch {
      return {};
    }
  }

  async function handle(req, res, url, pathname) {
    const method = req.method;

    if (pathname === '/api/adcast/digital-humans/sources' && method === 'GET') {
      const result = collectDhVideoSources({
        store,
        director,
        limit: url.searchParams.get('limit') || 40,
        scan: url.searchParams.get('scan') || 80,
      });
      sendJson(res, 200, result);
      return true;
    }

    if (pathname === '/api/adcast/digital-humans') {
      if (method === 'GET') {
        const result = dhStore.list({
          status: url.searchParams.get('status') || 'active',
          query: url.searchParams.get('query') || '',
          limit: url.searchParams.get('limit') || 60,
          offset: url.searchParams.get('offset') || 0,
        });
        sendJson(res, 200, { ...result, items: result.items.map((item) => ({ ...item, imageUrl: `/api/adcast/digital-humans/${encodeURIComponent(item.id)}/image?v=${encodeURIComponent(item.updated_at || '')}` })) });
        return true;
      }
      if (method === 'POST') {
        try {
          const body = await readJsonBody(req);
          const sessionId = safeSeg(body.sessionId, '会话 ID');
          const adcastSession = store.get(sessionId);
          const videoAttemptId = safeSeg(body.videoAttemptId, '视频 attempt ID');
          const attempt = (adcastSession.video?.attempts || []).find((item) => item.videoAttemptId === videoAttemptId);
          if (!attempt || attempt.status !== 'succeeded' || !attempt.asset?.rel) throw new HttpError(409, '这条视频还没有成功生成');
          const clipAbs = within(store.dirOf(sessionId), attempt.asset.rel);
          if (!fs.existsSync(clipAbs)) throw new HttpError(404, '视频文件不存在');
          const duration = Number(attempt.asset.durationSeconds || attempt.duration || 0);
          let timestampSec = Number(body.timestampSec);
          if (!Number.isFinite(timestampSec)) timestampSec = duration > 0 ? duration / 2 : 0;
          timestampSec = Math.max(0, Math.min(timestampSec, Math.max(0, duration - 0.08)));
          const tmpDir = path.join(paths.globalWs, '.tmp');
          ensureDir(tmpDir);
          const tmpFrame = path.join(tmpDir, `dh-frame-${stamp()}-${shortId()}.jpg`);
          const frame = await extractFrameAsync(clipAbs, tmpFrame, timestampSec);
          if (!frame) throw new HttpError(422, '截帧失败，请换一个时间点');
          const info = await probeMediaAsync(tmpFrame);
          const referenceImage = dhStore.putAssetFromFile(tmpFrame, {
            ext: '.jpg',
            contentType: 'image/jpeg',
            width: info?.width || null,
            height: info?.height || null,
            timestampSeconds: timestampSec,
          });
          const catalog = cli.getCatalog();
          const rawTags = body.baseTags || adcastSession.reference?.overrideTags || director.labelsOf(adcastSession.reference?.snapshot?.base_tags || {});
          const checked = director.validateBaseTags(rawTags, catalog);
          const warnings = [...checked.warnings];
          if (checked.missing.length) warnings.push(`模板缺少必填标签：${checked.missing.join('、')}`);
          let fit = {};
          if (body.fit && typeof body.fit === 'object' && Object.keys(body.fit).length) {
            fit = validateFit(body.fit, catalog).fit;
          } else if (adcastSession.reference?.overrideFit) {
            fit = validateFit(adcastSession.reference.overrideFit, catalog).fit;
          } else if (adcastSession.reference?.snapshot?.fit) {
            for (const [field, tagId] of Object.entries(adcastSession.reference.snapshot.fit)) {
              const pairs = catalog.fitTagIds?.[field] || {};
              const label = Object.keys(pairs).find((key) => pairs[key] === tagId);
              if (label) fit[field] = label;
            }
          }
          const prompt = String(attempt.sourcePrompt || attempt.prompt || adcastSession.video?.prompt?.final || '').trim();
          if (!prompt) throw new HttpError(409, '这条视频没有可保存的 prompt');
          const identity = { description: director.identityLine(checked.tags) };
          const created = dhStore.createTemplate({
            displayName: body.displayName || `${adcastSession.reference?.snapshot?.display_name || '数字人'} · 数字人`,
            baseTags: checked.tags,
            fit,
            referenceImage,
            videoPrompt: { text: prompt, source: 'video-attempt', validation: videoPromptValidation(prompt) },
            identity,
            source: {
              sessionId,
              videoAttemptId,
              clipSha256: attempt.asset.sha256 || '',
              clipDurationSeconds: duration,
              videoRatio: attempt.ratio || '16:9',
              videoDuration: attempt.duration || null,
            },
          });
          notify('adcast.dhLibrary', { id: created.record.digital_human_id, op: created.deduped ? 'deduped' : 'added' });
          sendJson(res, created.deduped ? 200 : 201, {
            digitalHumanId: created.record.digital_human_id,
            deduped: created.deduped,
            template: publicTemplate(created.record, { detail: true }),
            warnings,
          });
          return true;
        } catch (error) {
          throw asHttp(error);
        }
      }
    }

    if (pathname === '/api/adcast/digital-humans/sessions' && method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const templateId = safeSeg(body.templateId, '数字人 ID');
        const template = dhStore.get(templateId);
        if (template.status !== 'active') throw new HttpError(409, '这个数字人模板已归档');
        const parsed = parseVideoPromptSections(template.video_prompt?.text || '');
        let lines = String(parsed.sections.dialogues || '').trim();
        if (/^（无台词）$/u.test(lines)) lines = '';
        const composed = replaceVideoDialogues(template.video_prompt?.text || '', lines, { requireLines: false });
        const session = dhStore.createSession({
          template,
          lines,
          prompt: composed.prompt,
          promptValidation: composed.validation,
          warnings: composed.warnings,
        });
        sendJson(res, 201, { session: sessionView(session) });
        return true;
      } catch (error) {
        throw asHttp(error);
      }
    }

    const sessionMatch = SESSION_RE.exec(pathname);
    if (sessionMatch) {
      const sessionId = safeSeg(sessionMatch[1], '会话 ID');
      const rest = sessionMatch[2] || '';
      try {
        if (rest === '' && method === 'GET') {
          sendJson(res, 200, { session: sessionView(dhStore.getSession(sessionId)) });
          return true;
        }
        if (rest === '' && method === 'PATCH') {
          const body = await readJsonBody(req);
          const session = dhStore.getSession(sessionId);
          if (session.audio?.status === 'generating' || session.video?.activeAttemptId) {
            throw new HttpError(409, '配音/视频生成中不能修改台词或音色，请等待完成或停止本地等待');
          }
          const has = (key) => Object.prototype.hasOwnProperty.call(body, key);
          const lines = has('lines') ? String(body.lines ?? '').slice(0, 4000) : String(session.lines || '');
          const voice = has('voice') ? String(body.voice ?? '').slice(0, 500).trim() : String(session.voice || '');
          const videoModel = has('videoModel')
            ? String(body.videoModel ?? '').trim()
            : String(session.videoModel || '').trim();
          if (videoModel && !/^[A-Za-z0-9._:/-]{1,80}$/u.test(videoModel)) {
            throw new HttpError(400, '视频模型名不合法');
          }
          session.videoModel = videoModel;
          let warnings = session.prompt?.warnings || [];
          // 只改视频模型时不要重算 prompt、配音 stale 或会话状态（避免把 video_ready 降级）。
          if (lines !== session.lines || voice !== session.voice) {
            const composed = replaceVideoDialogues(session.templateSnapshot?.video_prompt?.text || '', lines, { requireLines: false });
            session.lines = lines;
            session.linesSha256 = sha256Text(lines);
            session.voice = voice;
            session.voiceSha256 = sha256Text(voice);
            session.prompt = {
              final: composed.prompt,
              validation: composed.validation,
              warnings: composed.warnings,
              updatedAt: new Date().toISOString(),
            };
            warnings = composed.warnings;
            if (session.audio.status === 'succeeded') {
              session.audio.stale = session.audio.linesSha256 !== session.linesSha256
                || audioVoiceSha256(session.audio) !== session.voiceSha256;
              session.state = session.audio.stale ? 'lines_ready' : 'audio_ready';
            } else {
              session.state = 'lines_ready';
            }
          }
          dhStore.saveSession(session);
          sendJson(res, 200, { session: sessionView(session), warnings });
          return true;
        }
        if (rest === 'audio' && method === 'POST') {
          const session = dhStore.getSession(sessionId);
          if (session.video?.activeAttemptId) throw new HttpError(409, '视频生成中不能重新生成配音');
          const result = await pipeline.generateAudio(session);
          sendJson(res, 200, { audio: publicSession(result.session).audio, session: sessionView(result.session), warnings: result.warnings || [] });
          return true;
        }
        if (rest === 'audio' && method === 'GET') {
          const session = dhStore.getSession(sessionId);
          if (!session.audio?.asset?.rel) throw new HttpError(404, '还没有生成配音');
          await serveRaw(req, res, dhStore.sessionAssetAbs(sessionId, session.audio.asset.rel));
          return true;
        }
        const subtitleMatch = /^audio\/subtitles\/(\d+)$/u.exec(rest);
        if (subtitleMatch && method === 'GET') {
          const session = dhStore.getSession(sessionId);
          const item = (session.audio?.subtitles || [])[Number(subtitleMatch[1])];
          if (!item?.rel) throw new HttpError(404, '字幕不存在');
          await serveRaw(req, res, dhStore.sessionAssetAbs(sessionId, item.rel));
          return true;
        }
        if (rest === 'video' && method === 'POST') {
          const body = await readJsonBody(req);
          const session = dhStore.getSession(sessionId);
          if (session.audio?.status !== 'succeeded' || !session.audio?.asset) throw new HttpError(409, '先生成配音');
          if (session.audio.stale || !audioMatchesSession(session)) throw new HttpError(409, '台词或音色已修改，请重新生成配音');
          if (session.video.activeAttemptId) throw new HttpError(409, '当前会话正在生成视频');
          planDhVideo(session.audio.asset);
          if (pipeline.availableVideoSlots() <= 0) throw new HttpError(429, '视频生成任务已满，请稍后再试');
          const videoModel = Object.prototype.hasOwnProperty.call(body, 'videoModel')
            ? String(body.videoModel ?? '').trim()
            : String(session.videoModel || '').trim();
          if (videoModel && !/^[A-Za-z0-9._:/-]{1,80}$/u.test(videoModel)) {
            throw new HttpError(400, '视频模型名不合法');
          }
          session.videoModel = videoModel;
          dhStore.saveSession(session);
          const promise = pipeline.generateVideo(session, {
            duration: body.duration,
            ratio: body.ratio,
            resolution: body.resolution,
            model: videoModel,
          });
          promise.catch((error) => {
            try {
              const latest = dhStore.getSession(sessionId);
              latest.video.lastError = { code: error.code || 'VIDEO_FAILED', message: error.message || String(error), hint: error.hint || '', at: new Date().toISOString() };
              if (!latest.video.selectedAttemptId) latest.state = 'audio_ready';
              dhStore.saveSession(latest);
              notify('adcast.dhVideo', { sessionId, attempt: null, session: sessionView(latest) });
            } catch {
              /* ignore */
            }
          });
          const attempt = session.video.attempts.at(-1);
          if (!attempt) throw new HttpError(409, '视频任务没有启动');
          sendJson(res, 202, { accepted: true, attempt: publicAttempt(sessionId, attempt), session: sessionView(session) });
          return true;
        }
        if (rest === 'video/cancel' && method === 'POST') {
          const session = dhStore.getSession(sessionId);
          const cancelled = pipeline.cancelVideo(session);
          sendJson(res, 200, { cancelled, session: sessionView(dhStore.getSession(sessionId)) });
          return true;
        }
        const attemptMatch = VIDEO_ATTEMPT_RE.exec(rest);
        if (attemptMatch) {
          const attemptId = attemptMatch[1];
          const action = attemptMatch[2] || '';
          if (action === '' && method === 'GET') {
            const session = dhStore.getSession(sessionId);
            const attempt = (session.video.attempts || []).find((item) => item.videoAttemptId === attemptId);
            if (!attempt) throw new HttpError(404, '找不到视频 attempt');
            sendJson(res, 200, { attempt: publicAttempt(sessionId, attempt) });
            return true;
          }
          if (action === 'file' && method === 'GET') {
            const session = dhStore.getSession(sessionId);
            const attempt = (session.video.attempts || []).find((item) => item.videoAttemptId === attemptId);
            if (!attempt?.asset?.rel) throw new HttpError(404, '成片还不存在');
            await serveRaw(req, res, dhStore.sessionAssetAbs(sessionId, attempt.asset.rel));
            return true;
          }
          if (action === 'poll' && method === 'POST') {
            const session = dhStore.getSession(sessionId);
            if (session.video?.activeAttemptId) throw new HttpError(409, '后台仍在查询该任务，请等待完成');
            const result = await pipeline.pollVideoAttempt(sessionId, attemptId);
            sendJson(res, 200, { attempt: publicAttempt(sessionId, result.attempt), session: sessionView(result.session) });
            return true;
          }
          if (action === 'select' && method === 'POST') {
            const session = dhStore.getSession(sessionId);
            if (session.video?.activeAttemptId) throw new HttpError(409, '视频生成中不能切换选中结果');
            const attempt = (session.video.attempts || []).find((item) => item.videoAttemptId === attemptId);
            if (!attempt || attempt.status !== 'succeeded') throw new HttpError(409, '只有成功的视频可以选中');
            session.video.selectedAttemptId = attemptId;
            dhStore.saveSession(session);
            sendJson(res, 200, { session: sessionView(session) });
            return true;
          }
        }
        throw new HttpError(404, '未知的数字人会话操作');
      } catch (error) {
        throw asHttp(error);
      }
    }

    const templateMatch = TEMPLATE_RE.exec(pathname);
    if (templateMatch) {
      const id = templateMatch[1];
      const action = templateMatch[2] || '';
      try {
        if (action === '' && method === 'GET') {
          sendJson(res, 200, { template: publicTemplate(dhStore.get(id), { detail: true }) });
          return true;
        }
        if (action === 'image' && method === 'GET') {
          const record = dhStore.get(id);
          const rel = record.reference_image?.path;
          if (!rel) throw new HttpError(404, '模板没有参考帧');
          await serveRaw(req, res, dhStore.assetAbs(rel));
          return true;
        }
        if (action === 'archive' && method === 'POST') {
          const record = dhStore.archive(id);
          notify('adcast.dhLibrary', { id, op: 'archived' });
          sendJson(res, 200, { id, status: record.status });
          return true;
        }
        throw new HttpError(404, '未知的数字人模板操作');
      } catch (error) {
        throw asHttp(error);
      }
    }

    return false;
  }

  function init() {
    dhStore.init();
    return dhStore.recover();
  }

  return { dhStore, audio, video, pipeline, init, handle, publicSession, publicTemplate };
}
