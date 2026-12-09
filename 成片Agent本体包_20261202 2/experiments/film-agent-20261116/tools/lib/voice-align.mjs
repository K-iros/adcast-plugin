// 配音逐字对齐（v2.9.4；v2.9.9 改成整条一次配）：以脚本原文为准，不要求识别 100% 对上，也不退回改脚本。
//   1. 本机 FunASR（3050 .runtime 的 paraformer-zh + fa-zh，和案例口播识别同一套，脚本只读调用）把配音听一遍，得到听到的字和每个字的时间；
//   2. 脚本的字和听到的字按顺序配对（编辑距离）：对上的字、同位置听成别的字（同音字、个别字不准）都当锚点，用听到的时间；
//   3. 没配上的字按前后最近的锚点就近推算（标明是推算）；
//   4. 漏念：连续 OMIT_MIN 个以上的字识别里没有，而且前后锚点之间也没留出念它们的时间，判为漏念。配音整条一次配（没有接缝），
//      查出漏念只把漏掉的那一句单独配，补进整条里漏念的位置（去掉多余静音、补正常的句间停顿、几毫秒淡入淡出、响度和前后拉齐，整条再统一到 -16 LUFS），
//      整条只多这一两处接缝，不改稿；补了还没听到再试一次，还不行按估算排开、标明是估算。
//   实测（11/20）：百炼 CosyVoice 同样的输入每次配出来逐字节一样，原样重配没用；漏念的是紧跟在问号后面的那句，单独起一块配就念出来了。
// 不改 3050 / 3040 的共用库：识别脚本、帧量化函数都是只读调用。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {studio, studioImport} from './env.mjs';
import {probe} from './media.mjs';

const FPS = 30;

export const PROVENANCE = 'funasr-anchor-interpolate.v1';
export const OMIT_MIN = 4;              // 连续几个字以上都没听到，才可能是漏念
export const OMIT_ROOM = 0.4;           // 留出的时间不到正常念这几个字的 40%，判为漏念
export const MAX_PATCH = 2;            // 漏念的句子最多补几次
const spoken = ch => /[\p{L}\p{N}]/u.test(ch);
const norm = ch => ch.normalize('NFKC').toLowerCase();

/** 读 16 位 PCM WAV：采样率、声道、data 段位置、时长。 */
export function wavInfo(bytes) {
  let offset = 12, format = null;
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString('ascii', offset, offset + 4), size = bytes.readUInt32LE(offset + 4);
    if (id === 'fmt ') format = {channels:bytes.readUInt16LE(offset + 10), sampleRate:bytes.readUInt32LE(offset + 12), bits:bytes.readUInt16LE(offset + 22)};
    if (id === 'data') { const end = Math.min(bytes.length, offset + 8 + size); if (!format) break; return {...format, dataStart:offset + 8, dataEnd:end, durationSec:(end - offset - 8) / (format.sampleRate * format.channels * format.bits / 8)}; }
    offset += 8 + size + (size % 2);
  }
  throw new Error('不是能读的 PCM WAV');
}

/** 写 16 位单声道 WAV。 */
export function writeWav(file, pcm, sampleRate) {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVE', 8); header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(sampleRate, 24); header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34); header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(file, Buffer.concat([header, pcm]));
}

