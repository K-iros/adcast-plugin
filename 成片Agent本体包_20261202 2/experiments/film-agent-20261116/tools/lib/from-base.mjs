// 叠层来源“本镜底画面”（v3.2，set_layers 的 from_base）：由代码从这一镜的底按框裁出来，不另外生成。
// 什么时候用由导演或画师按用途定：画中画是“放大看底画面里的某个局部”就用它；放的是另一样东西（对比、补充场景、证据截图、产品图）照旧走生成或素材。
// 代码只执行选的来源，不判断该不该裁。照案例把底虚化时，用整幅框加 blur 做一次换底。
// 时间对齐（11/26 审查后改）：裁出的叠层和底一帧一帧对上——
//   先把底按合成时同样的参数整理成这一镜最终显示的画面（起点 start、不够长时放慢、cover/contain、图片缓推，tools/lib/media.mjs normalizeClip），
//   再从叠层出现的那一帧截到它消失的那一帧（和 3050 元素窗口同一个算法），长度正好等于窗口，3050 按 1 倍速从头播。
//   合成时（tools/compose.mjs）再用合成里真正的底（含一镜里换底）重裁一次；画师存叠层时裁的那份只给看图用。
// 框是画面上的 0–1000 坐标（和大字、叠层同一套）；底是 contain（留边）时，框收进底在画面里实际占的那块，不裁到留边。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {RUN_DIR, readState} from './env.mjs';
import {normalizeClip, probe} from './media.mjs';

const W = 1920, H = 1080, FPS = 30;
const sha = text => crypto.createHash('sha256').update(text).digest('hex').slice(0, 12);

/** 这一镜底画面的文件和显示方式：{file, start, fit, zoom}；纯色底、还没有底的返回 {problem}。 */
export function baseOf(shotId) {
  const v = readState(`visuals/${shotId}.json`);
  if (!v) return {problem:'这一镜还没有主画面，先定主画面再从底裁'};
  if (v.kind === 'color') return {problem:'这一镜的底是纯色，没有可以放大的局部'};
  const file = v.file || v.source || null;
  if (!file || !fs.existsSync(file)) return {problem:'找不到这一镜主画面的文件'};
  return {file, start:Number(v.start) || 0, fit:v.fit === 'contain' ? 'contain' : 'cover', zoom:Boolean(v.zoom)};
}

/** 底在 1920×1080 画面里实际占的区域（0–1000）：cover 是整幅；contain 按原素材宽高比居中留边。 */
export function contentRect(fit, size) {
  if (fit !== 'contain' || !size?.width || !size?.height) return {x:0, y:0, w:1000, h:1000};
  const k = Math.min(W / size.width, H / size.height), w = size.width * k / W * 1000, h = size.height * k / H * 1000;
  return {x:(1000 - w) / 2, y:(1000 - h) / 2, w, h};
}
/** 框收进区域里（不裁到留边）；框整个在外面时取区域本身。 */
export function clampBox(box, rect) {
  const b = box || rect, x1 = Math.max(b.x, rect.x), y1 = Math.max(b.y, rect.y), x2 = Math.min(b.x + b.w, rect.x + rect.w), y2 = Math.min(b.y + b.h, rect.y + rect.h);
  return x2 - x1 >= 10 && y2 - y1 >= 10 ? {x:x1, y:y1, w:x2 - x1, h:y2 - y1} : {...rect};
}

/** ffmpeg 滤镜：截第 startFrame 到 endFrame 帧（不含），按框裁（0–1000，按 1920×1080 的显示画面），可选模糊。 */
export function cropFilter({box = null, blur = 0, startFrame = 0, endFrame = null} = {}) {
  const b = box || {x:0, y:0, w:1000, h:1000};
  const px = (v, size) => Math.max(0, Math.round(v / 1000 * size));
  const x = Math.min(px(b.x, W), W - 2), y = Math.min(px(b.y, H), H - 2);
  const w = Math.max(2, Math.min(px(b.w, W), W - x)) & ~1, h = Math.max(2, Math.min(px(b.h, H), H - y)) & ~1;
  const trim = `trim=start_frame=${Math.max(0, startFrame)}${endFrame != null ? `:end_frame=${endFrame}` : ''},setpts=PTS-STARTPTS`;
  const sigma = Number(blur) > 0 ? `,gblur=sigma=${Math.min(80, Number(blur))}` : '';
  return `${trim},crop=${w}:${h}:${x}:${y}${sigma},format=yuv420p`;
}

/** 从本镜底裁出叠层（视频，长度正好是 endFrame − startFrame 帧）。
 *  baseClip：合成里这一镜整理好的底（1920×1080、30fps、恰好整镜帧数）；不给就按合成同样的参数现做一份（存叠层时预览用）。
 *  返回 {file, source, frames} 或 {problem}。 */
