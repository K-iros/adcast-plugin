// adcast 上传与视频抽帧：不调视觉模型，只做落盘、magic 校验、ffprobe、ffmpeg。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { ensureDir } from './adcast-paths.mjs';

export const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp']);
export const VIDEO_EXT = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi']);
export const IMAGE_MAX_BYTES = 20 * 1024 * 1024;
export const VIDEO_MAX_BYTES = 500 * 1024 * 1024;

function envInt(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

// 批量导入需要更大的会话配额；可用环境变量覆盖。
export const SESSION_UPLOAD_MAX = envInt('ADCAST_UPLOAD_MAX_FILES', 50);
export const SESSION_UPLOAD_BYTES = envInt('ADCAST_UPLOAD_MAX_BYTES', 5 * 1024 * 1024 * 1024);

export class MediaError extends Error {
  constructor(status, message, { code = 'MEDIA_ERROR', hint = '' } = {}) {
    super(message);
    this.name = 'MediaError';
    this.status = status;
    this.code = code;
    this.hint = hint;
  }
}

export function kindForName(name) {
  const ext = path.extname(String(name || '')).toLowerCase();
  if (IMAGE_EXT.has(ext)) return 'image';
  if (VIDEO_EXT.has(ext)) return 'video';
  return null;
}

function ascii(buf, start, end) {
  return buf.subarray(start, end).toString('latin1');
}

export function sniff(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(16);
    const n = fs.readSync(fd, buf, 0, 16, 0);
    if (n < 12) return null;
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image';
    if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image';
    if (ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 12) === 'WEBP') return 'image';
    if (ascii(buf, 0, 4) === 'GIF8') return 'image';
    if (ascii(buf, 0, 2) === 'BM') return 'image';
    if (ascii(buf, 4, 8) === 'ftyp') return 'video';
    if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'video';
    if (ascii(buf, 0, 4) === 'RIFF' && ascii(buf, 8, 12) === 'AVI ') return 'video';
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

export function saveUpload(req, dest, maxBytes) {
  ensureDir(path.dirname(dest));
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const ws = fs.createWriteStream(dest);
    let bytes = 0;
    let settled = false;
    const fail = (error) => {
      if (settled) return;
      settled = true;
      try {
        ws.destroy();
        req.destroy();
      } catch {
        /* ignore */
      }
      try {
        if (fs.existsSync(dest)) fs.unlinkSync(dest);
      } catch {
        /* ignore */
      }
      reject(error);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      bytes += chunk.length;
      hash.update(chunk);
      if (bytes > maxBytes) {
        fail(new MediaError(413, `文件超过上限（${Math.round(maxBytes / 1024 / 1024)}MB）`, { code: 'TOO_LARGE' }));
        return;
      }
      if (!ws.write(chunk)) {
        req.pause();
        ws.once('drain', () => req.resume());
      }
    });
    req.on('end', () => {
      if (settled) return;
      ws.end();
    });
    req.on('error', (error) => fail(new MediaError(400, `上传中断：${error.message}`, { code: 'UPLOAD_ERROR' })));
    ws.on('error', (error) => fail(new MediaError(500, `写入上传文件失败：${error.message}`)));
    ws.on('finish', () => {
      if (settled) return;
      settled = true;
      if (!bytes) {
        try {
          fs.unlinkSync(dest);
        } catch {
          /* ignore */
        }
        reject(new MediaError(400, '上传文件是空的', { code: 'EMPTY_UPLOAD' }));
        return;
      }
      resolve({ bytes, sha256: hash.digest('hex'), path: dest });
    });
  });
}

export function probe(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], {
    windowsHide: true,
    timeout: 30_000,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
  });
  if (r.error || r.status !== 0) return null;
  try {
    const data = JSON.parse(r.stdout);
    const stream = (data.streams || []).find((item) => item.codec_type === 'video') || {};
    const duration = Number(data.format?.duration ?? stream.duration ?? 0);
    return {
      durationSeconds: Number.isFinite(duration) && duration > 0 ? Number(duration.toFixed(3)) : null,
      width: Number(stream.width) || null,
      height: Number(stream.height) || null,
      codec: stream.codec_name || null,
    };
  } catch {
    return null;
  }
}

export function extractFrame(video, outFile, timestampSec) {
  ensureDir(path.dirname(outFile));
  const t = Math.max(0, Number(timestampSec) || 0);
  const r = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-y', '-ss', String(t), '-i', video, '-frames:v', '1', '-q:v', '2', outFile],
    { windowsHide: true, timeout: 60_000, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 },
  );
  if (r.error || r.status !== 0 || !fs.existsSync(outFile) || fs.statSync(outFile).size === 0) {
    return null;
  }
  return { path: outFile, timestampSec: t };
}

export function extractFrames(video, outDir, { count = 8, duration = null, prefix = 'frame' } = {}) {
  ensureDir(outDir);
  const info = duration ? { durationSeconds: duration } : probe(video) || {};
  const total = Number(info.durationSeconds || 0);
  if (!total || total <= 0) return [];
  const frames = [];
  for (let i = 1; i <= count; i += 1) {
    const t = Number(((total * i) / (count + 1)).toFixed(2));
    const out = path.join(outDir, `${prefix}-${String(i).padStart(2, '0')}-${String(t).replace('.', '_')}.jpg`);
    const frame = extractFrame(video, out, t);
    if (frame) frames.push({ timestampSec: t, path: frame.path });
  }
  return frames;
}