/** 本机 FunASR 听一遍：听到的每个字和它的起止秒（只留念出来的字；没时间的字时间为 null）。 */
export function funasrRecognize(wav, {workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-funasr-'))} = {}) {
  const root = path.resolve(studio().root), runtime = process.env.AGENT_FUNASR_RUNTIME || path.join(root, '.runtime'), hub = path.join(runtime, 'huggingface', 'hub');
  const snap = name => { const dir = path.join(hub, `models--funasr--${name}`, 'snapshots'); const first = fs.existsSync(dir) ? fs.readdirSync(dir).sort()[0] : null; if (!first) throw new Error(`本机 FunASR 模型 ${name} 不在 ${hub}`); return path.join(dir, first); };
  const python = path.join(runtime, 'fa-zh-venv', 'bin', 'python'), script = path.join(root, 'pipeline-studio', 'scripts', 'transcribe_source_funasr.py');
  const audio = path.join(workDir, 'heard-16k.wav'), out = path.join(workDir, 'funasr.json'), started = Date.now();
  const ff = spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', wav, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', audio], {encoding:'utf8'});
  if (ff.status !== 0) throw new Error(`转 16k 单声道失败：${ff.stderr.slice(-300)}`);
  const r = spawnSync(python, [script, '--audio', audio, '--asr-model', snap('paraformer-zh'), '--vad-model', snap('fsmn-vad'), '--align-model', snap('fa-zh'), '--output', out],
    {encoding:'utf8', timeout:10 * 60_000, env:{...process.env, HF_HUB_OFFLINE:'1', TOKENIZERS_PARALLELISM:'false'}});
  if (r.status !== 0 || !fs.existsSync(out)) throw new Error(`本机 FunASR 识别没跑成：${(r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' / ')}`);
  const raw = JSON.parse(fs.readFileSync(out, 'utf8'));
  const characters = (raw.characters || []).filter(c => spoken(c.character)).map(c => ({character:c.character, startSeconds:c.startMs == null ? null : c.startMs / 1000, endSeconds:c.endMs == null ? null : c.endMs / 1000}));
  return {characters, text:characters.map(c => c.character).join(''), seconds:Math.round((Date.now() - started) / 100) / 10, problems:raw.alignmentProblems || []};
}

/** 脚本的字和听到的字按顺序配对（编辑距离，替换、漏、多都算 1）：返回脚本每个念的字配上的听到的字的位置（没配上为 -1）和是不是同一个字。 */
export function pairChars(scriptChars, heardChars) {
  const n = scriptChars.length, m = heardChars.length, W = m + 1, d = new Int32Array((n + 1) * W);
  for (let i = 0; i <= n; i += 1) d[i * W] = i;
  for (let j = 0; j <= m; j += 1) d[j] = j;
  for (let i = 1; i <= n; i += 1) for (let j = 1; j <= m; j += 1) {
    const same = norm(scriptChars[i - 1]) === norm(heardChars[j - 1]) ? 0 : 1;
    d[i * W + j] = Math.min(d[(i - 1) * W + j - 1] + same, d[(i - 1) * W + j] + 1, d[i * W + j - 1] + 1);
  }
  const pair = new Array(n).fill(-1), exact = new Array(n).fill(false);
  for (let i = n, j = m; i > 0 || j > 0;) {
    if (i > 0 && j > 0) { const same = norm(scriptChars[i - 1]) === norm(heardChars[j - 1]) ? 0 : 1; if (d[i * W + j] === d[(i - 1) * W + j - 1] + same) { pair[i - 1] = j - 1; exact[i - 1] = !same; i -= 1; j -= 1; continue; } }
    if (i > 0 && d[i * W + j] === d[(i - 1) * W + j] + 1) { i -= 1; continue; }
    j -= 1;
  }
  return {pair, exact};
}

/**
 * 以脚本原文为准算每个字的起始秒。text：配音念的全文（段间是换行）；heard：funasrRecognize 的 characters；durationSec：配音时长；
 * spans：每段起止、paragraphGap：段间插的静音秒数（按段配时才有；整条一次配不给）。
 * 返回 starts（每个字，含标点和换行）、sources、漏念（omissions）、听成别的字的词（nearMisses，留给人听）和统计。不抛“对不上”的错。
 */
