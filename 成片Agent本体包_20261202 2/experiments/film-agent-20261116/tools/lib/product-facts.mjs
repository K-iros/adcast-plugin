// 产品资料和事实核对（v2.9.33 从 tools/product.mjs 挪出来，存脚本时代码也要直接核对）：读 Brief 里的事实；文案里的数字、人名在不在资料里（数字按读音比，24 = 二十四）。
import {readJson, resolveFromRoot, task, env} from './env.mjs';
import {TITLES, ROLE_WORDS, MEASURE_WORDS, anyOf} from './generic-words.mjs';

// v3.2：称谓、量词换成跨行业的通用表（generic-words.mjs），只做提示
const MEASURE = new RegExp(`(?<![零一二两三四五六七八九十百千万])([一二两三四五六七八九十])(?=${anyOf(MEASURE_WORDS).source})`, 'gu');
const TITLE_AFTER = new RegExp(`([\\p{Script=Han}]{1,3})(?:${anyOf(TITLES).source})`, 'gu'), ROLE = new RegExp(anyOf(ROLE_WORDS).source, 'u');
// 职务、资历、领域说法出现在候选里就不算人名；单字“的、位、名、个”整个就是它、或者候选以“位、名、个”结尾也不算（“有位老师”是量词短语）
const notName = n => ROLE.test(n) || /^[的位名个]$/u.test(n) || /[位名个]$/u.test(n);

export const product = () => {
  const id = task().product || Object.keys(env().products || {})[0];
  const entry = (env().products || {})[id];
  if (!entry) throw new Error(`没有登记产品资料 ${id}`);
  return readJson(resolveFromRoot(entry.file));
};

const DIGITS = '零一二三四五六七八九';
/** 中文数字读法转阿拉伯数字（够用的范围：万以内、带“万”）。 */
function cnToNumber(text) {
  const units = {十:10, 百:100, 千:1000};
  let total = 0, section = 0, digit = 0;
  for (const ch of text) {
    if (DIGITS.includes(ch)) digit = DIGITS.indexOf(ch);
    else if (ch === '两') digit = 2;
    else if (units[ch]) { section += (digit || 1) * units[ch]; digit = 0; }
    else if (ch === '万') { total += (section + digit) * 10000; section = 0; digit = 0; }
  }
  return total + section + digit;
}
const numbersIn = text => {
  const out = new Set();
  for (const m of String(text).matchAll(/\d+(?:\.\d+)?/gu)) out.add(Number(m[0]));
  for (const m of String(text).matchAll(/[零一二两三四五六七八九十百千万]{2,}/gu)) { const n = cnToNumber(m[0]); if (n) out.add(n); }
  for (const m of String(text).matchAll(MEASURE)) out.add(cnToNumber(m[1]));
  return out;
};
/** 资料里出现的人名：“某某某 + 称谓”的某某某（称谓跨行业，见 generic-words.mjs）；职务、资历、领域说法不算人名。 */
const rawNames = text => [...new Set([...String(text).matchAll(TITLE_AFTER)].map(m => m[1]).filter(n => !notName(n)))]; // v3.0：“有位老师”“这么位老师”是量词短语，不是人名
/** “周末王老师”会被认成“周末王”：另一个候选以它的最后一个字开头（王子悦），就丢掉它。 */
const namesIn = text => { const all = rawNames(text); return new Set(all.filter(c => !all.some(d => d !== c && d.length >= 2 && d.startsWith(c.at(-1)) && !c.startsWith(d)))); };
/** 核对时人名对得上：是资料里某个名字的后缀或前缀的字（“王老师”的“王”、“子悦老师”的“子悦”），或资料里名字的姓。 */
const knownName = (name, known) => [...known].some(k => k.endsWith(name) || k.startsWith(name) || name.endsWith(k) || name.at(-1) === k[0]);

export function factIndex(p = product()) {
  const all = p.facts.map(f => f.text).join('；');
  return {numbers:numbersIn(all), names:namesIn(all)};
}

/** 核对一段文案：资料外的数字、人名（只标出来，判断交给写的人）。 */
export function checkText(text, p = product()) {
  const {numbers, names} = factIndex(p);
  return {extraNumbers:[...numbersIn(text)].filter(n => !numbers.has(n)), extraNames:[...namesIn(text)].filter(n => !knownName(n, names))};
}