export function fromBase({shotId, box = null, blur = 0, startFrame = 0, endFrame, totalFrames, baseClip = null}) {
  const base = baseOf(shotId);
  if (base.problem) return base;
  const total = Math.max(1, Math.round(totalFrames)), s = Math.max(0, Math.min(Math.round(startFrame), total - 1)), e = Math.max(s + 1, Math.min(Math.round(endFrame ?? total), total));
  let clip = baseClip;
  if (!clip) {
    const key = sha(JSON.stringify([base.file, fs.statSync(base.file).mtimeMs, base.start, base.fit, base.zoom, total]));
    clip = path.join(RUN_DIR, 'tmp', 'from-base', `${shotId}-base-${key}.mp4`);
    if (!fs.existsSync(clip)) { try { normalizeClip({source:base.file, out:clip, frames:total, fps:FPS, start:base.start, fit:base.fit, zoom:base.zoom}); } catch (error) { return {problem:`整理底画面失败：${String(error.message).slice(-160)}`}; } }
  }
  let size = null; try { size = probe(base.file); } catch { /* 读不到宽高就按整幅 */ }
  const fitted = clampBox(box, contentRect(base.fit, size));
  const key = sha(JSON.stringify([clip, fs.statSync(clip).mtimeMs, fitted, blur, s, e]));
  const out = path.join(RUN_DIR, 'state', 'media', 'layers', `${shotId}-from-base-${key}.mp4`);
  if (!fs.existsSync(out)) {
    fs.mkdirSync(path.dirname(out), {recursive:true});
    const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-i', clip, '-vf', cropFilter({box:fitted, blur, startFrame:s, endFrame:e}), '-frames:v', String(e - s), '-r', String(FPS), '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', out], {encoding:'utf8'});
    if (r.status !== 0 || !fs.existsSync(out)) return {problem:`从底裁画面失败：${String(r.stderr).slice(-160)}`};
  }
  return {file:out, frames:e - s, source:{kind:'from_base', box:box || null, blur:Number(blur) || 0}};
}

/** 换底时新底最少停几帧：句尾才换、停不到这么久的不换（studio-check.mjs baseSegments，2026-11-26）。 */
export const MIN_SWAP_FRAMES = 15;
/** 一镜里几次换底各从哪一帧起——换底起点只在这里算，合成（studio-check.mjs baseSegments）、叠层窗口（layerWindows）、存叠层时的提示、
 *  合成过程说明、落实统计（assembly.mjs）都调它，规则不会分叉（2026-11-30 复核）。
 *  起点 = 口播念到 at 的第一个字那一帧；at 对不上口播、落在第 0 帧或镜头外的不算换底。按起点先后排。
 *  最后一次换底离镜尾不到 MIN_SWAP_FRAMES 帧的不换，放进 dropped。返回 {kept:[{from, layer, index}], dropped:[同样格式]}（index 是第几层）。 */
export function swapStarts(layers, chars, total, phraseIndex) {
  const all = layers.map((layer, index) => ({layer, index})).filter(({layer}) => layer.fill)
    .map(({layer, index}) => { const k = layer.at && chars.length ? phraseIndex(chars, layer.at).index : -1; return {from:k < 0 ? null : chars[k].startFrame, layer, index}; })
    .filter(x => x.from != null && x.from > 0 && x.from < total).sort((a, b) => a.from - b.from);
  return all.length && total - all.at(-1).from < MIN_SWAP_FRAMES ? {kept:all.slice(0, -1), dropped:[all.at(-1)]} : {kept:all, dropped:[]};
}
/** 第 j 层叠层什么时候消失：被接替的到接替层出现；否则到它出现之后的第一次换底（写了 keepAfterSwap 的不算）；都没有就留到换镜。starts 是每层出现的帧，swaps 是真换的底的起始帧。 */
export function overlayEnd(layers, starts, j, swaps, total) {
  const by = layers.findIndex(x => x.replacesIndex === j), replaced = by >= 0 && starts[by] > starts[j] ? starts[by] : total;
  const swap = layers[j].keepAfterSwap ? total : (swaps.find(f => f > starts[j]) ?? total);
  return Math.min(replaced, swap, total);
}

/** 一镜几层叠层各自出现、消失的帧（和 3050 元素窗口同一个算法，tools/lib/studio-check.mjs layerElements）。 */
export function layerWindows(layers, chars, total, phraseIndex) {
  const starts = layers.map(l => { const k = l.at && chars.length ? phraseIndex(chars, l.at).index : -1; return Math.min(k < 0 ? 0 : chars[k].startFrame, total - 1); });
  // 换底（2026-11-26）：句尾停不到 MIN_SWAP_FRAMES 帧的不换；换底时之前的叠层一起退场（keepAfterSwap 的除外）——起点用 swapStarts，和合成同一份
  const swaps = swapStarts(layers, chars, total, phraseIndex).kept.map(x => x.from);
  return layers.map((l, j) => {
    if (l.fill) { const by = layers.findIndex(x => x.replacesIndex === j); return {startFrame:starts[j], endFrame:by >= 0 && starts[by] > starts[j] ? starts[by] : total}; }
    return {startFrame:starts[j], endFrame:overlayEnd(layers, starts, j, swaps, total)};
  });
}