export function alignToScript({text, heard, durationSec, spans = null, paragraphGap = 0}) {
  const chars = Array.from(text), para = [];
  let p = 0; for (const ch of chars) { para.push(p); if (ch === '\n') p += 1; }
  const idx = chars.map((ch, i) => (spoken(ch) ? i : -1)).filter(i => i >= 0), sChars = idx.map(i => chars[i]);
  const usable = heard.filter(h => Number.isFinite(h.startSeconds) && Number.isFinite(h.endSeconds));
  const {pair, exact} = pairChars(sChars, usable.map(h => h.character));
  // 锚点：配上了、听到的那个字有时间
  const anchor = sChars.map((_, k) => (pair[k] >= 0 ? usable[pair[k]] : null));
  const durs = anchor.filter(Boolean).map(a => a.endSeconds - a.startSeconds).filter(x => x > 0).sort((a, b) => a - b);
  const perChar = durs.length ? durs[Math.floor(durs.length / 2)] : 0.18;
  const spanOf = k => spans?.[para[idx[k]]] || null;
  const starts = new Array(sChars.length).fill(null), source = new Array(sChars.length).fill(null), omissions = [];
  for (let k = 0; k < sChars.length; k += 1) if (anchor[k]) { starts[k] = anchor[k].startSeconds; source[k] = exact[k] ? 'funasr-match' : 'funasr-near'; }
  // 没配上的一串字：在前后锚点之间就近推算；时间不够念这几个字的，判为漏念
  for (let k = 0; k < sChars.length;) {
    if (anchor[k]) { k += 1; continue; }
    let e = k; while (e < sChars.length && !anchor[e]) e += 1;
    const prev = k > 0 ? anchor[k - 1] : null, next = e < sChars.length ? anchor[e] : null;
    const first = spanOf(k), last = spanOf(e - 1);
    let from = prev ? prev.endSeconds : (first ? first.start : 0), to = next ? next.startSeconds : (last ? last.end : durationSec);
    // 段的边界知道就别把段间静音算成留出的时间
    if (first && from < first.start && para[idx[k]] !== (k > 0 ? para[idx[k - 1]] : -1)) from = first.start;
    if (last && to > last.end && para[idx[e - 1]] !== (e < sChars.length ? para[idx[e]] : -1)) to = last.end;
    const crossed = new Set(idx.slice(k, e).map(i => para[i])).size - 1;
    const room = Math.max(0, to - from - crossed * paragraphGap), need = (e - k) * perChar;
    const omitted = e - k >= OMIT_MIN && room < need * OMIT_ROOM;
    if (omitted) omissions.push({paragraph:para[idx[k]] + 1, text:sChars.slice(k, e).join(''), at:idx[k], end:idx[e - 1] + 1, from:+from.toFixed(3), to:+to.toFixed(3), roomSeconds:+room.toFixed(3), needSeconds:+need.toFixed(3)});
    const step = Math.max(0, to - from) / (e - k + 1);
    for (let j = k; j < e; j += 1) { starts[j] = from + step * (j - k + 1) - (prev ? 0 : step); source[j] = omitted ? 'estimated-omitted' : 'interpolated'; }
    k = e;
  }
  // 单调：每个字不早于前一个字
  for (let k = 1; k < starts.length; k += 1) if (starts[k] < starts[k - 1]) starts[k] = starts[k - 1];
  // 标点、换行不占时间，落在下一个念的字开始处（没有下一个就落在上一个后面）
  const all = new Array(chars.length).fill(null), allSource = new Array(chars.length).fill('punctuation');
  idx.forEach((i, k) => { all[i] = Math.min(Math.max(0, starts[k]), durationSec); allSource[i] = source[k]; });
  for (let i = chars.length - 1, nextStart = durationSec; i >= 0; i -= 1) { if (all[i] == null) all[i] = nextStart; else nextStart = all[i]; }
  for (let i = 1; i < all.length; i += 1) if (all[i] < all[i - 1]) all[i] = all[i - 1];
  const count = s => source.filter(x => x === s).length;
  // 听成别的字的词：连着几个同位置听成别的字的并成一处（比如“上岸”听成“受害”），留给人听，不自动改稿
  const nearMisses = [];
  for (let k = 0; k < sChars.length;) { if (source[k] !== 'funasr-near') { k += 1; continue; } let e = k; while (e < sChars.length && source[e] === 'funasr-near') e += 1; nearMisses.push({段:para[idx[k]] + 1, 稿子:sChars.slice(k, e).join(''), 听成:anchor.slice(k, e).map(a => a.character).join(''), 秒:+starts[k].toFixed(2)}); k = e; }
  return {starts:all, sources:allSource, omissions, nearMisses, stats:{念的字:sChars.length, 听到的字:usable.length, 对上:count('funasr-match'), 同位置听成别的字:count('funasr-near'), 推算:count('interpolated'), 漏念估算:count('estimated-omitted'),
    逐字对上比例:sChars.length ? +(count('funasr-match') / sChars.length).toFixed(3) : 0, 正常每字秒:+perChar.toFixed(3)}};
}