// 视觉模型输入：压到 1024×1024 内的小 JPEG，避免 base64 过大。
export function shrinkForVision(image, outFile, maxSide = 1024) {
  ensureDir(path.dirname(outFile));
  const size = Math.max(256, Math.min(2048, Number(maxSide) || 1024));
  const r = spawnSync(
    'ffmpeg',
    [
      '-hide_banner', '-y', '-i', image,
      '-vf', `scale=${size}:${size}:force_original_aspect_ratio=decrease`,
      '-frames:v', '1', '-q:v', '3', outFile,
    ],
    { windowsHide: true, timeout: 60_000, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 },
  );
  if (r.error || r.status !== 0 || !fs.existsSync(outFile) || fs.statSync(outFile).size === 0) return null;
  return { path: outFile, mime: 'image/jpeg', bytes: fs.statSync(outFile).size };
}

function runTool(command, args, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ error });
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
        if (process.platform === 'win32' && child.pid) {
          spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
        }
      } catch {
        /* ignore */
      }
      finish({ error: new Error(`超时（${Math.round(timeoutMs / 1000)}s）`), timedOut: true });
    }, timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      if (stdout.length > 4 * 1024 * 1024) stdout = stdout.slice(-4 * 1024 * 1024);
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      if (stderr.length > 1024 * 1024) stderr = stderr.slice(-1024 * 1024);
    });
    child.on('error', (error) => finish({ error }));
    child.on('close', (code) => finish({ code, stdout, stderr }));
  });
}

