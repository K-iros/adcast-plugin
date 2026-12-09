// 数字人生成 pipeline：Seed-Audio 配音 → Wan 静音视频 → ffmpeg 合入音轨。
import fs from 'node:fs';
import path from 'node:path';
import { ensureDir, effectiveAdcast, sha256File, shortId, stamp } from './adcast-paths.mjs';
import { buildSeedAudioPrompt, estimateSpeechSeconds } from './adcast-audio.mjs';
import { audioMatchesSession } from './adcast-dh-store.mjs';
import { parseVideoPromptSections, replaceVideoDialogues, videoPromptValidation } from './adcast-director.mjs';
import { muxAudioVideoAsync, probeMediaAsync, sniff } from './adcast-media.mjs';

export class DhError extends Error {
  constructor(code, message, { status = 502, hint = '', attempt = null } = {}) {
    super(message);
    this.name = 'DhError';
    this.code = code;
    this.status = status;
    this.hint = hint;
    this.attempt = attempt;
  }
}

export const MAX_DH_VIDEO_SECONDS = 30;
export const REFERENCE_AUDIO_MAX_SECONDS = 15;
export const REFERENCE_AUDIO_MAX_BYTES = 15 * 1024 * 1024;

function envSeconds(name, fallbackMs) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value * 1000) : fallbackMs;
}

export function durationForAudio(seconds) {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) throw new DhError('AUDIO_DURATION_INVALID', '配音时长不合法', { status: 422 });
  if (value > MAX_DH_VIDEO_SECONDS + 0.05) {
    throw new DhError('AUDIO_TOO_LONG', `配音约 ${value.toFixed(1)} 秒，超过 Wan 单次 ${MAX_DH_VIDEO_SECONDS} 秒上限；请缩短台词`, {
      status: 422,
      hint: '建议把台词控制在一分钟 240 字以内',
    });
  }
  // 取最接近配音时长的整秒，尽量少做变速；合入时再按实际视频时长微调。
  return Math.max(2, Math.min(MAX_DH_VIDEO_SECONDS, Math.round(value)));
}

// 生成方式：配音 ≤15s/≤15MB 时让 Wan 直接用 reference_audio 出带音轨视频；
// 超过任一条（或 Wan 没返回音轨）时回退到静音视频 + ffmpeg 合入。
export function planDhVideo(audioAsset) {
  const seconds = Number(audioAsset?.durationSeconds) || 0;
  if (!(seconds > 0)) throw new DhError('AUDIO_DURATION_INVALID', '配音时长不合法', { status: 422 });
  const bytes = Number(audioAsset?.bytes) || 0;
  const useReferenceAudio = seconds >= 1
    && seconds <= REFERENCE_AUDIO_MAX_SECONDS
    && bytes > 0
    && bytes <= REFERENCE_AUDIO_MAX_BYTES;
  return {
    useReferenceAudio,
    seconds: useReferenceAudio
      ? Math.max(2, Math.min(MAX_DH_VIDEO_SECONDS, Math.ceil(seconds)))
      : durationForAudio(seconds),
  };
}

function isReferenceAudioRejection(error) {
  if (error?.status !== 422) return false;
  const text = `${error?.code || ''} ${error?.message || ''}`;
  if (/DataInspectionFailed|IPInfringement/iu.test(text)) return false;
  return /reference_audio|InvalidParameter|InvalidMedia|adaptive|base64/iu.test(text);
}