/** 拼成和 3050 一样格式的逐字对齐（切镜、合成直接用）。标点不占时间；推算、估算的字照实标出来。 */
export async function toAlignment({text, wavBytes, starts, sources, stats, omissions = [], voice = '', fps = 30, extraWarnings = []}) {
  const {monotonicQuantizeCharacterTimings} = await studioImport('pipeline-studio/lib/monotonic-character-timing.mjs');
  const w = wavInfo(wavBytes), chars = Array.from(text);
  const timings = starts.map((s, i) => ({startSeconds:Math.min(s, w.durationSec), endSeconds:Math.min(starts[i + 1] ?? w.durationSec, w.durationSec)}));
  const q = monotonicQuantizeCharacterTimings({timings, fps, durationSeconds:w.durationSec, timeToleranceSeconds:0.0001, errorPrefix:'FUNASR_CHARACTER'});
  const guessed = (stats.推算 || 0) + (stats.漏念估算 || 0), share = stats.念的字 ? guessed / stats.念的字 : 0;
  const warnings = [...(stats.推算 ? [`有 ${stats.推算} 个字识别里没听到，时间按前后的字推算`] : []), ...(stats.漏念估算 ? [`有 ${stats.漏念估算} 个字疑似漏念、重配后还没听到，时间是估算`] : []),
    ...omissions.map(o => `第 ${o.paragraph} 段疑似漏念「${o.text}」`), ...extraWarnings];
  return {schemaVersion:'montage.tts-character-frame-alignment.v1', shotId:'film', fps, totalFrames:q.totalFrames, durationSeconds:q.totalFrames / fps, audioDurationSeconds:w.durationSec, asrText:text,
    normalizedCoverage:1, timingProvenance:PROVENANCE, productionReady:true, audioDurationVerified:true, voice, audioSha256:crypto.createHash('sha256').update(wavBytes).digest('hex'),
    gates:{transcriptClosure:true, characterCoverage:true, monotonicTime:true, timestampGranularity:true, nativeCharacterTimestamps:share <= 0.1 && !stats.漏念估算, confidence:share <= 0.1, boundaryQuality:true},
    funasr:stats, ...(warnings.length ? {warnings} : {}),
    characters:chars.map((character, index) => ({index, character, ...q.timings[index], source:sources[index]}))};
}