export async function probeAsync(file) {
  const r = await runTool('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], 30_000);
  if (r.error || r.code !== 0) return null;
  try {
    const data = JSON.parse(r.stdout);
    const stream = (data.streams || []).find((item) => item.codec_type === 'video') || {};
    const duration = Number(data.format?.duration ?? stream.duration ?? 0);
    return {
      durationSeconds: Number.isFinite(duration) && duration > 0 ? Number(duration.toFixed(3)) : null,
      width: Number(stream.width) || null,
      height: Number(stream.height) || null,
      codec: stream.codec_name || null,
    };
  } catch {
    return null;
  }
}

export function sniffAudio(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(16);
    const n = fs.readSync(fd, buf, 0, 16, 0);
    if (n < 4) return null;
    if (ascii(buf, 0, 4) === 'RIFF' && n >= 12 && ascii(buf, 8, 12) === 'WAVE') return 'wav';
    if (ascii(buf, 0, 4) === 'OggS') return 'ogg';
    if (ascii(buf, 0, 4) === 'fLaC') return 'flac';
    if (ascii(buf, 0, 3) === 'ID3') return 'mp3';
    if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return 'mp3';
    return null;
  } catch {
    return null;
  } finally {
    if (fd != null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

export async function probeMediaAsync(file) {
  const r = await runTool('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], 30_000);
  if (r.error || r.code !== 0) return null;
  try {
    const data = JSON.parse(r.stdout);
    const streams = data.streams || [];
    const video = streams.find((item) => item.codec_type === 'video' && !item.disposition?.attached_pic) || null;
    const audio = streams.find((item) => item.codec_type === 'audio') || null;
    const primary = video || audio || {};
    const duration = Number(data.format?.duration ?? primary.duration ?? 0);
    const videoDuration = Number(video?.duration ?? (video ? duration : 0));
    const audioDuration = Number(audio?.duration ?? (audio ? duration : 0));
    const seconds = (value) => (Number.isFinite(value) && value > 0 ? Number(value.toFixed(3)) : null);
    return {
      durationSeconds: seconds(duration),
      videoDurationSeconds: seconds(videoDuration),
      audioDurationSeconds: seconds(audioDuration),
      width: Number(video?.width) || null,
      height: Number(video?.height) || null,
      videoCodec: video?.codec_name || null,
      audioCodec: audio?.codec_name || null,
      sampleRate: Number(audio?.sample_rate) || null,
      channels: Number(audio?.channels) || null,
      hasVideo: Boolean(video),
      hasAudio: Boolean(audio),
    };
  } catch {
    return null;
  }
}

// Seed-Audio 参考音频：>15s 截断到 14.9s；<1s 用 apad 补到 1s。统一 44.1k/mono/PCM。
export async function trimAudioAsync(
  file,
  out,
  { maxSeconds = 14.9, sampleRate = 44100, channels = 1, padToSeconds = null, timeoutMs = 120_000 } = {},
) {
  if (!fs.existsSync(file)) throw new MediaError(404, '音频文件不存在', { code: 'AUDIO_INPUT_MISSING' });
  ensureDir(path.dirname(out));
  const args = ['-hide_banner', '-y', '-i', file, '-vn'];
  if (Number(padToSeconds) > 0) {
    const target = Number(padToSeconds);
    args.push('-af', `apad=whole_dur=${target}`, '-t', String(target));
  } else {
    args.push('-t', String(Number(maxSeconds)));
  }
  args.push('-ar', String(Number(sampleRate) || 44100), '-ac', String(Number(channels) || 1), '-acodec', 'pcm_s16le', out);
  const r = await runTool('ffmpeg', args, timeoutMs);
  if (r.error || r.code !== 0 || !fs.existsSync(out) || fs.statSync(out).size === 0) {
    const detail = String(r.stderr || r.error?.message || '').trim().slice(-600);
    throw new MediaError(502, `音频处理失败${detail ? `：${detail}` : ''}`, { code: 'AUDIO_PROCESS_FAILED' });
  }
  const info = await probeMediaAsync(out);
  if (!info?.hasAudio || !info.durationSeconds) {
    throw new MediaError(502, '音频处理结果无法解析', { code: 'AUDIO_PROCESS_INVALID' });
  }
  return { path: out, bytes: fs.statSync(out).size, info };
}

export async function muxAudioVideoAsync({ video, audio, out, tempo = 1, targetSeconds = null, timeoutMs = 180_000 }) {
  if (!fs.existsSync(video)) throw new MediaError(404, '视频文件不存在', { code: 'MUX_INPUT_MISSING' });
  if (!fs.existsSync(audio)) throw new MediaError(404, '音频文件不存在', { code: 'MUX_INPUT_MISSING' });
  const tempoValue = Number(tempo);
  if (!Number.isFinite(tempoValue) || tempoValue <= 0) throw new MediaError(500, '音轨变速倍率不合法', { code: 'MUX_BAD_TEMPO' });
  const target = Number(targetSeconds);
  const hasTarget = Number.isFinite(target) && target > 0;
  const adjustTempo = Math.abs(tempoValue - 1) > 0.005;
  if (adjustTempo && (tempoValue < 0.5 || tempoValue > 100)) {
    throw new MediaError(500, '音轨变速倍率超出 ffmpeg atempo 范围（0.5–100）', { code: 'MUX_BAD_TEMPO' });
  }
  ensureDir(path.dirname(out));
  const part = `${out}.part.mp4`;
  removeFileQuiet(part);
  const filters = [];
  if (adjustTempo) filters.push(`atempo=${tempoValue.toFixed(6)}`);
  if (hasTarget) filters.push(`apad=whole_dur=${target.toFixed(6)}`);
  const args = ['-hide_banner', '-y', '-i', video, '-i', audio];
  if (filters.length) {
    args.push('-filter_complex', `[1:a]${filters.join(',')}[a]`, '-map', '0:v:0', '-map', '[a]');
  } else {
    args.push('-map', '0:v:0', '-map', '1:a:0');
  }
  args.push('-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-shortest', '-movflags', '+faststart', part);
  const r = await runTool('ffmpeg', args, timeoutMs);
  if (r.error || r.code !== 0 || !fs.existsSync(part) || fs.statSync(part).size === 0) {
    removeFileQuiet(part);
    const tail = String(r.stderr || r.error?.message || '').trim().slice(-600);
    throw new MediaError(502, `音视频合成失败${tail ? `：${tail}` : ''}`, { code: 'MUX_FAILED', hint: '检查 ffmpeg 是否可用、输入文件是否完整' });
  }
  try {
    if (fs.existsSync(out)) fs.unlinkSync(out);
    fs.renameSync(part, out);
  } catch (error) {
    removeFileQuiet(part);
    throw new MediaError(500, `合成文件落盘失败：${error.message}`, { code: 'MUX_WRITE_FAILED' });
  }
  return { path: out, bytes: fs.statSync(out).size };
}

export async function extractFrameAsync(video, outFile, timestampSec) {
  ensureDir(path.dirname(outFile));
  const t = Math.max(0, Number(timestampSec) || 0);
  const r = await runTool(
    'ffmpeg',
    ['-hide_banner', '-y', '-ss', String(t), '-i', video, '-frames:v', '1', '-q:v', '2', outFile],
    60_000,
  );
  if (r.error || r.code !== 0 || !fs.existsSync(outFile) || fs.statSync(outFile).size === 0) return null;
  return { path: outFile, timestampSec: t };
}

export async function extractFramesAsync(video, outDir, { count = 8, duration = null, prefix = 'frame' } = {}) {
  ensureDir(outDir);
  const info = duration ? { durationSeconds: duration } : (await probeAsync(video)) || {};
  const total = Number(info.durationSeconds || 0);
  if (!total || total <= 0) return [];
  const frames = [];
  for (let i = 1; i <= count; i += 1) {
    const t = Number(((total * i) / (count + 1)).toFixed(2));
    const out = path.join(outDir, `${prefix}-${String(i).padStart(2, '0')}-${String(t).replace('.', '_')}.jpg`);
    const frame = await extractFrameAsync(video, out, t);
    if (frame) frames.push({ timestampSec: t, path: frame.path });
  }
  return frames;
}

export function removeFileQuiet(file) {
  try {
    if (file && fs.existsSync(file)) fs.unlinkSync(file);
  } catch {
    /* ignore */
  }
}
