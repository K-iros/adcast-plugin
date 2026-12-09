// 包装密度和一镜多处大字的提示（v2.9.3）：只算、只提示，不拦，删哪几处由 Agent 自己定。
// - 有音效的镜头、有贴纸的镜头各占全片几镜：审美建议各自不超过全片镜头数的 1/3（按全片镜头数现算）；贴纸自带的入场音效也算音效。
//   这里按包装里定的算（sound:true 的大字和贴纸），合并时同一个音效超过两次的会再静音几处，以成片为准。
// - 连着 STICKER_RUN 镜以上都有贴纸的段落标出来（贴纸别扎堆）。
// - 同一镜两处大字字面重合（有连续两个以上的字相同）：标“可能意思重复，确认一下”。
export const DENSITY_SHARE = 1 / 3, STICKER_RUN = 3;

/** 音效默认不出声：大字和贴纸都要明确给 sound:true 才响。 */
export const wantsSound = flag => flag === true;

const elementsOf = p => p?.resolved?.elements || [];
/** 这一镜有没有音效：有带音效的大字，或者贴纸要了入场音效。 */
export function shotHasSound(p) {
  const els = elementsOf(p), sticker = new Set(p?.resolved?.stickerSound || []);
  return els.some(e => (e.type === 'text' && e.soundEffectId) || (e.type === 'sticker' && sticker.has(e.id)));
}
export const shotHasSticker = p => elementsOf(p).some(e => e.type === 'sticker');

/** 连着 min 镜以上都满足 has 的段落：[[shot_a, shot_b, ...], ...]，按镜头顺序。 */
export function runsOf(ids, has, min = STICKER_RUN) {
  const out = []; let cur = [];
  for (const id of ids) { if (has(id)) cur.push(id); else { if (cur.length >= min) out.push(cur); cur = []; } }
  if (cur.length >= min) out.push(cur);
  return out;
}

/** 全片密度：shotIds 是全片镜头（按顺序），packagingOf(id) 取这一镜的包装。 */
export function filmDensity(shotIds, packagingOf) {
  const n = shotIds.length, cap = Math.floor(n * DENSITY_SHARE);
  const sound = shotIds.filter(id => shotHasSound(packagingOf(id))), sticker = shotIds.filter(id => shotHasSticker(packagingOf(id)));
  const runs = runsOf(shotIds, id => shotHasSticker(packagingOf(id)));
  const over = [...(sound.length > cap ? [`有音效的镜头 ${sound.length} 镜，超过建议的 ${cap} 镜`] : []), ...(sticker.length > cap ? [`有贴纸的镜头 ${sticker.length} 镜，超过建议的 ${cap} 镜`] : [])];
  return {
    有音效的镜头:`${sound.length}/${n}（建议不超过 ${cap}）`, 有贴纸的镜头:`${sticker.length}/${n}（建议不超过 ${cap}）`,
    连着有贴纸:runs.map(r => `${r[0]}–${r.at(-1)}（连着 ${r.length} 镜）`),
    ...(over.length || runs.length ? {提示:[...over, ...(runs.length ? [`贴纸扎堆：${runs.length} 处连着 ${STICKER_RUN} 镜以上都有贴纸`] : [])]} : {}),
    说明:'审美建议，不是硬上限：有音效的镜头、有贴纸的镜头各自最好不超过全片镜头数的 1/3，留给最该响、情绪最强的拍点（转折、反转、笑点、重击结论）；贴纸别扎堆；贴纸自带的入场音效也算音效。删哪几处你定，删了在 skipped 写“控制全片音效/贴纸密度”。这里按包装里定的算，合并时同一个音效超过两次会再静音几处，以成片为准。',
    counts:{sound:sound.length, sticker:sticker.length, shots:n, cap},
  };
}

const chars = text => Array.from(String(text || '').normalize('NFKC').replace(/[\p{P}\p{S}\s]/gu, ''));
/** 两处大字字面重合的那一段（连续两个以上的字相同），没有返回 null。 */
export function sharedRun(a, b) {
  const x = chars(a), y = chars(b).join('');
  let best = '';
  for (let i = 0; i < x.length; i += 1) for (let j = i + 2; j <= x.length; j += 1) { const s = x.slice(i, j).join(''); if (s.length > best.length && y.includes(s)) best = s; }
  return best.length >= 2 ? best : null;
}
/** 同一镜几处大字两两比：字面重合的标出来（只提示）。 */
export function duplicateHints(texts) {
  const out = [];
  for (let i = 0; i < texts.length; i += 1) for (let j = i + 1; j < texts.length; j += 1) {
    const s = sharedRun(texts[i], texts[j]);
    if (s) out.push(`「${texts[i]}」和「${texts[j]}」有相同的字「${s}」，可能意思重复，确认一下：每处讲不同的信息；重复就合成一处，另一处不放、在 skipped 写“和某处意思重复”`);
  }
  return out;
}