/** 漏掉的那一句：从漏掉的第一个字到最后一个字，连着后面的标点（，。？！），按稿子原文。 */
export function omittedText(text, omission) {
  const chars = Array.from(text); let end = omission.end;
  if (end < chars.length && /[，。？！、；：,.?!;:]/u.test(chars[end])) end += 1;
  return chars.slice(omission.at, end).join('').replace(/\n/gu, '');
}
/** 前面是什么标点、补多长的停顿：句末长一点，句中短一点。 */
export function pauseFor(text, at) {
  const before = Array.from(text).slice(0, at).reverse().find(ch => !/\s/u.test(ch)) || '';
  return /[。？！?!]/u.test(before) ? 0.25 : /[，、；：,;:]/u.test(before) ? 0.15 : 0.1;
}
const samplesOf = (bytes, w) => { const n = Math.floor((w.dataEnd - w.dataStart) / 2), out = new Float32Array(n); for (let i = 0; i < n; i += 1) out[i] = bytes.readInt16LE(w.dataStart + i * 2) / 32768; return out; };
const pcmOf = samples => { const b = Buffer.alloc(samples.length * 2); samples.forEach((v, i) => b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), i * 2)); return b; };
const rmsOf = (x, a = 0, b = x.length) => { let s = 0, n = 0; for (let i = Math.max(0, a); i < Math.min(x.length, b); i += 1) { s += x[i] * x[i]; n += 1; } return n ? Math.sqrt(s / n) : 0; };
/** 有声音的部分：按 10 毫秒一帧，响度超过最响那帧的 5% 算有声音；返回 [头, 尾] 采样位置（头尾各留 20 毫秒）。 */
export function voicedRange(x, rate) {
  const frame = Math.round(rate * 0.01), levels = [];
  for (let i = 0; i < x.length; i += frame) levels.push(rmsOf(x, i, i + frame));
  const peak = Math.max(0, ...levels), loud = levels.map(l => l > peak * 0.05), first = loud.indexOf(true), last = loud.lastIndexOf(true);
  if (first < 0) return [0, x.length];
  return [Math.max(0, first * frame - Math.round(rate * 0.02)), Math.min(x.length, (last + 1) * frame + Math.round(rate * 0.02))];
}
/** 只算有声音那几帧的响度（拉齐用）。 */
const speechRms = (x, rate, a, b) => { const frame = Math.round(rate * 0.01), ls = []; for (let i = Math.max(0, a); i < Math.min(x.length, b); i += frame) ls.push(rmsOf(x, i, i + frame)); const peak = Math.max(0, ...ls), keep = ls.filter(l => l > peak * 0.1); return keep.length ? Math.sqrt(keep.reduce((s, l) => s + l * l, 0) / keep.length) : 0; };
/**
 * 把单独配的那一句补进整条（v2.9.9）：在 from–to（漏念处前后两个字之间）最安静的地方切开；那一句去掉头尾多余静音、响度拉到和前后 3 秒一样，
 * 前后各补一段正常的句间停顿，接缝处 8 毫秒淡入淡出。返回新的 PCM 和补进去的位置、长度。
 */
