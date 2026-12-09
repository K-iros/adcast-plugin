// 案例的画面类型（v2.9.43，拆解会话 11/23 定新位置）：说明从 case.json caseCard.visualTypes 取，每类一条
// {name, whatItLooksLike, usedFor, whyItWorks, referenceShots, styleText}；还没有 visualTypes 的旧案例按 composition 的名字、样子、用在哪兜底。
// 数一律代码量：时长占比用参照数（case_facts 全片的画面题材组成）；每类平均每个画面几秒、有大字的镜头占比按 case.json 每镜和代码量的画面切点现算，
// 不读拆解时存下的数（composition 留给 3050）。旧字段读不到不报错。

const r2 = n => Math.round(n * 100) / 100;
const refIds = list => (Array.isArray(list) ? list.map(x => (typeof x === 'string' ? x : x?.id || x?.shotId)).filter(Boolean) : []);

/** 画面类型说明：[{name, whatItLooksLike, usedFor, whyItWorks, referenceShots:[镜头号], styleText}]。 */
export function caseVisualTypes(caseValue) {
  const vt = caseValue?.caseCard?.visualTypes;
  const rows = Array.isArray(vt) && vt.length ? vt : (caseValue?.composition || []);
  return rows.filter(x => x?.name).map(x => ({name:x.name, whatItLooksLike:x.whatItLooksLike || '', usedFor:x.usedFor || '', whyItWorks:x.whyItWorks || '',
    referenceShots:refIds(x.referenceShots), styleText:x.styleText || ''}));
}

/** 每类画面的数（代码现算）：{类型: {平均每画面秒, 有大字的镜头占比}}。cuts：代码量的实际画面切点（秒）；没有就按“和上一镜同画面”算画面起点。 */
export function visualTypeNumbers(caseValue, cuts = null) {
  const shots = caseValue?.shots || [], out = {};
  const typeAt = t => (shots.find(s => s.start <= t && t < s.end) || null)?.visualSystem;
  const starts = Array.isArray(cuts) && cuts.length ? [0, ...cuts.filter(t => t > 0.05)] : shots.filter((s, i) => i === 0 || !s.sameVisualAsPrevious).map(s => s.start);
  for (const s of shots) { if (!s.visualSystem) continue; const r = out[s.visualSystem] ||= {秒:0, 画面:0, 镜头:0, 有字:0};
    r.秒 += Number(s.seconds ?? s.end - s.start) || 0; r.镜头 += 1; if ((s.keyText || []).some(k => String(k?.text || '').trim())) r.有字 += 1; }
  for (const t of starts) { const type = typeAt(t + 0.01); if (type && out[type]) out[type].画面 += 1; }
  return Object.fromEntries(Object.entries(out).map(([k, r]) => [k, {平均每画面秒:r.画面 ? r2(r.秒 / r.画面) : null, 有大字的镜头占比:r.镜头 ? r2(r.有字 / r.镜头) : 0}]));
}
