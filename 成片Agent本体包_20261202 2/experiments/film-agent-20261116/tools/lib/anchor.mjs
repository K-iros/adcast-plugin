// 大字出现时间的锚点（和 3040 第四层 enterTrigger 的 asrAnchor 同一个意思）：Agent 给 asrPhrase（这一镜口播里能唯一定位的一段原文）
// 和 syncChar（大字从这段里的哪个字开始出现），代码只检查、换算成第几个字，不替 Agent 挑位置。
// 检查：段落在口播里存在且只出现一次；syncChar 是这段里的一个字（出现几次取第一次）；大字是口播原文的，syncChar 必须是大字第一个字、而且就在大字原文开头；
// 大字不是原文的（改写、数字读法、符号念法），syncChar 要和大字或它的读法有字对得上（数字按读音比，32 = 三十二）。
const SKIP = /[\s\p{P}\p{S}]/u;
const DIGIT = '零一二三四五六七八九';
const UNITS = ['', '十', '百', '千'];

/** 去掉空白和标点，记下每个字在原口播里是第几个字。 */
export function normalize(text) {
  const chars = [], index = [];
  Array.from(String(text || '')).forEach((ch, i) => { if (!SKIP.test(ch)) { chars.push(ch); index.push(i); } });
  return {text:chars.join(''), index};
}

/** 整数的中文读法（到亿以下）：32 → 三十二，14000 → 一万四千，108 → 一百零八。 */
export function cardinal(n) {
  if (!Number.isFinite(n) || n < 0 || n >= 1e8) return '';
  if (n === 0) return '零';
  const four = x => { let out = '', zero = false; const ds = String(x).padStart(4, '0').split('').map(Number);
    ds.forEach((d, i) => { const u = UNITS[3 - i]; if (d === 0) { zero = out !== ''; return; } if (zero) { out += '零'; zero = false; } out += DIGIT[d] + u; });
    return out; };
  const hi = Math.floor(n / 1e4), lo = n % 1e4;
  let out = hi ? `${four(hi)}万` : '';
  if (lo) out += (hi && lo < 1000 ? '零' : '') + four(lo);
  return out.replace(/^一十/u, '十');
}

/** 大字里数字和百分号的几种读法（整数读法、逐位读法、两），合成一个字集。 */
export function readingChars(text) {
  const out = new Set();
  for (const m of String(text).matchAll(/\d+(?:\.\d+)?%?/gu)) {
    const raw = m[0], pct = raw.endsWith('%'), num = raw.replace('%', ''), [int, dec] = num.split('.');
    const forms = [cardinal(Number(int)), Array.from(int).map(d => DIGIT[Number(d)]).join(''), Array.from(int).map(d => (d === '0' ? '〇' : DIGIT[Number(d)])).join('')];
    if (dec) forms.push(`点${Array.from(dec).map(d => DIGIT[Number(d)]).join('')}`);
    if (pct) forms.push('百分之');
    for (const f of forms) for (const ch of f) out.add(ch);
    if (/二/u.test(forms[0])) out.add('两');
  }
  return out;
}

/**
 * 把锚点换算成口播里第几个字。spoken：这一镜配音念的原文（逐字对齐用的那串字）；display：上屏的大字；
 * pairs：配音时的显示 / 念法对照（[{spoken, display}]，显示和念法不一样的句子），用来认符号、字母的念法。
 * 不过就抛错，错误文字直接给 Agent 看。
 */
export function resolveAnchor({spoken, display, phrase, syncChar, pairs = []}) {
  const S = normalize(spoken), D = normalize(display).text;
  let P = normalize(phrase), sync = String(syncChar || '').trim();
  // v3.0（D10）：asr_phrase 照写的在口播里找不到，按念法再找一次（写“2024年”、口播是“二零二四年”都认）；sync_char 是数字或字母的跟着换成念法的第一个字
  if (P.text && !S.text.includes(P.text) && spokenFormOf) { const Q = normalize(spokenFormOf(phrase)); if (Q.text && S.text.includes(Q.text)) { P = Q; if (sync && !Q.text.includes(sync)) sync = Array.from(normalize(spokenFormOf(sync)).text)[0] || sync; } }
  if (!P.text) throw new Error(`「${display}」没给 asr_phrase：写这一镜口播里能唯一定位的一段原文`);
  if (Array.from(sync).length !== 1 || SKIP.test(sync)) throw new Error(`「${display}」的 sync_char 要是一个字（不是标点）`);
  const hits = []; for (let i = S.text.indexOf(P.text); i >= 0; i = S.text.indexOf(P.text, i + 1)) hits.push(i);
  if (!hits.length) throw new Error(`「${display}」的 asr_phrase「${phrase}」不在这一镜口播里（口播：${spoken.trim()}）`);
  if (hits.length > 1) throw new Error(`「${display}」的 asr_phrase「${phrase}」在这一镜口播里出现了 ${hits.length} 次，写长一点，能唯一定位`);
  const inPhrase = Array.from(P.text).flatMap((ch, i) => (ch === sync ? [i] : []));
  if (!inPhrase.length) throw new Error(`「${display}」的 sync_char「${sync}」不在 asr_phrase「${phrase}」里`);
  const at = hits[0] + inPhrase[0];
  const original = D && S.text.includes(D);
  if (original) {
    if (sync !== Array.from(D)[0]) throw new Error(`「${display}」是口播原文，要从大字的第一个字「${Array.from(D)[0]}」出现，sync_char 写成了「${sync}」`);
    if (!S.text.startsWith(D, at)) throw new Error(`「${display}」是口播原文，sync_char 要落在口播里念到「${display}」的那一处，现在落在「${S.text.slice(at, at + Array.from(D).length)}」`);
  } else {
    const allowed = new Set([...Array.from(D), ...readingChars(display)]);
    for (const p of pairs) { const d = normalize(p.display).text; if (d && (D.includes(d) || d.includes(D))) for (const ch of normalize(p.spoken).text) allowed.add(ch); }
    if (!allowed.has(sync)) throw new Error(`「${display}」不是口播原文，sync_char 要和大字或它的读法对得上（数字按中文读音比），「${sync}」对不上，说明锚错了地方：从开始念这件事的那个字出现，不提前到句首、前导词或引导词`);
  }
  return {index:S.index[at], original};
}
// v3.0（D10）：念法换算由调用方注入（anchor.mjs 不直接依赖 env），packaging 和 storyboard 开工时设好
let spokenFormOf = null;
export const setSpokenForm = fn => { spokenFormOf = fn; };