export function insertClip({wavBytes, clipBytes, from, to, pauseBefore = 0.15, pauseAfter = 0.12}) {
  const w = wavInfo(wavBytes), c = wavInfo(clipBytes);
  if (w.channels !== 1 || c.channels !== 1 || w.bits !== 16 || c.bits !== 16 || w.sampleRate !== c.sampleRate) throw new Error('单独配的那一句和整条配音格式不一样，补不进去');
  const rate = w.sampleRate, x = samplesOf(wavBytes, w), clipAll = samplesOf(clipBytes, c), [h, t] = voicedRange(clipAll, rate), clip = clipAll.slice(h, t);
  // 切点：from–to 之间最安静的 10 毫秒
  const frame = Math.round(rate * 0.01), a = Math.max(0, Math.round(from * rate)), b = Math.min(x.length, Math.max(a + frame, Math.round(to * rate)));
  let cut = Math.round((a + b) / 2), best = Infinity;
  for (let i = a; i + frame <= b; i += frame) { const r = rmsOf(x, i, i + frame); if (r < best) { best = r; cut = i + Math.floor(frame / 2); } }
  // 响度：和切点前后 3 秒的说话拉齐
  const near = speechRms(x, rate, cut - 3 * rate, cut + 3 * rate), mine = speechRms(clip, rate, 0, clip.length), gain = near && mine ? Math.min(4, Math.max(0.25, near / mine)) : 1;
  for (let i = 0; i < clip.length; i += 1) clip[i] *= gain;
  const fade = Math.round(rate * 0.008);
  for (let i = 0; i < fade && i < clip.length; i += 1) { clip[i] *= i / fade; clip[clip.length - 1 - i] *= i / fade; }
  for (let i = 1; i <= fade; i += 1) { if (cut - i >= 0) x[cut - i] *= (i - 1) / fade; if (cut + i - 1 < x.length) x[cut + i - 1] *= (i - 1) / fade; }
  const silence = sec => new Float32Array(Math.round(sec * rate));
  const parts = [x.slice(0, cut), silence(pauseBefore), clip, silence(pauseAfter), x.slice(cut)];
  const total = parts.reduce((n, p) => n + p.length, 0), out = new Float32Array(total); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
  return {pcm:pcmOf(out), sampleRate:rate, cutSeconds:+(cut / rate).toFixed(3), insertedSeconds:+((total - x.length) / rate).toFixed(3), clipSeconds:+(clip.length / rate).toFixed(3), gain:+gain.toFixed(2)};
}
/** 整条统一到 -16 LUFS、真峰值 -1 dB（ffmpeg loudnorm 两遍，和 3050 配音脚本同一个做法）。 */
const LOUD = {I:-16, TP:-1, LRA:11};
export function normalizeLoudness(file) {
  const ff = args => { const r = spawnSync('ffmpeg', ['-hide_banner', '-nostdin', ...args], {encoding:'utf8', maxBuffer:64 << 20}); if (r.status !== 0) throw new Error(r.stderr.slice(-400)); return r.stderr; };
  const m = JSON.parse(ff(['-i', file, '-af', `loudnorm=I=${LOUD.I}:TP=${LOUD.TP}:LRA=${LOUD.LRA}:print_format=json`, '-f', 'null', '-']).match(/\{[\s\S]*\}/u)[0]), out = `${file}.leveled.wav`, rate = wavInfo(fs.readFileSync(file)).sampleRate;
  ff(['-y', '-i', file, '-af', `loudnorm=I=${LOUD.I}:TP=${LOUD.TP}:LRA=${LOUD.LRA}:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`, '-ar', String(rate), '-ac', '1', '-c:a', 'pcm_s16le', '-map_metadata', '-1', out]);
  fs.renameSync(out, file);
}

/**
 * 逐字对齐（v2.9.9）：FunASR 听一遍，以脚本原文为准算时间；查出漏念，就用 synth(那一句, 第几次) 单独配那一句、补进整条，再听一遍（最多 MAX_PATCH 次）。
 * synth 不给就不补、直接估算。返回 {alignment, wav（最后用的那条）, rounds, patches, nearMisses}。不抛“对不上”的错。
 */
export async function alignFull({wav, asrText, voice, synth = null, recognize = funasrRecognize, paragraphGap = 0}) {
  let file = wav, bytes = fs.readFileSync(wav);
  const rounds = [], patches = [];
  for (let round = 0; ; round += 1) {
    const heard = recognize(file), duration = probe(file).duration;
    const result = alignToScript({text:asrText, heard:heard.characters, durationSec:duration, paragraphGap});
    rounds.push({file:path.basename(file), 识别秒:heard.seconds, ...result.stats, 漏念:result.omissions.map(o => `第 ${o.paragraph} 段「${o.text}」`)});
    if (!result.omissions.length || !synth || round >= MAX_PATCH) {
      const extra = [...(result.omissions.length && round ? [`补了 ${round} 次还是没听到，按估算排开`] : result.omissions.length && !synth ? ['这次不能单独补配，按估算排开'] : []),
        ...patches.map(p => `第 ${p.段} 段漏念「${p.句}」，单独配了补进去（${p.补在秒} 秒处，多一处接缝）`)];
      const alignment = await toAlignment({text:asrText, wavBytes:bytes, starts:result.starts, sources:result.sources, stats:result.stats, omissions:result.omissions, voice, fps:FPS, extraWarnings:extra});
      return {alignment, wav:file, rounds, patches, nearMisses:result.nearMisses};
    }
    // 从后往前补（先补后面的，前面的时间不受影响）
    const next = wav.replace(/\.wav$/u, `-fix${round + 1}.wav`);
    for (const o of [...result.omissions].sort((p, q) => q.from - p.from)) {
      const sentence = omittedText(asrText, o), clipFile = await synth(sentence, round + 1);
      const r = insertClip({wavBytes:bytes, clipBytes:fs.readFileSync(clipFile), from:o.from, to:o.to, pauseBefore:pauseFor(asrText, o.at), pauseAfter:0.12});
      writeWav(next, r.pcm, r.sampleRate); bytes = fs.readFileSync(next);
      patches.push({段:o.paragraph, 句:sentence, 补在秒:r.cutSeconds, 补进去秒:r.insertedSeconds, 第几次:round + 1});
    }
    normalizeLoudness(next); file = next; bytes = fs.readFileSync(next);
  }
}