// —— 和案例的频率对照（v2.9.3 补）：全片每分钟贴纸、每分钟音效、有贴纸 / 有音效的镜头占比；按总纲段落对应关系，每段每 10 秒贴纸、每 10 秒音效。
// 案例的数按这次用的案例现算（case-facts）。本片明显比案例密的标出来，只并排、只标，不拦。音效排在前面。
const r2 = n => Math.round(n * 100) / 100;
/** 本片一组镜头的贴纸和音效：音效 = 带音效的大字 + 要了入场音效的贴纸。 */
export function ourCounts(shots, packagingOf) {
  let seconds = 0, sounds = 0, stickers = 0, soundShots = 0, stickerShots = 0;
  for (const s of shots) {
    const p = packagingOf(s.id), els = p?.resolved?.elements || [], st = new Set(p?.resolved?.stickerSound || []);
    seconds += Number(s.seconds) || 0;
    sounds += els.filter(e => (e.type === 'text' && e.soundEffectId) || (e.type === 'sticker' && st.has(e.id))).length;
    stickers += els.filter(e => e.type === 'sticker').length;
    soundShots += shotHasSound(p) ? 1 : 0; stickerShots += shotHasSticker(p) ? 1 : 0;
  }
  return {shots:shots.length, seconds, sounds, stickers, soundShots, stickerShots};
}
/** 比案例明显密：多出一半以上、且每 10 秒多 0.5 处以上；案例这段没有而本片有 2 处以上也算。 */
export function denser(ours, theirs) {
  if (ours == null || theirs == null) return false;
  return theirs === 0 ? ours > 0 : ours >= theirs * 1.5 && ours - theirs >= 0.5;
}
/**
 * shots：全片镜头 [{id, paragraph, seconds}]；paragraphs：总纲段落 [{no, caseParagraphs}]；facts：案例原子数据（case-facts）；combine：几段案例合并的函数（combineFacts）。
 * only：只看本片哪一段（compare_packaging 用），不给就是每段都列。
 */
export function frequencyVsCase({shots, packagingOf, paragraphs, facts, combine, only = null}) {
  const film = ourCounts(shots, packagingOf), cf = facts?.全片 || {}, perMin = (n, sec) => (sec ? r2(n / sec * 60) : 0), per10 = (n, sec) => (sec ? r2(n / sec * 10) : 0);
  const caseSound = cf.音效?.处数 != null;
  const 全片 = {
    音效:{本片每分钟:perMin(film.sounds, film.seconds), 案例每分钟:caseSound ? cf.每分钟音效 ?? perMin(cf.音效.处数, cf.秒) : null, 本片有音效的镜头占比:film.shots ? r2(film.soundShots / film.shots) : 0, 案例有音效的镜头占比:caseSound ? cf.音效.有音效的镜头占比 ?? null : null},
    贴纸:{本片每分钟:perMin(film.stickers, film.seconds), 案例每分钟:cf.每分钟贴纸 ?? null, 本片有贴纸的镜头占比:film.shots ? r2(film.stickerShots / film.shots) : 0, 案例有贴纸的镜头占比:cf.有贴纸的镜头占比 ?? null},
  };
  const flags = [];
  if (denser(全片.音效.本片每分钟 / 6, (全片.音效.案例每分钟 ?? NaN) / 6)) flags.push(`全片音效：本片每分钟 ${全片.音效.本片每分钟} 处，案例 ${全片.音效.案例每分钟} 处`);
  if (denser(全片.贴纸.本片每分钟 / 6, (全片.贴纸.案例每分钟 ?? NaN) / 6)) flags.push(`全片贴纸：本片每分钟 ${全片.贴纸.本片每分钟} 张，案例 ${全片.贴纸.案例每分钟} 张`);
  const 每段 = [];
  for (const p of paragraphs.filter(x => only == null || Number(x.no) === Number(only))) {
    const mine = ourCounts(shots.filter(s => Number(s.paragraph) === Number(p.no)), packagingOf), theirs = combine(facts, p.caseParagraphs || []) || {};
    const row = {段:p.no, 对应案例段:(p.caseParagraphs || []).join('+'),
      每10秒音效:{本片:per10(mine.sounds, mine.seconds), 案例:theirs.音效?.每10秒 ?? null}, 每10秒贴纸:{本片:per10(mine.stickers, mine.seconds), 案例:theirs.每10秒贴纸 ?? null},
      本片:`${mine.shots} 镜 ${r2(mine.seconds)} 秒，音效 ${mine.sounds} 处、贴纸 ${mine.stickers} 张`, 案例:theirs.秒 != null ? `${theirs.镜头数} 镜 ${theirs.秒} 秒，音效 ${theirs.音效?.处数 ?? '没标注'} 处、贴纸 ${theirs.贴纸数 ?? 0} 张` : '没有对应案例段'};
    const soundDense = denser(row.每10秒音效.本片, row.每10秒音效.案例) && !(row.每10秒音效.案例 === 0 && mine.sounds < 2);
    const stickerDense = denser(row.每10秒贴纸.本片, row.每10秒贴纸.案例) && !(row.每10秒贴纸.案例 === 0 && mine.stickers < 2);
    if (soundDense) flags.push(`第 ${p.no} 段音效比案例密：每 10 秒 ${row.每10秒音效.本片} 处，案例 ${row.每10秒音效.案例} 处`);
    if (stickerDense) flags.push(`第 ${p.no} 段贴纸比案例密：每 10 秒 ${row.每10秒贴纸.本片} 张，案例 ${row.每10秒贴纸.案例} 张`);
    每段.push(row);
  }
  const cap = Math.floor(film.shots * DENSITY_SHARE);
  return {全片, 每段, ...(flags.length ? {明显比案例密:flags} : {}),
    整体建议:`有音效的镜头 ${film.soundShots}/${film.shots}、有贴纸的镜头 ${film.stickerShots}/${film.shots}（整体建议各不超过 1/3，即 ${cap} 镜）`,
    说明:'先按案例全片和对应段的频率学：案例这段密，本片对应段可以密；案例这段没有，本片也少放。再整体过一遍 1/3 建议。两层都是参考，不是硬规定；音效宁少勿多，只给最关键的拍点。本片按包装里定的算（大字和贴纸自带的音效都算），合并时同一个音效超过两次会再静音几处。'};
}

