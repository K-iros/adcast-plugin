// 3050 合成前的同一套检查：studio/runtime.js 的 STUDIO_RUNTIME.validate（3050 浏览器编译每镜前调的就是它，3050 服务端存 authoring 时也调它）。
// 只校验，不渲染、不写文件；规则不在这里重写，3050 规则变了这里跟着变。
// 每镜的 authoring 由这里的 shotElements 拼（大字、贴纸来自包装，叠层画面来自 layers/<镜>.json，v2.8），合成（compose.build）和存包装、存画面、存叠层时的检查用同一份。
import fs from 'node:fs';
import {swapStarts, overlayEnd} from './from-base.mjs';
import path from 'node:path';
import vm from 'node:vm';
import {studio, readState} from './env.mjs';
import {sha, isVideo} from './media.mjs';
import {normalize} from './anchor.mjs';
import {spokenForm} from './spoken.mjs';

const FPS = 30;
let runtime = null;

/** 3050 的 STUDIO_RUNTIME（data.js 是元素库，runtime.js 是校验和编译），每个进程载一次。 */
export function studioRuntime() {
  if (runtime) return runtime;
  const dir = path.join(studio().root, 'studio'), sandbox = {window:{}, URL, console};
  vm.runInNewContext(fs.readFileSync(path.join(dir, 'data.js'), 'utf8'), sandbox);
  vm.runInNewContext(fs.readFileSync(path.join(dir, 'runtime.js'), 'utf8'), sandbox);
  runtime = sandbox.window.STUDIO_RUNTIME;
  if (typeof runtime?.validate !== 'function') throw new Error('3050 的 studio/runtime.js 里没有 STUDIO_RUNTIME.validate');
  return runtime;
}

export const overlaysOf = shotId => readState(`overlays/${shotId}.json`)?.layers || []; // v2.6 代码渲染的叠加层，v2.7 起不进合成，只为旧调用方保留
// ---- 叠层画面（v2.8）：按合成方案叠在底上的画面，或在镜头中间换底；内容只来自三种来源（生成视频、生成图片、素材库）。层数不设上限，叠在上面的超过 LAYER_HINT 层只提示 ----
export const LAYER_HINT = 3;
export const layersOf = shotId => readState(`layers/${shotId}.json`)?.layers || [];
export const PLACEMENTS = ['画中画', '左右', '上下', '叠在实物上', '换底'];
/** 每层接替的是第几层（下标）；没写 replaces 的是 null。replaces 写“上一层”（前面最近的一个非换底层）或前面某层的 name。问题写进 problems。 */
export function resolveReplaces(layers, problems) {
  const used = new Set();
  return layers.map((l, i) => {
    const want = String(l.replaces || '').trim();
    if (!want) return null;
    const tag = `第 ${i + 1} 层「${l.name}」`;
    if (l.placement === '换底') { problems.push(`${tag}：换底本身就是按 at 先后接替底，不用写 replaces`); return null; }
    if (!l.at) { problems.push(`${tag}：接替要写 at（念到哪几个字时换上来）`); return null; }
    const before = layers.slice(0, i).map((x, k) => ({x, k})).filter(({x}) => x.placement !== '换底');
    const hit = want === '上一层' ? before.at(-1) : before.filter(({x}) => x.name === want).at(-1);
    if (!hit) { problems.push(`${tag}：replaces「${want}」在它前面找不到（写“上一层”，或前面某层的 name；换底的层不能被接替）`); return null; }
    if (used.has(hit.k)) { problems.push(`${tag}：「${hit.x.name}」已经被别的层接替过了，一层只能被接替一次（要连着换，就接替上一个接替它的层）`); return null; }
    used.add(hit.k);
    return hit.k;
  });
}

/** 口播里一段字从第几个字开始（去掉空白标点后比对，要只出现一次）；找不到或不唯一返回 {index:-1, count}。 */
export function phraseIndex(characters, phrase) {
  const chars = characters.map(c => normalize(c.character).text);
  let want = normalize(phrase).text;
  if (!want) return {index:-1, count:0};
  const joined = chars.join(''), starts = [];
  // v3.0（D10）：照写的找不到，按念法再找一次
  if (!joined.includes(want)) { const q = normalize(spokenForm(phrase)).text; if (q && joined.includes(q)) want = q; }
  for (let i = joined.indexOf(want); i >= 0; i = joined.indexOf(want, i + 1)) starts.push(i);
  if (starts.length !== 1) return {index:-1, count:starts.length};
  let n = 0; for (let k = 0; k < chars.length; k += 1) { if (n >= starts[0]) return {index:k, count:1}; n += chars[k].length; }
  return {index:-1, count:0};
}
// 叠层画面在 3050 里都是 type image（.mp4 由 3050 按视频静音放进框里），z 在大字、贴纸下面；换底的层不是元素，见下面 baseSegments。
/** 换底的两条合成规则（2026-11-26，美妆片 1330 的 shot_029、shot_090）：
 *  - 句尾才换、新底停不到 MIN_SWAP_FRAMES 帧（0.5 秒，和大字最短停留同一个数）的不换：这多半是拿换底提前预告下一镜，只露几帧就切走，看着像闪一下；下一镜自己会切过去。
 *  - 换底那一刻，之前叠上去的画面层一起退场（像镜内切了一刀）；只有写了 keepAfterSwap 的留在新底上。大字、贴纸跟着口播走，不动。
 *  案例拆解里换底时之前的叠层几乎都不留（美妆案例 26 处 1 处留、教育案例 36 处 4 处留），所以默认退场。MIN_SWAP_FRAMES、overlayEnd 在 from-base.mjs（叠层窗口共用）。 */