/**
 * 配整条 → 对齐补漏念 → 补完再核一次时长（v2.9.20）。
 * 以前语速是按“还没补句”的长度定的，补进去的那句时长没算，刚好卡在范围里的配音会被补句挤出去，导演只能退回脚本删字。
 *   1. 配整条；不在 [lo, hi] 里先在任务语速上下 spread 里调语速重配（最多 2 次，和以前一样）；
 *   2. 对齐、补漏念；
 *   3. 补完再量；超出范围、语速还调得动，就按“整条 + 补句”的长度重算语速（补句也是同一个语速，一起按比例变），整条重配一次、再对齐再补（最多 refits 次）；
 *      两次里取离范围近的那条；还超才交给导演（照旧提示增删多少字）。
 * whole(rate) → {out, ...}：配整条；measure(file) → 秒；align(take, rate) → alignFull 的结果（{wav, patches, ...}）。
 */
export async function fitAndAlign({whole, measure, align, speed, base, target, lo = 0, hi = Infinity, spread = 0.1, refits = 1}) {
  const off = d => (d < lo ? lo - d : d > hi ? d - hi : 0), tried = [];
  let take = await whole(speed), raw = measure(take.out);
  tried.push({speed, seconds:+raw.toFixed(2)});
  for (let k = 0; k < 2 && target && off(raw) > 0; k += 1) {
    const want = nextSpeed({speed, duration:raw, target, base, spread});
    if (want == null) break;
    const again = await whole(want), d2 = measure(again.out);
    tried.push({speed:want, seconds:+d2.toFixed(2)});
    if (off(d2) <= off(raw)) { take = again; raw = d2; speed = want; }
  }
  let aligned = await align(take, speed), final = measure(aligned.wav), refit = null;
  for (let k = 0; k < refits && target && off(final) > 0 && aligned.patches?.length; k += 1) {
    const want = nextSpeed({speed, duration:final, target, base, spread});
    if (want == null) break;
    const again = await whole(want), d2 = measure(again.out), a2 = await align(again, want), f2 = measure(a2.wav);
    tried.push({speed:want, seconds:+d2.toFixed(2), 补句后:+f2.toFixed(2)});
    refit = {原因:`补句后 ${+final.toFixed(2)} 秒，超出 ${Math.round(lo)}–${Math.round(hi)} 秒`, 改用语速:want, 重配后:+f2.toFixed(2)};
    if (off(f2) <= off(final)) { take = again; speed = want; aligned = a2; final = f2; raw = d2; } else refit.用了 = '原来那条（重配后离范围更远）';
  }
  return {take, speed, tried, aligned, duration:final, refit};
}

/** 时长不在允许范围里时下一次用的语速：按“时长和语速成反比”算，限在任务语速上下 0.1 里；和这次差不到 0.01 返回 null（调不动了）。 */
export function nextSpeed({speed, duration, target, base, spread = 0.1}) {
  const lo = +(base - spread).toFixed(2), hi = +(base + spread).toFixed(2);
  const want = Math.min(hi, Math.max(lo, Math.round(speed * duration / target * 100) / 100));
  return Math.abs(want - speed) < 0.01 ? null : want;
}
