// 画面处理（ffmpeg / ffprobe / python PIL），纯代码：取帧、把素材整理成镜头长度的 1920×1080 视频、拼对照图。
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import crypto from 'node:crypto';
import {ROOT} from './env.mjs';

const run = (bin, args, what) => {
  const r = spawnSync(bin, args, {encoding:'utf8', maxBuffer:64 * 1024 * 1024});
  if (r.status !== 0) throw new Error(`${what} 失败：${(r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' / ')}`);
  return r.stdout;
};
export const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
export const isVideo = file => /\.(mp4|mov|m4v|webm)$/iu.test(file);
export const isImage = file => /\.(png|jpe?g|webp)$/iu.test(file);

export function probe(file) {
  const out = JSON.parse(run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,r_frame_rate:format=duration', '-of', 'json', file], 'ffprobe'));
  const video = (out.streams || []).find(s => s.codec_type === 'video') || {};
  const [n, d] = String(video.r_frame_rate || '0/1').split('/').map(Number);
  return {duration:Number(out.format?.duration || 0), width:video.width || 0, height:video.height || 0, fps:d ? n / d : 0, hasAudio:(out.streams || []).some(s => s.codec_type === 'audio')};
}

/** 取一帧，缩到 width 宽的 jpg（给大脑看的图都小一点，省上下文）。 */
export function frameAt(file, seconds, out, width = 640) {
  fs.mkdirSync(path.dirname(out), {recursive:true});
  if (isImage(file)) { run('ffmpeg', ['-y', '-v', 'error', '-i', file, '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '4', out], '缩图'); return out; } // 动图只取第一帧
  const {duration} = probe(file);
  const t = Math.max(0, Math.min(seconds, Math.max(0, duration - 0.05)));
  run('ffmpeg', ['-y', '-v', 'error', '-ss', t.toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '4', out], '取帧');
  return out;
}

/** 按比例取几帧（0–1），返回 [{file, seconds}]。 */
export function framesOf(file, fractions, dir, width = 640, tag = 'f') {
  const duration = isImage(file) ? 0 : probe(file).duration;
  return fractions.map((fraction, index) => {
    const seconds = duration * fraction;
    return {file:frameAt(file, seconds, path.join(dir, `${tag}-${index + 1}-${Math.round(seconds * 1000)}.jpg`), width), seconds:+seconds.toFixed(2)};
  });
}

/** 铺满 1920×1080 的那一步（filter_complex 片段，[in] → [out]）。
 *  cover：放大裁满。contain：素材完整放在中间，两边（竖屏素材）或上下不留黑边，用同一段素材放大铺满当底、高斯模糊、稍微压暗。 */
const FILL = {sigma:36, darken:-0.09, saturation:0.85}, ZOOM_UP = 4; // 模糊底：高斯模糊、压暗、降一点饱和；缓推先放大几倍再推
export function fillFilter(fit, inLabel = '0:v', outLabel = 'base') {
  if (fit !== 'contain') return `[${inLabel}]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,setsar=1[${outLabel}]`;
  return `[${inLabel}]split=2[fillbg][fillfg];[fillbg]scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,gblur=sigma=${FILL.sigma},eq=brightness=${FILL.darken}:saturation=${FILL.saturation}[fillblur];`
    + `[fillfg]scale=1920:1080:force_original_aspect_ratio=decrease[fillfit];[fillblur][fillfit]overlay=(W-w)/2:(H-h)/2,setsar=1[${outLabel}]`;
}
/** 整理出的片段一律是有限范围、BT.601 矩阵，并写明标记（2026-11-30 复核，用户定“这次一起修”）：
 *  - 素材五花八门：jpg 静图是全范围、标 601；客户和素材库的视频常标 709；万相视频、PNG 不标。
 *  - 3050 渲染用的 HyperFrames 抽帧不认矩阵标记，一律按 601 读，所以统一成 601 才显示对；没标的本来就按 601 读，换算时值不变，万相视频和 PNG 不会变色。
 *  - 范围统一成有限范围：全范围的按标记换算，没标的值不变。以前全范围段打头、后面接没标范围的段，拼接重编码时后面那段会发灰。
 *  - 标记写成 tv + bt470bg（原色、传输特性不标），各段参数完全一致，一镜里换底能直接 -c copy 拼。 */
const TO_RENDER = 'scale=out_range=tv:out_color_matrix=bt601,format=yuv420p,setparams=range=tv:colorspace=bt470bg:color_primaries=unknown:color_trc=unknown';
export const ZOOM_TOTAL = 0.05; // 静态图缓推：整镜从 1 推到 1.05，匀速，不中途停

/** 把一个素材整理成恰好 frames 帧、1920×1080、30fps 的无声视频。
 *  视频：从 start 秒开始取；够长就 1× 截取，不够长先放慢（最慢 0.5×），还不够就停在最后一帧。图片：做成静止视频（zoom=true 时缓慢推近）。
 *  fit = cover（裁满画面）/ contain（完整放进画面，空出来的地方用模糊底铺满，见 fillFilter）。background 只为旧调用方保留，不再用。
 *  缓推不抖（v2.8）：zoompan 每帧把裁剪位置取整到整像素，在 1920 宽上直接推，慢推时画面一抖一抖；先放大几倍（ZOOM_UP）再推、输出时缩回 1920，取整误差只剩几分之一像素。
 *  图片只读一帧，放大只做一次，zoompan 用 d=frames 从这一帧出全部帧。 */
export function normalizeClip({source, out, frames, fps = 30, start = 0, fit = 'cover', zoom = false}) {
  fs.mkdirSync(path.dirname(out), {recursive:true});
  const seconds = frames / fps;
  let graph, input;
  if (isImage(source)) {
    input = ['-i', source];
    graph = zoom
      ? `${fillFilter(fit)};[base]scale=${1920 * ZOOM_UP}:${1080 * ZOOM_UP}:flags=bicubic,zoompan=z='1+${ZOOM_TOTAL}*on/${Math.max(1, frames - 1)}':d=${frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1920x1080:fps=${fps},${TO_RENDER}[v]`
      : `${fillFilter(fit)};[base]loop=loop=${frames}:size=1:start=0,fps=${fps},${TO_RENDER}[v]`;
  } else {
    const {duration} = probe(source);
    const left = Math.max(0.05, duration - start);
    const speed = left >= seconds ? 1 : Math.max(0.5, left / seconds);
    input = ['-ss', start.toFixed(3), '-i', source];
    graph = `[0:v]setpts=PTS/${speed.toFixed(4)}[slow];${fillFilter(fit, 'slow')};[base]fps=${fps},tpad=stop_mode=clone:stop_duration=${(seconds + 1).toFixed(2)},${TO_RENDER}[v]`;
  }
  run('ffmpeg', ['-y', '-v', 'error', ...input, '-filter_complex', graph, '-map', '[v]', '-frames:v', String(frames), '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-r', String(fps), out], '整理素材');
  return out;
}

/** 一段视频的编码参数（拼接前比对用）：尺寸、帧率、像素格式、色彩范围和标记、编码档次，加上 SPS/PPS（extradata）的指纹。 */
export function streamParams(file) {
  const out = JSON.parse(run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_data', '-show_entries', 'stream=codec_name,profile,level,width,height,r_frame_rate,pix_fmt,color_range,color_space,color_primaries,color_transfer,extradata', '-of', 'json', file], 'ffprobe'));
  const s = out.streams?.[0] || {}, {extradata, ...rest} = s;
  return JSON.stringify({...rest, extradata:crypto.createHash('sha256').update(String(extradata || '')).digest('hex').slice(0, 16)});
}

/** 几段已经整理好的画面首尾接成一段：一镜里换底时用。
 *  normalizeClip 整理的各段编码参数完全一致（有限范围、601、同一套编码设置），直接拼（-c copy）；
 *  万一不一样（比如老运行里留下的片段），就重新编码一次再拼——
 *  直接拼出来的文件中途换编码参数，播放没问题，但 3050 背景检查用 -stream_loop -1 取样时 ffmpeg 8.1 会空转不退（2026-11-26 教育片 1306 的 shot_019 让合成卡了两次）。 */
export function concatClips(files, out) {
  const list = `${out}.txt`;
  fs.writeFileSync(list, files.map(f => `file '${f.replace(/'/gu, "'\\''")}'`).join('\n'));
  const same = new Set(files.map(streamParams)).size <= 1;
  run('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list, ...(same ? ['-c', 'copy'] : ['-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', '30']), out], '接画面');
  fs.rmSync(list, {force:true});
  return out;
}

/** 颤抖检测（tools/lib/jitter.py）：逐帧做差，返回每段 {id, d1, d2, ratio, jitter}。ranges 是帧号区间，不给就整段。 */
export function jitterOf(file, ranges = null) {
  return JSON.parse(run('/usr/bin/python3', [path.join(ROOT, 'tools/lib/jitter.py'), JSON.stringify({file, ...(ranges ? {ranges} : {})})], '颤抖检测'));
}

/** 对照图：images = [{file, label}]，cols 列，每格 width 宽，下面写标签（中文用系统 PingFang）。 */
export function contactSheet(images, out, {cols = 4, width = 480, title = ''} = {}) {
  fs.mkdirSync(path.dirname(out), {recursive:true});
  const spec = path.join(path.dirname(out), `.${path.basename(out)}.json`);
  fs.writeFileSync(spec, JSON.stringify({images, out, cols, width, title}));
  run('python3', [path.join(ROOT, 'tools/lib/contact_sheet.py'), spec], '拼对照图');
  fs.rmSync(spec, {force:true});
  return out;
}