/** 换底：底从哪几帧起换成哪一层。返回 [{from, layer}]，第一段（from 0）是主画面。句尾停不到 MIN_SWAP_FRAMES 帧的那次不换（不在返回里）。 */
export function baseSegments(layers, alignment) {
  return swapStarts(layers, alignment.characters || [], alignment.totalFrames, phraseIndex).kept.map(({from, layer}) => ({from, layer}));
}
/** 叠层画面变成 3050 元素：从 at 念到时出现；被别的层接替（replacesIndex，v2.9.31）的，接替层出现那一帧结束（3050 编译到结束帧就让它消失）；遇到换底一起退场（keepAfterSwap 的除外）；否则留到换镜。 */
export function layerElements(shotId, layers, alignment) {
  const total = alignment.totalFrames, chars = alignment.characters || [];
  const startOf = layer => { const k = layer.at && chars.length ? phraseIndex(chars, layer.at).index : -1; return Math.min(k < 0 ? 0 : chars[k].startFrame, total - 1); };
  const starts = layers.map(startOf);
  const swaps = baseSegments(layers, alignment).map(x => x.from), endOf = j => overlayEnd(layers, starts, j, swaps, total);
  return layers.map((layer, j) => ({layer, j})).filter(({layer}) => !layer.fill).map(({layer, j}, i) => { // 换底的不是元素：合成时接进底的那段画面（tools/compose.mjs）
    const file = `${shotId}-layer-${sha(layer.file).slice(0, 12)}${path.extname(layer.file).toLowerCase()}`;
    return {name:layer.name, source:layer.file, file, kind:isVideo(layer.file) ? 'video' : 'image', element:{id:`layer_${String(i + 1).padStart(3, '0')}`, type:'image', assetId:`generated:${file}`,
      effectId:layer.effect || 'enter.image.fade-up.v1', fit:layer.fit || 'contain', ...(layer.frame ? {mediaFrameStyleId:layer.frame} : {}),
      startFrame:starts[j], endFrame:endOf(j), box:layer.box, z:2, replacementGroupId:null, allowOverlapWith:[]}};
  });
}

/** 这一镜的包装元素（大字、贴纸），帧数收在镜头长度里。 */
export function packagingElements(packaging, totalFrames) {
  return (packaging?.resolved?.elements || []).map(e => ({...e, startFrame:Math.min(e.startFrame, totalFrames - 1), endFrame:Math.min(e.endFrame, totalFrames)}));
}

/** 叠加层变成 3050 图片元素：每层每一屏一张图；多屏按记下的秒数接力出，最后一屏留到换镜。返回 [{element, source, file, name}]。 */
export function overlayElements(shotId, layers, alignment) {
  const out = [];
  for (const layer of layers) {
    const states = layer.states?.length ? layer.states : [{file:layer.file, seconds:null}];
    const k = layer.at ? alignment.characters.findIndex((c, i) => alignment.characters.slice(i, i + Array.from(String(layer.at)).length).map(x => x.character).join('') === String(layer.at)) : -1;
    let start = k < 0 ? 0 : alignment.characters[k].startFrame;
    states.forEach((st, i) => {
      const end = i < states.length - 1 && st.seconds ? Math.min(alignment.totalFrames, start + Math.max(1, Math.round(st.seconds * FPS))) : alignment.totalFrames;
      if (end <= start) return;
      const file = `${shotId}-overlay-${sha(st.file).slice(0, 12)}${path.extname(st.file).toLowerCase()}`;
      out.push({name:layer.name, source:st.file, file, element:{id:`overlay_${String(out.length + 1).padStart(3, '0')}`, type:'image', assetId:`generated:${file}`, effectId:i === 0 ? 'enter.image.fade-up.v1' : 'enter.image.soft-wipe.v1', fit:'contain',
        startFrame:Math.min(start, alignment.totalFrames - 1), endFrame:end, box:layer.box, z:2, replacementGroupId:null, allowOverlapWith:[]}});
      start = end;
    });
  }
  return out;
}

