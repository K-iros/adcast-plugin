// 剪掉生成视频开头的参考图帧（v3.2，纯代码，generate.mjs 一下载完就调）：带参考图交的视频，开头常有几帧就是参考图本身
// （20261125-1706：22 条主画面里 11 条第 0 帧和参考图相关 1.0，持续 1–20 帧）。
// 做法：带参考图交的（画风参考、人物参考、外观素材哪种都算），固定跳过前 fixedFrames 帧；从这一帧往后逐帧和交出去的画风参考图比
// （都缩成 32×18 灰度图算相关系数），还像（≥ similar）就接着往后跳，最多跳到 maxSeconds；剪完剩下的长度不能比镜头短（不够就少跳）。
// 只拿画风参考图（案例截图）往后比：人物参考、外观素材本来就要在画面里出现，拿它们比会把正常内容当残留剪掉（1706 带人物参考的几条就是）。
// 不带参考图交的：按 noRefFixedFrames 跳（开关，默认 0 = 不剪，依据见 NO_REF_NOTE）。
// 剪了的：原片改名留成同名 .orig.mp4，剪好的写回原来的文件名，之后看图、对照、合成拿到的都是剪过的。只比像素，不判断画面内容。
// .orig.mp4 只为出问题时对照，片子交付以后可以清（见交接）。
// 哪些模型剪由 generate.mjs 定（默认只剪万相：1706 万相 44 条里 23 条第 0 帧就是参考图；1354 Seedance 带参考图的 6 条开头都没有）。
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';

export const TRIM = Object.freeze({fixedFrames:10, similar:0.9, maxSeconds:1, width:32, height:18, noRefFixedFrames:0,
  startLike:0.6, cut:0.6, drop:0.015, shortFade:4, blend:0.25, fadeMax:15, fadeMaxSeconds:1.3});
// 剪到“离开参考图的过渡结束”为止（2026-11-26，用户：要看的是有没有大幅度、突然像切镜头的变化）。阈值用 131 条万相原片定的
// （1706、1306、1330 三次运行 + wan-ref-test-20261125 第四轮 24 条），逐条看过剪完的第一帧：
//   - 开头像不像参考图，同时看“和参考图”“和第 0 帧”两个相关：万相会改动参考图帧（把打码的脸补清楚、冒出乱码字），和参考图只有 0.6–0.9，
//     但和第 0 帧一直很像（1330 shot_043 第 11 帧、1306 shot_029 叠层 0–12 帧就是这样漏剪的）。第 0 帧和参考图都不到 startLike 的，开头不是参考图，只固定跳。
//   - 硬切（相邻两帧相关 < cut）：剪到切点。
//   - 叠化（相邻帧变化小、和第 0 帧的相关一帧帧往下掉 ≥ drop）：剪到稳住为止，最多 fadeMax 帧；中途遇到硬切就剪到切点。
//     叠化 ≤ shortFade 帧的直接剪；更长的要真是“两张图按比例混合”（混合残差 < blend）才剪——推镜、粒子越积越多这类正常开场动作不是混合，不剪。
//   - 一直像参考图（参考图做成的动画）：剪满 maxSeconds。要和参考图本身到 1 秒处也还像（≥ similar）才算；只和第 0 帧一直像、和参考图不像的，
//     多半是构图接近参考图的正常慢推镜头，不剪满，交给下面的老办法。
//   - 老办法当下限（2026-11-30 复核）：固定跳 fixedFrames 帧后，和参考图还像就接着跳（v3.2 以前一直这么剪）。新规则在“先从黑淡入、第几帧起才是参考图”
//     或“中间闪了一帧不像”时会提前停，剪得反而比老办法少；所以最后取固定帧、新规则、老办法三者里最多的。
//   - 确认是叠化（混合残差判断过）的，剪到叠化结束可以超过 maxSeconds，最多 fadeMaxSeconds（1.3 秒；wan-ref-test 的 043-A 参考图停约 18 帧、叠化到第 36 帧，
//     剪满 1 秒还留约 0.2 秒重影）。其余情况仍最多 maxSeconds；都要满足剩下的不比镜头短，不为多剪多申请秒数。
// 不带参考图的默认不剪：1706 的 44 条都带参考图交，没有不带的；其中开头没被参考图占住的 15 条，前 14 帧相邻帧相关都在 0.95 以上、和后面一样连贯，
// 开头的跳变全都是参考图（或它的重画版）留下的。没有参考图就没有可残留的东西，所以不剪（数据见 v3.2 交接）。
export const NO_REF_NOTE = '不带参考图交的视频开头没有参考图残留，默认不剪';