// —— 每段额度（包装按段并行用）：代码先按案例对应段的频率给每段分好大字几处、有贴纸和有音效的镜头大概几镜（每段不超过这段镜头数）；贴纸、音效全片加起来不超过 1/3 镜头；只是参考，不拦。
/** 按比例分整数：总数 total 按 weights 分，最大余数法，每份不超过 caps[i]。 */
function apportion(total, weights, caps) {
  const sum = weights.reduce((a, b) => a + b, 0); if (!sum || total <= 0) return weights.map(() => 0);
  const raw = weights.map(w => total * w / sum), out = raw.map((x, i) => Math.min(caps[i], Math.floor(x)));
  let left = total - out.reduce((a, b) => a + b, 0);
  for (const i of raw.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0]).map(([, i]) => i)) { if (left <= 0) break; if (out[i] < caps[i]) { out[i] += 1; left -= 1; } }
  return out;
}
/**
 * 每段额度：大字按案例对应段每 10 秒几处折算；音效、贴纸先按案例对应段每 10 秒的数算本片这段大概几处（四舍五入，不超过这段镜头数，所以也就是有它的镜头数），
 * 全片合起来超过 1/3 镜头就按比例压到 1/3（宁少勿多）。返回 [{段, 镜头数, 秒, 音效额度, 贴纸额度, 案例每10秒音效, 案例每10秒贴纸}]。
 * 11/26：v3.2 一度改成“案例有贴纸的镜头占比 × 镜头数”，教育质量基准 1354 的贴纸额度从 5 降到 3、音效从 3 降到 1，比认可过的成片实际用量（4、2）还少，按成片效果恢复成这个算法（和 v3.1.3.1 一样）。 */
export function paragraphQuota({shots, paragraphs, facts, combine}) {
  const rows = paragraphs.map(p => {
    const own = shots.filter(s => Number(s.paragraph) === Number(p.no)), sec = own.reduce((a, s) => a + (Number(s.seconds) || 0), 0), c = combine(facts, p.caseParagraphs || []) || {};
    const s10 = c.音效?.每10秒 ?? null, k10 = c.每10秒贴纸 ?? null, t10 = c.每10秒几处大字 ?? null;
    return {段:p.no, 镜头数:own.length, 秒:r2(sec), 案例每10秒大字:t10, 案例每10秒音效:s10, 案例每10秒贴纸:k10, 大字额度:t10 == null ? null : Math.round(t10 * sec / 10), want:{s:s10 == null ? 0 : s10 * sec / 10, k:k10 == null ? 0 : k10 * sec / 10}};
  });
  const cap = Math.floor(shots.length * DENSITY_SHARE), caps = rows.map(r => r.镜头数);
  const pick = key => { const want = rows.map(r => Math.min(r.镜头数, Math.round(r.want[key]))), total = want.reduce((a, b) => a + b, 0); return total <= cap ? want : apportion(cap, rows.map(r => r.want[key]), caps); };
  const sound = pick('s'), sticker = pick('k');
  return rows.map(({want, ...r}, i) => ({...r, 音效额度:sound[i], 贴纸额度:sticker[i]}));
}
