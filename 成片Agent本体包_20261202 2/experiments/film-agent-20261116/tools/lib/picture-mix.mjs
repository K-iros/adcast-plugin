// 全片画面占比（v2.9.21）：总纲“画面组合”那行、各段 visualMix、分镜实际做出来的，三处按同一个口径对一次。都只提示，不拦。
// 口径和拆解端 pictureMix 一样：每镜一个主画面类型，按整镜秒数算占比。本片的主画面取这一镜第一个画面底的题材（genreOf，和 compare_storyboard 每段统计同一个认法）。
// 起因（11/20 那条 0–2 真跑）：总纲写梗图 68%，各段 visualMix 按秒数加权回去只有 63%（拆的时候少了 5 个点、没人核）；各段画师只对本段，收齐后全片梗图只剩 54%，没人看全片。
import {genreOf} from './storyboard.mjs';
import {asText} from './outline-blocks.mjs';

export const MIX_NOTE = '每镜一个主画面类型（这一镜第一个画面底的题材），按整镜秒数算占比，和拆解端算案例画面组合的口径一样；还没写分镜的镜头不算';
export const HINT_GAP = 0.05;   // 总纲那行和各段加权差多少提示
export const DRIFT_GAP = 0.1;   // 一段实际和它的 visualMix 差多少算偏得多
const pct = v => Math.round(v * 100);

