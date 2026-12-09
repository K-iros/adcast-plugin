// 一镜实际搭了什么（v2.8）：底（主画面，加上一镜里换底的那几层）、叠在上面的画面、包装元素（大字、表情包），各自的来源；
// 和分镜的合成方案并排，按元素逐类数一数，没落实的列出来。只查有没有、有几个，不判搭得好不好。
// assembly_of（看画面工具）、check_ready（合成前）、set_packaging 的返回、第 4 步交付关口都用这一份。
import {readState, readJson, stateFile} from './env.mjs';
import {isVideo} from './media.mjs';
import {STORYBOARD_FILE, planOf} from './storyboard.mjs';
import {PICTURE_KINDS} from './composition.mjs';
import {layersOf, phraseIndex} from './studio-check.mjs';
import {swapStarts, MIN_SWAP_FRAMES} from './from-base.mjs';

/** 主画面是哪种原子、从哪来。 */
export function baseOf(v) {
  if (!v) return null;
  const file = v.file || v.source || '';
  if (v.kind === 'color') return {kind:'纯色底', 来源:`纯色 ${v.color}`};
  if (v.kind === 'generated') return {kind:'视频', 来源:'生成视频（Seedance）'};
  if (v.kind === 'image') return {kind:'图片', 来源:`生成图片 ${v.imageId || ''}`.trim()};
  if (v.kind === 'footage') return {kind:isVideo(file) ? '视频' : '图片', 来源:`素材 ${v.name || ''}`.trim()};
  if (v.kind === 'card') return {kind:'图片', 来源:'代码渲染（旧运行）'};
  return {kind:isVideo(file) ? '视频' : '图片', 来源:v.kind || '未知'};
}
const layerSource = l => (l.source?.kind === 'from_base' ? '本镜底画面裁出' : l.source?.kind === 'image_gen' ? `生成图片 ${l.source.imageId}` : l.source?.kind === 'video_gen' ? `生成视频 ${l.source.videoId}` : `素材 ${l.source?.name || ''}`);
const layerKind = l => (isVideo(l.file) ? '视频' : '图片');

/** 一镜实际搭了什么。 */
export function actualAssembly(shotId) {
  const v = readState(`visuals/${shotId}.json`), base = baseOf(v), layers = layersOf(shotId), p = readState(`packaging/${shotId}.json`);
  // 句尾太短、合成时不换的换底不算底（和合成同一份 swapStarts）；还没对齐配音时算不了，照写的算
  const al = readState(`alignment/${shotId}.json`), dropped = al ? swapStarts(layers, al.characters || [], al.totalFrames, phraseIndex).dropped : [];
  const skip = new Set(dropped.map(d => d.index));
  const bases = [...(base ? [{...base, at:null}] : []), ...layers.map((l, i) => ({l, i})).filter(({l, i}) => l.fill && !skip.has(i)).map(({l}) => ({kind:layerKind(l), 来源:layerSource(l), at:l.at, 元素:l.element}))];
  const overlays = layers.filter(l => !l.fill).map(l => ({kind:layerKind(l), 来源:layerSource(l), 摆法:l.placement, 框:l.box, at:l.at, 元素:l.element, ...(l.replaces ? {接替:l.replaces} : {})}));
  const els = p?.resolved?.elements || [];
  const packaging = els.map(e => (e.type === 'text' ? {kind:'大字', 内容:e.text, 音效:Boolean(e.soundEffectId)} : {kind:'表情包', 内容:p.resolved.emotions?.[e.id]?.emotion ? `${e.stickerId}（${p.resolved.emotions[e.id].emotion}）` : e.stickerId, 音效:Boolean(e.soundEffectId)}));
  return {底:bases, 叠层:overlays, 包装:packaging, 包装没放的说明:p?.input?.skipped || [],
    ...(dropped.length ? {没换的换底:dropped.map(d => ({元素:d.layer.element || d.layer.name, at:d.layer.at, 原因:`离镜尾 ${al.totalFrames - d.from} 帧，不到 ${MIN_SWAP_FRAMES} 帧，合成时不换`}))} : {})};
}

/** 实际搭出来的，转成和合成方案同一套元素格式（统计用：本片按实际搭出来的数）。weight 取分镜的合成方案；旧运行没有合成方案，取包装映射里的表意权重。 */
export function actualComp(shotId, plan = null) {
  const a = actualAssembly(shotId);
  if (!a.底.length) return null;
  return {weight:plan?.weight || readState(`packaging/${shotId}.json`)?.input?.mapping?.visual_role || null, elements:[...a.底.map(b => ({kind:b.kind, layer:'底'})), ...a.叠层.map(o => ({kind:o.kind, layer:'叠层'})), ...a.包装.map(p => ({kind:p.kind, layer:'叠层'}))]};
}

/** 合成方案和实际并排：按种类数，实际比方案少的列成没落实（包装那一类，set_packaging 的 skipped 写了原因的不算）。 */
export function fulfillment(shotId, {storyboard = readJson(stateFile(STORYBOARD_FILE)), actual = actualAssembly(shotId)} = {}) {
  const plan = planOf(storyboard?.shots?.[shotId]);
  if (!plan) return {有合成方案:false, 没落实:[], 提示:[]};
  const els = plan.elements || [];
  const want = {底:els.filter(e => e.layer === '底' && PICTURE_KINDS.includes(e.kind)), 叠层:els.filter(e => e.layer === '叠层' && PICTURE_KINDS.includes(e.kind)), 大字:els.filter(e => e.kind === '大字'), 表情包:els.filter(e => e.kind === '表情包')};
  const have = {底:actual.底.length, 叠层:actual.叠层.length, 大字:actual.包装.filter(x => x.kind === '大字').length, 表情包:actual.包装.filter(x => x.kind === '表情包').length};
  const skipped = actual.包装没放的说明 || [], skippedOf = kind => skipped.filter(x => String(x.element || x.元素 || '').includes(kind) || String(x.kind || '') === kind).length;
  const missing = [], hints = [];
  for (const k of ['底', '叠层']) if (have[k] < want[k].length) missing.push({类:k === '底' ? '画面·底' : '画面·叠层', 方案:want[k].length, 实际:have[k], 缺的:want[k].slice(have[k]).map(e => `${e.kind}：${e.content}`)});
  for (const k of ['大字', '表情包']) {
    const short = want[k].length - have[k];
    if (short > 0 && short > skippedOf(k)) missing.push({类:`包装·${k}`, 方案:want[k].length, 实际:have[k], 写了原因的:skippedOf(k), 缺的:want[k].slice(have[k]).map(e => `${e.content}（作用：${e.role}）`)});
  }
  if (want.底[0] && actual.底[0] && want.底[0].kind !== actual.底[0].kind) hints.push(`方案的底是${want.底[0].kind}，实际是${actual.底[0].kind}（${actual.底[0].来源}）`);
  return {有合成方案:true, 方案:Object.fromEntries(Object.entries(want).map(([k, v]) => [k, v.length])), 实际:have, 没落实:missing, 提示:hints};
}