const run = (args, what) => {
  const r = spawnSync('ffmpeg', args, {maxBuffer:256 * 1024 * 1024});
  if (r.status !== 0) throw new Error(`${what} 失败：${String(r.stderr || '').trim().split('\n').slice(-2).join(' / ')}`);
  return r.stdout;
};
const probeVideo = file => {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=r_frame_rate,nb_read_packets:format=duration', '-of', 'json', file], {encoding:'utf8'});
  if (r.status !== 0) throw new Error(`ffprobe 失败：${String(r.stderr).slice(-200)}`);
  const out = JSON.parse(r.stdout), s = out.streams?.[0] || {}, [n, d] = String(s.r_frame_rate || '30/1').split('/').map(Number);
  const fps = d ? n / d : 30, frames = Number(s.nb_read_packets) || Math.round(Number(out.format?.duration || 0) * fps);
  const audio = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', file], {encoding:'utf8'}).stdout.trim();
  return {fps, frames, hasAudio:Boolean(audio)};
};

/** 前 count 帧缩成 w×h 灰度，返回每帧一个数组（0–255）。 */
export function grayFrames(file, count, {width = TRIM.width, height = TRIM.height} = {}) {
  const buf = run(['-v', 'error', '-i', file, '-frames:v', String(count), '-vf', `scale=${width}:${height}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'], '取灰度帧');
  const size = width * height, out = [];
  for (let i = 0; i + size <= buf.length; i += size) out.push(buf.subarray(i, i + size));
  return out;
}
/** 一张图缩成 w×h 灰度。 */
export const grayImage = (file, opts = {}) => grayFrames(file, 1, opts)[0] || null;

/** 相关系数（-1–1）。两张里有一张整张一个颜色（没有起伏）时返回 null（比不出像不像）。 */
export function correlation(a, b) {
  if (!a || !b || a.length !== b.length || !a.length) return null;
  let ma = 0, mb = 0;
  for (let i = 0; i < a.length; i += 1) { ma += a[i]; mb += b[i]; }
  ma /= a.length; mb /= b.length;
  let ab = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i += 1) { const x = a[i] - ma, y = b[i] - mb; ab += x * y; aa += x * x; bb += y * y; }
  return aa > 1e-6 && bb > 1e-6 ? ab / Math.sqrt(aa * bb) : null;
}

/** 开头的参考图残留到第几帧结束（纯函数）：返回 {end, why}，end = 剪完后第一帧的帧号（还没算固定帧和上限）。
 *  similarity[k] 第 k 帧和参考图的相关；firstLike[k] 和第 0 帧的相关；adjacent[k] 和第 k-1 帧的相关；grays 前几十帧的灰度图（算叠化是不是两张图混合）。
 *  firstLike 不给时（老调用）只按和参考图的相关算。 */
export function leadingResidue({similarity = [], firstLike = [], adjacent = [], grays = null, limit, fadeLimit = limit, o = TRIM}) {
  const sr = similarity, s0 = firstLike.length ? firstLike : similarity, cut = k => adjacent[k] != null && adjacent[k] < o.cut;
  const like = k => Math.max(sr[k] ?? -1, s0[k] ?? -1) >= o.similar;
  if (!firstLike.length) { const old = legacyEnd(sr, limit, o); return {end:old.end, why:'', stuck:old.stuck}; }
  if (sr[0] == null || sr[0] < o.startLike) return {end:0, why:'第 0 帧不像参考图'};
  // “像参考图”那段最多数到 fadeLimit（2026-11-30 复核）：参考图停了 1 秒以上才开始叠化的，以前数到 1 秒就判成“一直像”，只剪 30 帧，叠化尾巴还留着。
  // 停过了 1 秒（late）：后面确认是叠化的才剪到叠化结束（仍不超过 fadeMaxSeconds）；硬切、短叠化、正常动作都和以前一样按“一直像”处理。
  const stuck = () => ((sr[limit - 1] ?? -1) >= o.similar ? {end:limit, why:'一直像参考图', stuck:true} : {end:0, why:'只和第 0 帧一直像、和参考图不像，按老办法'});
  let h = 1;
  while (h < fadeLimit && like(h)) h += 1;
  if (h >= fadeLimit) return stuck();
  const late = h >= limit;
  if (cut(h)) return late ? stuck() : {end:h, why:`第 ${h} 帧硬切`};
  let e = h;
  const dropping = k => (s0[k - 1] != null && s0[k] != null && s0[k - 1] - s0[k] >= o.drop) || (s0[k + 1] != null && s0[k] != null && s0[k] - s0[k + 1] >= o.drop);
  while (e < fadeLimit && e - h < o.fadeMax && s0[e + 1] != null && !cut(e + 1) && dropping(e)) e += 1;
  const within = end => Math.min(end, limit);  // 没经混合确认的，最多到 maxSeconds
  if (e - h < o.fadeMax && cut(e + 1)) return late ? stuck() : {end:within(e + 1), why:`叠化后第 ${e + 1} 帧硬切`};
  if (e === h) return late ? stuck() : {end:h, why:`第 ${h} 帧离开参考图`};
  const r = e - h > o.shortFade && grays ? blendResidual(grays, h - 1, e) : null;
  if (r != null && r < o.blend) return {end:e, why:`叠化到第 ${e} 帧`, confirmedFade:true, ...(e >= fadeLimit && dropping(e) ? {stuck:true} : {})};  // 到 1.3 秒还在叠化：记成卡在上限
  if (late) return stuck();
  if (e - h <= o.shortFade) return {end:within(e), why:`叠化到第 ${e} 帧`};
  return {end:h, why:`第 ${h} 帧离开参考图，后面是正常动作`};
}

/** 老办法：固定跳 fixedFrames 帧后，和参考图还像（≥ similar）就接着跳，最多到 limit。返回 {end, stuck}（stuck：到上限还像）。 */
export function legacyEnd(similarity, limit, o = TRIM) {
  let k = o.fixedFrames;
  while (k < limit && similarity[k] != null && similarity[k] >= o.similar) k += 1;
  return {end:k, stuck:k >= limit && similarity[k] != null && similarity[k] >= o.similar};
}

/** a、e 两帧之间的每帧，能不能写成 a 帧和 e 帧按比例混合：返回平均残差（相对 a→e 的差别）。小 = 叠化；大 = 正常动作（推镜、东西在动）。 */
export function blendResidual(grays, a, e) {
  const A = grays[a], E = grays[e];
  if (!A || !E || e - a < 2) return 0;
  let dd = 0; for (let i = 0; i < A.length; i += 1) dd += (E[i] - A[i]) ** 2;
  if (dd < 1e-6) return 0;
  let sum = 0, n = 0;
  for (let k = a + 1; k < e && grays[k]; k += 1) {
    const F = grays[k]; let dot = 0;
    for (let i = 0; i < A.length; i += 1) dot += (F[i] - A[i]) * (E[i] - A[i]);
    const t = Math.min(1, Math.max(0, dot / dd));
    let rr = 0; for (let i = 0; i < A.length; i += 1) rr += (F[i] - (A[i] + t * (E[i] - A[i]))) ** 2;
    sum += Math.sqrt(rr / dd); n += 1;
  }
  return n ? sum / n : 0;
}

/** 定跳几帧（纯函数）。similarity[k] = 第 k 帧和画风参考图的相关系数（null = 比不出）；firstLike、adjacent、grays 见 leadingResidue；
 *  frames 视频总帧数；shotFrames 镜头要用的帧数（按视频帧率）。withRef=false 时只按 noRefFixedFrames 固定跳。
 *  返回 {skip, fixed, extra, limitedBy, why}（limitedBy：想跳的比实际跳的多时，卡在哪）。 */
export function planSkip({similarity = [], firstLike = [], adjacent = [], grays = null, fps, frames, shotFrames, withRef, fixedFrames = TRIM.fixedFrames, similar = TRIM.similar,
  maxSeconds = TRIM.maxSeconds, noRefFixedFrames = TRIM.noRefFixedFrames, ...rest}) {
  const o = {...TRIM, ...rest, fixedFrames, similar, maxSeconds, noRefFixedFrames};
  const room = Math.max(0, frames - shotFrames), maxSkip = Math.floor(maxSeconds * fps), cap = Math.min(room, maxSkip);
  const fadeLimit = Math.max(maxSkip, Math.floor((o.fadeMaxSeconds ?? maxSeconds) * fps));
  const residue = withRef ? leadingResidue({similarity, firstLike, adjacent, grays, limit:maxSkip, fadeLimit, o}) : {end:0, why:''};
  const legacy = withRef ? legacyEnd(similarity, maxSkip, o) : {end:0, stuck:false}, byLegacy = legacy.end > residue.end;  // 老办法当下限
  const want = withRef ? Math.max(fixedFrames, residue.end, legacy.end) : noRefFixedFrames;
  const fade = residue.confirmedFade && !byLegacy, top = fade ? Math.min(room, fadeLimit) : cap;  // 确认是叠化的可以剪到 fadeMaxSeconds，仍不比镜头短
  const skip = Math.min(want, top), fixed = Math.min(withRef ? fixedFrames : noRefFixedFrames, cap), stuck = byLegacy ? legacy.stuck : residue.stuck;
  const limitedBy = want > skip && skip === room ? '剩下的不能比镜头短' : want > skip || stuck ? `最多跳 ${fade ? o.fadeMaxSeconds : maxSeconds} 秒` : null;
  const why = byLegacy && legacy.end > fixedFrames ? `和参考图还像，按老办法剪到第 ${legacy.end} 帧${residue.why ? `（新规则：${residue.why}）` : ''}` : residue.why;
  return {skip, fixed, extra:skip - fixed, limitedBy, ...(why ? {why} : {})};
}

/** 剪一条刚下载的视频。withRef：交的时候带没带参考图；compareRefs：拿来往后比的画风参考图（本机文件）；shotSeconds：镜头秒数。
 *  返回记录（写进视频记录的 leadTrim）：frames 跳了几帧、seconds、fixed 固定跳的、similarExtra 因为还像多跳的、original 原片（没剪是 null）。 */
export function trimLeadingRef({file, withRef, compareRefs = [], shotSeconds, options = {}}) {
  const o = {...TRIM, ...options}, refs = compareRefs.filter(f => f && fs.existsSync(f));
  const {fps, frames, hasAudio} = probeVideo(file), shotFrames = Math.ceil(shotSeconds * fps - 1e-6);
  let similarity = [], firstLike = [], adjacent = [], grays = null;
  // 参考图或视频帧读不出来（11/26 审查后改）：固定的 10 帧照剪，只是不再往后比（不因为比不了就整条不剪）
  let compareNote = null;
  if (withRef && refs.length) {
    try {
      const imgs = refs.map(f => { try { return grayImage(f, o); } catch { return null; } }).filter(Boolean);
      if (!imgs.length) compareNote = '参考图读不出来，只固定跳';
      else {
        grays = grayFrames(file, Math.min(frames, Math.floor(Math.max(o.maxSeconds, o.fadeMaxSeconds ?? 0) * fps) + o.fadeMax + 2), o);
        similarity = grays.map(g => { const v = imgs.map(img => correlation(g, img)).filter(x => x != null); return v.length ? +Math.max(...v).toFixed(3) : null; });
        firstLike = grays.map(g => { const v = correlation(g, grays[0]); return v == null ? null : +v.toFixed(3); });
        adjacent = grays.map((g, i) => { const v = i ? correlation(g, grays[i - 1]) : null; return v == null ? null : +v.toFixed(3); });
      }
    } catch (error) { similarity = []; compareNote = `开头的帧读不出来（${String(error.message).slice(0, 80)}），只固定跳`; }
  } else if (withRef && compareRefs.length) compareNote = '参考图文件不在了，只固定跳';
  const plan = planSkip({similarity, firstLike, adjacent, grays, fps, frames, shotFrames, withRef, ...o});
  const record = {frames:plan.skip, seconds:+(plan.skip / fps).toFixed(3), fixed:plan.fixed, similarExtra:plan.extra, withRef:Boolean(withRef), fps, totalFrames:frames,
    ...(plan.limitedBy ? {limitedBy:plan.limitedBy} : {}), ...(plan.why ? {why:plan.why} : {}), ...(compareNote ? {compareNote} : {}), original:null};
  if (!plan.skip) return record;
  const orig = file.replace(/\.mp4$/iu, '') + '.orig.mp4', tmp = `${file}.trim-${process.pid}.mp4`;
  if (!fs.existsSync(orig)) fs.renameSync(file, orig);
  const start = (plan.skip / fps).toFixed(6);
  try {
    run(['-y', '-v', 'error', '-i', orig, '-vf', `trim=start_frame=${plan.skip},setpts=PTS-STARTPTS`, ...(hasAudio ? ['-af', `atrim=start=${start},asetpts=PTS-STARTPTS`, '-c:a', 'aac'] : ['-an']),
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-pix_fmt', 'yuv420p', '-r', String(fps), tmp], '剪开头');
    fs.renameSync(tmp, file);
  } catch (error) { fs.rmSync(tmp, {force:true}); if (!fs.existsSync(file)) fs.copyFileSync(orig, file); throw error; }
  record.original = orig;
  return record;
}
/** 申请生成秒数时要多留的帧（带参考图才留）。 */
export const padFrames = (withRef, o = TRIM) => (withRef ? o.fixedFrames : o.noRefFixedFrames);