/** 总纲“画面组合”那行拆成 [{name, share}]：认“类型 68%”“类型68%”，用 / 、，；隔开。 */
export function parseMixLine(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/([^\s/、，,；;：:%]+?)\s*(\d{1,3}(?:\.\d+)?)\s*%/gu)) out.push({name:m[1].trim(), share:Number(m[2]) / 100});
  return out;
}
/** 总纲那行：分镜与画面总纲按项写的取 mix 项；整段文字的从里面找“画面组合：…”那行。 */
export function outlineMixLine(film) {
  const v = film?.pictureAndStoryboard;
  if (v && typeof v === 'object' && !Array.isArray(v)) return asText(v.mix);
  const t = asText(v), line = t.split('\n').find(l => /画面组合/u.test(l));
  return line ? line.replace(/^.*?画面组合[：:]?/u, '') : '';
}
/** 各段 visualMix 按秒数加权成全片：weightOf(段) → 秒数。 */
export function weightedMix(paragraphs, weightOf) {
  const acc = {}; let total = 0;
  for (const p of paragraphs || []) {
    const w = Number(weightOf(p)) || 0; if (!w) continue; total += w;
    for (const m of p.visualMix || []) if (m?.genre) acc[m.genre] = (acc[m.genre] || 0) + w * (Number(m.share) || 0);
  }
  return total ? Object.fromEntries(Object.entries(acc).map(([k, v]) => [k, v / total])) : {};
}
/** 存总纲时：总纲那行和各段 visualMix 加权比，某类差 HINT_GAP 以上就提示；叫法对不上的也提示（叫法要一样才能比）。 */
export function outlineMixHints(film, paragraphs, weightOf) {
  const line = parseMixLine(outlineMixLine(film)), mix = weightedMix(paragraphs, weightOf);
  if (!line.length || !Object.keys(mix).length) return [];
  const out = [], names = new Set(line.map(x => x.name));
  for (const {name, share} of line) {
    const got = mix[name] || 0;
    if (!(name in mix)) out.push(`画面组合那行的「${name}」${pct(share)}%，各段 visualMix 里没有这个叫法（两处叫法要一样才能对）`);
    else if (Math.abs(got - share) >= HINT_GAP) out.push(`「${name}」画面组合写 ${pct(share)}%，各段 visualMix 按秒数加权是 ${pct(got)}%，差 ${Math.abs(pct(got) - pct(share))} 个点`);
  }
  for (const [k, v] of Object.entries(mix)) if (!names.has(k) && v >= HINT_GAP) out.push(`各段 visualMix 里有「${k}」（加权 ${pct(v)}%），画面组合那行没写`);
  return out.length ? [`画面组合那行和各段 visualMix 对不上（各段按目标秒数加权）：${out.join('；')}。调各段 visualMix 或画面组合那行，让两边对上；只提示，不拦`] : [];
}
/** 分镜实际的占比：全片和每段，每镜一个主画面、按整镜秒数。shots：[{id, paragraph, seconds}]；rowOf(id) → 分镜那一镜。 */
export function actualMix(shots, rowOf) {
  const film = {}, by = {}, sec = {}, missing = [];
  let total = 0;
  for (const s of shots) {
    const g = genreOf(rowOf(s.id)); if (!g) { missing.push(s.id); continue; }
    const p = Number(s.paragraph), t = Number(s.seconds) || 0;
    total += t; film[g] = (film[g] || 0) + t; (by[p] = by[p] || {})[g] = (by[p][g] || 0) + t; sec[p] = (sec[p] || 0) + t;
  }
  const norm = (o, t) => Object.fromEntries(Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, t ? v / t : 0]));
  return {全片:norm(film, total), 每段:Object.fromEntries(Object.entries(by).map(([p, o]) => [p, norm(o, sec[p])])), 每段秒数:sec, missing};
}
const show = o => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${pct(v)}%`).join(' / ') || '—';
const drift = (got, want) => { const keys = new Set([...Object.keys(got), ...Object.keys(want)]); let best = null;
  for (const k of keys) { const d = (got[k] || 0) - (want[k] || 0); if (!best || Math.abs(d) > Math.abs(best.d)) best = {k, d}; } return best; };

/** 全片画面占比表（compare_storyboard 不给 paragraph 时）：全片和每段的实际占比，列在总纲那行和各段 visualMix 旁边，标出偏得最多的段。 */
export function filmMixTable({film, paragraphs, shots, rowOf}) {
  const a = actualMix(shots, rowOf), planLine = Object.fromEntries(parseMixLine(outlineMixLine(film)).map(x => [x.name, x.share]));
  const planWeighted = weightedMix(paragraphs, p => a.每段秒数[Number(p.no)] || 0);
  const rows = (paragraphs || []).map(p => {
    const got = a.每段[Number(p.no)] || {}, want = Object.fromEntries((p.visualMix || []).map(m => [m.genre, Number(m.share) || 0])), d = drift(got, want);
    return {段:Number(p.no), 秒:+(a.每段秒数[Number(p.no)] || 0).toFixed(1), 总纲这段:show(want), 实际:show(got), 偏得最多:d ? `「${d.k}」${d.d > 0 ? '多' : '少'} ${Math.abs(pct(d.d))} 个点` : '—', _d:d ? Math.abs(d.d) : 0};
  });
  const worst = rows.filter(r => r._d >= DRIFT_GAP).sort((x, y) => y._d - x._d);
  const whole = drift(a.全片, Object.keys(planLine).length ? planLine : planWeighted);
  return {全片画面占比:{实际:show(a.全片), 总纲画面组合那行:show(planLine), 各段visualMix按实际秒数加权:show(planWeighted), 和总纲差得最多:whole ? `「${whole.k}」${whole.d > 0 ? '多' : '少'} ${Math.abs(pct(whole.d))} 个点` : '—'},
    每段:rows.map(({_d, ...r}) => r),
    ...(worst.length ? {偏得多的段:worst.map(r => `第 ${r.段} 段：${r.偏得最多}`)} : {}),
    ...(a.missing.length ? {没算的镜头:`${a.missing.join('、')}（还没写分镜或认不出主画面）`} : {}),
    口径:MIX_NOTE,
    怎么用:'收齐分镜后看一次：偏得多的段，在不违反真实来源要求的前提下改几镜的主画面调回来；调不回来，在这一步自评的 outline_check 写原因'};
}