/** 一镜的元素：包装（大字、贴纸）+ 叠层画面。packaging、layers 不给就读现在存着的（存之前检查时传新的进来）。v2.6 代码渲染的叠加层（overlays/）不再读。 */
export function shotElements(shotId, alignment, {packaging = readState(`packaging/${shotId}.json`), layers = layersOf(shotId)} = {}) {
  const overlays = layerElements(shotId, layers, alignment);
  return {elements:[...packagingElements(packaging, alignment.totalFrames), ...overlays.map(o => o.element)], overlays};
}

/** 错误码翻成人话：哪个元素（大字「…」、贴纸、叠加层「…」）出了什么问题。 */
export function explainErrors(errors, elements, overlays = []) {
  const label = e => (!e ? '某个元素' : e.type === 'text' ? `大字「${e.text}」` : e.type === 'sticker' ? `贴纸（${e.stickerId}）` : e.type === 'image' ? `叠层画面「${overlays.find(o => o.element.id === e.id)?.name || e.id}」` : e.id);
  const byId = id => elements.find(e => e.id === id);
  const words = {OVERLAPS_CAPTION_SAFE_ZONE:'压到底部字幕带（框下沿要在 925 以内）', OUTSIDE_SAFE_CANVAS:'出了安全区（左右上边至少留 25，右边到 975，下边到 1000）', BOX_TOO_SMALL:'框太小（宽高至少 40）',
    BOX_INVALID:'框不对（要整数，在画面里）', TEXT_EXCEEDS_16_CHARS:'超过 16 个字', TEXT_EMPTY:'没有字', END_FRAME_INVALID:'结束帧不对', START_FRAME_INVALID:'开始帧不对',
    SOUND_EFFECT_NOT_REGISTERED:'音效编号元素库里没有', STICKER_NOT_REGISTERED:'贴纸编号元素库里没有', TEXT_STYLE_NOT_REGISTERED:'样式编号元素库里没有', TEXT_EFFECT_NOT_REGISTERED:'入场编号元素库里没有'};
  return errors.map(raw => {
    const overlap = raw.match(/^ACTIVE_LAYOUT_OVERLAP:([^:]+):([^:]+)$/u);
    if (overlap) {
      const [a, b] = [byId(overlap[1]), byId(overlap[2])], bothLayers = a?.type === 'image' && b?.type === 'image';
      return bothLayers
        ? `${label(a)}和${label(b)}同时在画面上、框重叠。如果是要一张接一张轮换，后一层写 replaces 接替前一层（同一位置换上来，前一层同时消失），不要改成并排；真要两张同时在屏上，才挪开框［${raw}］`
        : `${label(a)}和${label(b)}同时在画面上、框重叠：错开两者在屏上的时间，或者挪开其中一个的框，或者去掉重复的那个［${raw}］`;
    }
    const el = raw.match(/^ELEMENT_(\d+)_([A-Z0-9_]+)(?::(.*))?$/u);
    if (el) return `${label(elements[Number(el[1])])}：${words[el[2]] || el[2]}${el[3] ? `（${el[3]}）` : ''}［${raw}］`;
    return raw;
  });
}

/** 用 3050 的 validate 查一镜：返回问题清单（空 = 3050 编译这镜不会拒）。和合成写进 3050 的 authoring 同样拼法，画面用占位编号（3050 对生成素材编号只查格式）。 */
export function validateShot(shotId, overrides = {}) {
  // 逐字时间还没有（还没配音对齐）就按切镜的帧数查：框和重叠照样能查，叠加层从镜头开头算
  const shot = (readState('shots.json')?.shots || []).find(x => x.id === shotId);
  const alignment = readState(`alignment/${shotId}.json`) || (shot ? {totalFrames:Math.max(2, (shot.endFrame ?? 0) - (shot.startFrame ?? 0) || Math.round((shot.seconds || 0) * FPS)), characters:[]} : null);
  if (!alignment?.totalFrames) return [];
  const {elements, overlays} = shotElements(shotId, alignment, overrides);
  const authoring = {schemaVersion:'montage.single-shot.authoring.v4', shotId, timeline:{fps:FPS, totalFrames:alignment.totalFrames},
    background:{elementId:'background', assetId:`generated:${shotId}-check.mp4`, fit:'cover', blurPx:0}, elements};
  return explainErrors(studioRuntime().validate(authoring, []).errors || [], elements, overlays);
}

/** 合成时写进 3050 子镜头的 authoring（带配音）原样查一遍：和 3050 浏览器编译一样先去掉配音再 validate。 */
export function validateAuthoring(authoring, overlays = []) {
  const copy = JSON.parse(JSON.stringify(authoring));
  delete copy.voiceover;
  return explainErrors(studioRuntime().validate(copy, []).errors || [], copy.elements || [], overlays);
}