// 配音时长 / 静音视频时长的对齐倍率。atempo >1 加速、<1 放慢；超出范围时钳制并标记。
export function computeRetiming(audioSeconds, videoSeconds, { min = 0.85, max = 1.18 } = {}) {
  const audio = Number(audioSeconds);
  const video = Number(videoSeconds);
  if (!(audio > 0) || !(video > 0)) return null;
  const raw = audio / video;
  const factor = Math.min(max, Math.max(min, raw));
  return {
    audioSeconds: Number(audio.toFixed(3)),
    videoSeconds: Number(video.toFixed(3)),
    raw: Number(raw.toFixed(4)),
    factor: Number(factor.toFixed(4)),
    clamped: Math.abs(raw - factor) > 0.001,
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createDigitalHumanPipeline({
  paths,
  dhStore,
  audioClient,
  videoClient,
  notify = () => {},
  serializeSession = (session) => session,
}) {
  const audioJobs = new Set();
  const cancelledVideos = new Set();
  let activeVideos = 0;
  const cfg = () => effectiveAdcast(paths);
  const pollMs = Math.max(3000, envSeconds('ADCAST_VIDEO_POLL_SECONDS', 6000));
  const timeoutMs = Math.max(60_000, envSeconds('ADCAST_VIDEO_TIMEOUT_SECONDS', 1_500_000));
  const maxVideos = Math.max(1, Number(process.env.ADCAST_DH_MAX_VIDEO_JOBS) || 1);

  function emitAudio(session) {
    notify('adcast.dhAudio', {
      sessionId: session.id,
      audio: {
        status: session.audio?.status,
        audioId: session.audio?.audioId || null,
        stale: Boolean(session.audio?.stale),
        durationSeconds: session.audio?.asset?.durationSeconds || null,
        error: session.audio?.error || null,
      },
      session: serializeSession(session),
    });
  }

  function emitVideo(session, attempt) {
    notify('adcast.dhVideo', {
      sessionId: session.id,
      attempt: attempt
        ? {
            videoAttemptId: attempt.videoAttemptId,
            status: attempt.status,
            taskStatus: attempt.taskStatus,
            polls: attempt.polls,
            note: attempt.note,
            error: attempt.error,
            audioMode: attempt.audioMode || null,
            retiming: attempt.retiming || null,
            asset: attempt.asset ? { width: attempt.asset.width, height: attempt.asset.height, durationSeconds: attempt.asset.durationSeconds, bytes: attempt.asset.bytes } : null,
          }
        : null,
      session: serializeSession(session),
    });
  }

  async function generateAudio(session) {
    const lines = String(session.lines || '').trim();
    if (!lines) throw new DhError('EMPTY_LINES', '先输入角色台词', { status: 400 });
    if (audioJobs.has(session.id) || session.audio?.status === 'generating') {
      throw new DhError('AUDIO_BUSY', '当前会话正在生成配音', { status: 409 });
    }
    const c = cfg();
    if (!c.seedAudioApiKey || !c.seedAudioBaseUrl) {
      throw new DhError('MISSING_CONFIG', '还没有配置 Seed-Audio 的 Base URL / Key', {
        status: 400,
        hint: '在 3040「生图设置 → 数字人 · Seed-Audio 1.5」里填写',
      });
    }
    const snapshot = session.templateSnapshot || {};
    const frameRel = snapshot.reference_image?.path;
    if (!frameRel) throw new DhError('REFERENCE_REQUIRED', '模板没有参考帧', { status: 422 });
    const frameAbs = dhStore.assetAbs(frameRel);
    if (!fs.existsSync(frameAbs)) throw new DhError('REFERENCE_REQUIRED', '模板参考帧文件不存在', { status: 422 });

    audioJobs.add(session.id);
    const previous = session.audio?.asset && audioMatchesSession(session) ? session.audio : null;
    const audioId = `DHA${stamp()}-${shortId()}`;
    const linesSha256 = session.linesSha256;
    const voiceSha256 = session.voiceSha256;
    const parsed = parseVideoPromptSections(snapshot.video_prompt?.text || '');
    const composed = replaceVideoDialogues(snapshot.video_prompt?.text || '', lines, { requireLines: true });
    session.prompt = {
      final: composed.prompt,
      validation: composed.validation,
      warnings: composed.warnings,
      updatedAt: new Date().toISOString(),
    };
    const audioPrompt = buildSeedAudioPrompt({
      identity: snapshot.identity?.description,
      lines,
      voice: session.voice,
      audioBgm: parsed.sections.audioBgm,
      expression: parsed.sections.expression,
      durationHint: estimateSpeechSeconds(lines),
      multiSpeaker: composed.multiSpeaker,
    });
    session.audio = {
      ...(session.audio || {}),
      status: 'generating',
      audioId,
      linesSha256,
      voiceSha256,
      stale: false,
      prompt: audioPrompt,
      asset: null,
      subtitles: [],
      requestId: '',
      usage: null,
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    session.state = 'lines_ready';
    dhStore.saveSession(session);
    emitAudio(session);

    try {
      const generated = await audioClient.generate({
        text: audioPrompt,
        referenceImagePath: frameAbs,
        tempDir: path.join(dhStore.sessionDir(session.id), 'audio', '.prep'),
      });
      const wavRel = `audio/${audioId}.wav`;
      const wavAbs = dhStore.sessionAssetAbs(session.id, wavRel);
      await audioClient.download(generated.audioUrl, wavAbs);
      const info = await probeMediaAsync(wavAbs);
      if (!info?.hasAudio || !info.durationSeconds) throw new DhError('AUDIO_INVALID', 'Seed-Audio 返回的音频无法解析', { status: 502 });
      if (info.durationSeconds > 360) {
        try {
          fs.unlinkSync(wavAbs);
        } catch {
          /* ignore */
        }
        throw new DhError('AUDIO_TOO_LONG', '配音超过 Seed-Audio 单次 6 分钟上限', { status: 422 });
      }
      const warnings = [...composed.warnings];
      const subtitles = [];
      for (let i = 0; i < Math.min(2, generated.subtitleUrls.length); i += 1) {
        const rel = `audio/${audioId}-${i}.srt`;
        try {
          await audioClient.downloadSubtitle(generated.subtitleUrls[i], dhStore.sessionAssetAbs(session.id, rel));
          subtitles.push({ index: i, rel, bytes: fs.statSync(dhStore.sessionAssetAbs(session.id, rel)).size });
        } catch (error) {
          warnings.push(`字幕 ${i + 1} 下载失败：${error.message}`);
        }
      }
      session.audio = {
        ...session.audio,
        status: 'succeeded',
        asset: {
          rel: wavRel,
          sha256: sha256File(wavAbs),
          bytes: fs.statSync(wavAbs).size,
          durationSeconds: info.durationSeconds,
          sampleRate: info.sampleRate,
          channels: info.channels,
          content_type: 'audio/wav',
        },
        subtitles,
        requestId: generated.requestId || '',
        usage: generated.usage || null,
        error: null,
        stale: session.linesSha256 !== linesSha256 || session.voiceSha256 !== voiceSha256,
        finishedAt: new Date().toISOString(),
      };
      session.state = 'audio_ready';
      session.warnings = [...new Set([...(session.warnings || []), ...warnings])];
      dhStore.saveSession(session);
      emitAudio(session);
      return { session, warnings };
    } catch (error) {
      const message = error?.message || String(error);
      if (previous) {
        session.audio = {
          ...previous,
          status: 'succeeded',
          error: { code: error?.code || 'AUDIO_FAILED', message, hint: error?.hint || '', at: new Date().toISOString() },
        };
        session.state = 'audio_ready';
        dhStore.saveSession(session);
        emitAudio(session);
        return { session, warnings: [`本次配音失败，保留上一版可用配音：${message}`] };
      }
      session.audio = {
        ...session.audio,
        status: 'failed',
        error: { code: error?.code || 'AUDIO_FAILED', message, hint: error?.hint || '', at: new Date().toISOString() },
        finishedAt: new Date().toISOString(),
      };
      session.state = 'lines_ready';
      dhStore.saveSession(session);
      emitAudio(session);
      throw new DhError(error?.code || 'AUDIO_FAILED', message, {
        status: error?.status || 502,
        hint: error?.hint || '',
      });
    } finally {
      audioJobs.delete(session.id);
    }
  }

  async function finishAttempt(session, attempt, videoUrl) {
    const dir = dhStore.attemptDir(session.id, attempt.videoAttemptId);
    ensureDir(dir);
    const wanAbs = path.join(dir, 'wan.mp4');
    const clipAbs = path.join(dir, 'clip.mp4');
    await videoClient.download(videoUrl, wanAbs);
    if (!fs.existsSync(wanAbs) || sniff(wanAbs) !== 'video') throw new DhError('BAD_RESPONSE', 'Wan 返回的视频无法识别', { status: 502 });
    const wanInfo = await probeMediaAsync(wanAbs);
    if (!wanInfo?.hasVideo) throw new DhError('BAD_RESPONSE', 'Wan 返回的文件没有视频流', { status: 502 });
    const audioAbs = dhStore.sessionAssetAbs(session.id, attempt.audio.rel);
    if (!fs.existsSync(audioAbs)) throw new DhError('AUDIO_REQUIRED', '配音文件不存在，请重新生成配音', { status: 409 });
    const requestedReference = attempt.audioMode === 'reference' || attempt.audioModeRequested === 'reference';
    const nativeAudio = attempt.audioMode === 'reference' && wanInfo.hasAudio;
    const notes = [];
    let finalInfo = null;
    if (nativeAudio) {
      try {
        fs.copyFileSync(wanAbs, clipAbs);
      } catch (error) {
        throw new DhError('MUX_WRITE_FAILED', `成片落盘失败：${error.message}`, { status: 500 });
      }
      finalInfo = await probeMediaAsync(clipAbs);
      if (!finalInfo?.hasVideo || !finalInfo?.hasAudio) throw new DhError('MUX_FAILED', 'Wan 返回的视频缺少音轨', { status: 502 });
      attempt.retiming = null;
      attempt.silent = null;
      notes.push('Wan 已参考 Seed-Audio 配音生成带音轨视频');
    } else {
      if (requestedReference) notes.push('Wan 参考音频未生效，已回退静音+合入');
      const retiming = computeRetiming(attempt.audio.durationSeconds, wanInfo.durationSeconds);
      const tempo = retiming ? retiming.factor : 1;
      const targetSeconds = retiming ? retiming.videoSeconds : null;
      let filterFallback = false;
      if (retiming) {
        try {
          await muxAudioVideoAsync({ video: wanAbs, audio: audioAbs, out: clipAbs, tempo, targetSeconds });
        } catch (error) {
          if (error?.code !== 'MUX_FAILED') throw error;
          filterFallback = true;
          await muxAudioVideoAsync({ video: wanAbs, audio: audioAbs, out: clipAbs });
        }
      } else {
        await muxAudioVideoAsync({ video: wanAbs, audio: audioAbs, out: clipAbs });
      }
      finalInfo = await probeMediaAsync(clipAbs);
      if (!finalInfo?.hasVideo || !finalInfo?.hasAudio) throw new DhError('MUX_FAILED', '成片缺少视频或音频流', { status: 502 });
      attempt.silent = {
        rel: `attempts/${attempt.videoAttemptId}/wan.mp4`,
        sha256: sha256File(wanAbs),
        bytes: fs.statSync(wanAbs).size,
      };
      attempt.retiming = retiming ? { ...retiming, targetSeconds, fallback: filterFallback } : null;
      if (retiming && !filterFallback && Math.abs(retiming.factor - 1) > 0.005) {
        notes.push(`已按配音时长校准节奏：${retiming.audioSeconds.toFixed(2)}s → ${retiming.videoSeconds.toFixed(2)}s（×${retiming.factor.toFixed(3)}）`);
      }
      if (retiming?.clamped) notes.push('配音与视频时长差较大，变速已限制在 0.85–1.18 倍，结尾仍可能有偏差');
      if (filterFallback) notes.push('节奏过滤器合成失败，已按原始音轨合入，音画可能有偏差');
      if (finalInfo.videoDurationSeconds && finalInfo.audioDurationSeconds && Math.abs(finalInfo.videoDurationSeconds - finalInfo.audioDurationSeconds) > 0.3) {
        notes.push('成片音视频流时长仍有差异，可重新生成或缩短台词');
      }
    }
    attempt.audioModeRequested = requestedReference ? 'reference' : 'mux';
    attempt.audioMode = nativeAudio ? 'reference' : 'mux';
    attempt.asset = {
      rel: `attempts/${attempt.videoAttemptId}/clip.mp4`,
      sha256: sha256File(clipAbs),
      bytes: fs.statSync(clipAbs).size,
      width: finalInfo.width,
      height: finalInfo.height,
      durationSeconds: finalInfo.durationSeconds,
      provider: nativeAudio ? 'wan-video+reference-audio' : 'wan-video+seed-audio',
    };
    attempt.status = 'succeeded';
    attempt.finishedAt = new Date().toISOString();
    attempt.error = null;
    attempt.note = notes.join('；');
    session.video.selectedAttemptId = attempt.videoAttemptId;
    session.video.lastError = null;
    session.state = 'video_ready';
    dhStore.saveSession(session);
    emitVideo(session, attempt);
    return attempt;
  }

  async function generateVideo(session, { duration, ratio, resolution, model } = {}) {
    if (session.audio?.status !== 'succeeded' || !session.audio?.asset) {
      throw new DhError('AUDIO_REQUIRED', '先生成配音，再生成视频', { status: 409 });
    }
    const selectedModel = String(model === undefined ? session.videoModel || '' : model || '').trim() || cfg().videoModel;
    if (!/^[A-Za-z0-9._:/-]{1,80}$/u.test(selectedModel)) {
      throw new DhError('INVALID_INPUT', '视频模型名不合法', { status: 400 });
    }
    if (session.audio.stale || !audioMatchesSession(session)) {
      throw new DhError('AUDIO_STALE', '台词或音色已修改，请重新生成配音', { status: 409, hint: '重新生成配音后再生成视频，保证音画一致' });
    }
    if (session.video?.activeAttemptId) throw new DhError('VIDEO_BUSY', '当前会话正在生成视频', { status: 409 });
    if (activeVideos >= maxVideos) throw new DhError('VIDEO_LIMIT', '视频生成任务已满，请稍后再试', { status: 429 });
    // 配音 ≤15s/≤15MB 时，Wan 直接把配音当 reference_audio 生成带音轨视频；
    // 更长时回退到静音视频 + ffmpeg 合入。视频时长始终由配音实际时长决定。
    const plan = planDhVideo(session.audio.asset);
    let effectiveReference = plan.useReferenceAudio;
    let finalDuration = plan.seconds;
    if (finalDuration > MAX_DH_VIDEO_SECONDS) throw new DhError('VIDEO_TOO_LONG', `视频时长不能超过 ${MAX_DH_VIDEO_SECONDS} 秒`, { status: 400 });
    let composed = replaceVideoDialogues(session.templateSnapshot?.video_prompt?.text || '', session.lines, {
      requireLines: true,
      pacingSeconds: finalDuration,
      audioReference: effectiveReference,
    });
    if (!composed.validation.ok) {
      throw new DhError('PROMPT_INVALID', `视频 prompt 缺少段落：${composed.validation.missing.join('、') || '内容'}`, { status: 422 });
    }
    session.prompt = {
      final: composed.prompt,
      validation: composed.validation,
      warnings: composed.warnings,
      updatedAt: new Date().toISOString(),
    };
    const baseRatio = ['16:9', '9:16', '1:1'].includes(ratio)
      ? ratio
      : (['16:9', '9:16', '1:1'].includes(session.templateSnapshot?.source?.videoRatio) ? session.templateSnapshot.source.videoRatio : cfg().videoRatio);
    const attempt = {
      videoAttemptId: `DHV${stamp()}-${shortId()}`,
      attemptId: null,
      kind: 'dh-video',
      status: 'submitting',
      provider: 'wan-video',
      model: selectedModel,
      taskId: null,
      taskStatus: '',
      polls: 0,
      prompt: composed.prompt,
      audio: {
        rel: session.audio.asset.rel,
        sha256: session.audio.asset.sha256,
        durationSeconds: session.audio.asset.durationSeconds,
        bytes: session.audio.asset.bytes,
      },
      audioMode: effectiveReference ? 'reference' : 'mux',
      audioModeRequested: effectiveReference ? 'reference' : 'mux',
      audioReference: effectiveReference
        ? { rel: session.audio.asset.rel, durationSeconds: session.audio.asset.durationSeconds, bytes: session.audio.asset.bytes }
        : null,
      duration: finalDuration,
      ratio: effectiveReference ? 'adaptive' : baseRatio,
      resolution: '720P',
      audioEnabled: effectiveReference,
      asset: null,
      silent: null,
      error: null,
      note: '',
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    attempt.attemptId = attempt.videoAttemptId;
    session.video.attempts.push(attempt);
    session.video.activeAttemptId = attempt.videoAttemptId;
    session.video.lastError = null;
    session.state = 'video_generating';
    dhStore.saveSession(session);
    emitVideo(session, attempt);
    activeVideos += 1;

    try {
      const frameAbs = dhStore.assetAbs(session.templateSnapshot?.reference_image?.path);
      const audioAbs = effectiveReference ? dhStore.sessionAssetAbs(session.id, session.audio.asset.rel) : null;
      const submitVideo = (reference) => videoClient.submit({
        model: selectedModel,
        prompt: composed.prompt,
        images: [frameAbs],
        audioUris: reference && audioAbs ? [audioAbs] : [],
        duration: finalDuration,
        ratio: reference ? 'adaptive' : baseRatio,
        resolution: '720P',
        audio: reference,
      });
      let submitted;
      try {
        submitted = await submitVideo(effectiveReference);
      } catch (error) {
        if (!effectiveReference || !isReferenceAudioRejection(error)) throw error;
        // Wan 端点不接受 reference_audio/adaptive/base64 时，退回静音视频 + 合入，避免流程中断。
        effectiveReference = false;
        finalDuration = durationForAudio(session.audio.asset.durationSeconds);
        composed = replaceVideoDialogues(session.templateSnapshot?.video_prompt?.text || '', session.lines, {
          requireLines: true,
          pacingSeconds: finalDuration,
          audioReference: false,
        });
        attempt.prompt = composed.prompt;
        attempt.audioMode = 'mux';
        attempt.audioModeRequested = 'reference';
        attempt.audioReference = null;
        attempt.audioEnabled = false;
        attempt.ratio = baseRatio;
        attempt.duration = finalDuration;
        attempt.note = 'Wan 参考音频请求被拒绝，已回退静音+合入';
        session.prompt = {
          final: composed.prompt,
          validation: composed.validation,
          warnings: composed.warnings,
          updatedAt: new Date().toISOString(),
        };
        dhStore.saveSession(session);
        emitVideo(session, attempt);
        submitted = await submitVideo(false);
      }
      attempt.taskId = submitted.taskId;
      attempt.taskStatus = submitted.taskStatus || 'PENDING';
      attempt.status = 'submitted';
      dhStore.saveSession(session);
      emitVideo(session, attempt);

      const deadline = Date.now() + timeoutMs;
      let done = false;
      while (Date.now() < deadline) {
        if (cancelledVideos.has(attempt.videoAttemptId)) {
          attempt.status = 'cancelled';
          attempt.note = '已停止本地等待；远程任务可能继续生成并计费，可稍后继续查询';
          attempt.finishedAt = new Date().toISOString();
          session.video.lastError = { code: 'CANCELLED', message: attempt.note, at: new Date().toISOString() };
          session.state = 'audio_ready';
          done = true;
          break;
        }
        await sleep(pollMs);
        const polled = await videoClient.poll(attempt.taskId);
        attempt.polls += 1;
        attempt.taskStatus = polled.rawStatus || attempt.taskStatus;
        if (polled.state === 'failed') {
          attempt.status = 'failed';
          attempt.error = { code: polled.code || 'VIDEO_FAILED', message: polled.message || '视频生成失败', at: new Date().toISOString() };
          attempt.finishedAt = new Date().toISOString();
          session.video.lastError = attempt.error;
          session.state = 'audio_ready';
          done = true;
          break;
        }
        if (polled.state === 'succeeded') {
          if (!polled.videoUrl) throw new DhError('BAD_RESPONSE', '视频任务成功但没有返回视频地址', { status: 502 });
          await finishAttempt(session, attempt, polled.videoUrl);
          done = true;
          break;
        }
        attempt.status = 'polling';
        dhStore.saveSession(session);
        if (attempt.polls % 5 === 0) emitVideo(session, attempt);
      }
      if (!done) {
        attempt.status = 'failed';
        attempt.note = '等待超时；taskId 已保留，可继续查询';
        attempt.error = { code: 'TIMEOUT', message: '视频生成等待超时', at: new Date().toISOString() };
        attempt.finishedAt = new Date().toISOString();
        session.video.lastError = attempt.error;
        session.state = 'audio_ready';
      }
    } catch (error) {
      attempt.status = 'failed';
      attempt.error = { code: error?.code || 'VIDEO_FAILED', message: error?.message || String(error), hint: error?.hint || '', at: new Date().toISOString() };
      attempt.finishedAt = new Date().toISOString();
      session.video.lastError = attempt.error;
      session.state = 'audio_ready';
      dhStore.saveSession(session);
      emitVideo(session, attempt);
      throw error;
    } finally {
      session.video.activeAttemptId = null;
      if (session.state === 'video_generating' && attempt.status !== 'succeeded') {
        session.state = 'audio_ready';
        if (!session.video.lastError) session.video.lastError = attempt.error || { code: attempt.status || 'VIDEO_FAILED', message: attempt.note || '视频未完成', at: new Date().toISOString() };
      }
      cancelledVideos.delete(attempt.videoAttemptId);
      activeVideos = Math.max(0, activeVideos - 1);
      dhStore.saveSession(session);
      emitVideo(session, attempt);
    }
    return attempt;
  }

  async function pollVideoAttempt(sessionId, attemptId) {
    const session = dhStore.getSession(sessionId);
    const attempt = (session.video?.attempts || []).find((item) => item.videoAttemptId === attemptId);
    if (!attempt) throw new DhError('NOT_FOUND', '找不到视频 attempt', { status: 404 });
    if (!attempt.taskId) throw new DhError('NOT_FOUND', '这个 attempt 没有 taskId，无法续查', { status: 404 });
    const polled = await videoClient.poll(attempt.taskId);
    attempt.polls = Number(attempt.polls || 0) + 1;
    attempt.taskStatus = polled.rawStatus || attempt.taskStatus;
    if (polled.state === 'failed') {
      attempt.status = 'failed';
      attempt.error = { code: polled.code || 'VIDEO_FAILED', message: polled.message || '视频生成失败', at: new Date().toISOString() };
      attempt.finishedAt = new Date().toISOString();
      session.video.lastError = attempt.error;
      dhStore.saveSession(session);
      emitVideo(session, attempt);
      return { attempt, session };
    }
    if (polled.state === 'succeeded') {
      if (!polled.videoUrl) throw new DhError('BAD_RESPONSE', '视频任务成功但没有返回视频地址', { status: 502 });
      await finishAttempt(session, attempt, polled.videoUrl);
      return { attempt, session };
    }
    attempt.status = 'polling';
    dhStore.saveSession(session);
    emitVideo(session, attempt);
    return { attempt, session };
  }

  function cancelVideo(session) {
    const id = session.video?.activeAttemptId;
    if (!id) return false;
    cancelledVideos.add(id);
    const attempt = (session.video.attempts || []).find((item) => item.videoAttemptId === id);
    if (attempt) {
      attempt.note = '已请求本地停止；远程任务可能继续生成并计费，可稍后继续查询';
      dhStore.saveSession(session);
      emitVideo(session, attempt);
    }
    return true;
  }

  function estimate(duration) {
    return { seconds: Number(duration) || 0, costYuan: Number(((Number(duration) || 0) * 0.6).toFixed(2)), costPerSecond: 0.6 };
  }

  function availableVideoSlots() {
    return Math.max(0, maxVideos - activeVideos);
  }

  return { generateAudio, generateVideo, pollVideoAttempt, cancelVideo, estimate, durationForAudio, availableVideoSlots, maxVideoSeconds: MAX_DH_VIDEO_SECONDS };
}
