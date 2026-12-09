// 本片一镜的画面和包装近似预览（看画面工具、对照工具共用）：画面按合成时的取法取帧，叠层画面（v2.8）和包装只画这一刻在屏的（不含入场动画）。
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {readState, studio, readJson, ROOT, RUN_DIR} from './env.mjs';
import {frameAt, probe, isImage, isVideo} from './media.mjs';
import {layersOf, layerElements, baseSegments} from './studio-check.mjs';

const catalog = () => readJson(path.join(studio().root, 'atom-library/compiled-catalog.v1.json'));
const atomFile = uri => path.resolve(studio().root, 'atom-library', uri);

/** 这一镜在成片里某个比例（0–1）时，画面素材的那一帧（视频从 start 起，不够长会放慢）。没有画面返回 null。 */
export function visualFrame(shot, fraction, width, dir) {
  const v = readState(`visuals/${shot.id}.json`);
  let src = v?.file || v?.source;
  if (!src || !fs.existsSync(src)) return null;
  // 一镜里换底：这一刻已经换成哪一层，就取那一层的画面
  const frame = Math.round(fraction * shot.frames), segs = baseSegments(layersOf(shot.id), readState(`alignment/${shot.id}.json`) || {totalFrames:shot.frames, characters:[]});
  const seg = segs.filter(x => x.from <= frame).at(-1);
  if (seg && fs.existsSync(seg.layer.file)) { src = seg.layer.file; return isImage(src) ? frameAt(src, 0, path.join(dir, `${shot.id}-base-${width}-${Date.now() % 100000}.jpg`), width) : frameAt(src, (frame - seg.from) / 30, path.join(dir, `${shot.id}-base-${Math.round(fraction * 100)}-${width}-${Date.now() % 100000}.jpg`), width); }
  if (isImage(src)) return frameAt(src, 0, path.join(dir, `${shot.id}-img-${width}.jpg`), width);
  const {duration} = probe(src), start = v.start || 0, left = Math.max(0.05, duration - start);
  const speed = left >= shot.seconds ? 1 : Math.max(0.5, left / shot.seconds);
  const t = Math.min(duration - 0.05, start + fraction * shot.seconds * speed);
  return frameAt(src, t, path.join(dir, `${shot.id}-${Math.round(fraction * 100)}-${width}-${Date.now() % 100000}.jpg`), width);
}

/** 这一帧在屏的叠层画面，画成贴图（视频取这一刻的那一帧）。 */
function layerItems(shot, frame) {
  const layers = layersOf(shot.id);
  if (!layers.length) return [];
  const alignment = readState(`alignment/${shot.id}.json`) || {totalFrames:shot.frames, characters:[]};
  const dir = path.join(RUN_DIR, 'tmp', 'preview');
  return layerElements(shot.id, layers, {...alignment, totalFrames:shot.frames}).filter(o => o.element.startFrame <= frame && frame < o.element.endFrame && fs.existsSync(o.source)).map((o, i) => ({type:'sticker', box:o.element.box,
    sticker:isVideo(o.source) ? frameAt(o.source, frame / 30, path.join(dir, `${shot.id}-layer${i}-${frame}.jpg`), 960) : o.source}));
}
function draw(base, width, elements, tag) {
  if (!elements.length) return base;
  const out = base.replace(/\.jpg$/u, `-${tag}.jpg`), spec = `${out}.json`;
  fs.writeFileSync(spec, JSON.stringify({base, out, width, elements}));
  const r = spawnSync('python3', [path.join(ROOT, 'tools/lib/overlay.py'), spec], {encoding:'utf8'});
  fs.rmSync(spec, {force:true});
  if (r.status !== 0) throw new Error(`叠预览失败：${r.stderr.slice(-300)}`);
  return out;
}
/** 只叠叠层画面（只看画面时用：叠层是画面的一部分，大字不算）。 */
export function withLayers(shot, base, fraction, width) { return draw(base, width, layerItems(shot, Math.round(fraction * shot.frames)), 'ly'); }
/** 叠层画面 + 包装（近似预览）：只画这一帧在屏的元素。都没有就原样返回。 */
export function withPackaging(shot, base, fraction, width) {
  const p = readState(`packaging/${shot.id}.json`), frame = Math.round(fraction * shot.frames), layers = layerItems(shot, frame);
  if (!p) return draw(base, width, layers, 'ly');
  const cat = catalog();
  const styleOf = id => cat.textStyles.find(s => s.id === id) || {}, fontOf = style => { const pack = cat.fontPacks.find(f => f.id === style.fontPackId); return pack ? atomFile(pack.fontUri) : null; };
  const elements = [...layers, ...p.resolved.elements.filter(e => e.startFrame <= frame && frame < e.endFrame).map(e => e.type === 'sticker'
    ? {type:'sticker', box:e.box, sticker:atomFile(cat.stickers.find(s => s.id === e.stickerId)?.uri || '')}
    : {type:'text', text:e.text, box:e.box, glyph:p.glyphs?.[e.id], color:styleOf(e.styleId).color, stroke:styleOf(e.styleId).stroke, font:fontOf(styleOf(e.styleId))})];
  return draw(base, width, elements, 'pk');
}

/** 一镜某个比例时的近似预览（画面 + 叠层 + 包装）；没有画面返回 null。 */
export function previewFrame(shot, fraction, width) {
  const base = visualFrame(shot, fraction, width, path.join(RUN_DIR, 'tmp', 'preview'));
  return base ? withPackaging(shot, base, fraction, width) : null;
}

/** 这一镜字落定时在镜头里的比例：最后一处字出来后 0.4 秒，不晚于镜尾前 0.2 秒；没字取中间。 */
export function settledFraction(shot) {
  const p = readState(`packaging/${shot.id}.json`), starts = (p?.resolved?.elements || []).map(e => e.startFrame);
  const local = starts.length ? Math.max(...starts) + 12 : shot.frames / 2;
  return Math.min(local, shot.frames - 6) / shot.frames;
}
