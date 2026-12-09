// 配音念法（v2.9；v2.9.4 加数字；v3.2 通用单位和量词、写手给的念法）：脚本里单独出现的英文字母（算式里的 x、k 这类）按读音转成汉字，配音念汉字，字幕照原样显示（成对的 display）。
// 连在一起的字母（缩写、单词）不转，交给配音自己念。脚本由写手写、导演只审不改时，配音前统一用这里转，不靠改稿。
import fs from 'node:fs';
import {env, task, stateFile, readState} from './env.mjs';
import {subagentsForTask} from '../../runtime/assemble.mjs';
import {product} from './product-facts.mjs';

const LETTERS = {a:'诶', b:'比', c:'西', d:'迪', e:'伊', f:'艾弗', g:'吉', h:'艾尺', i:'艾', j:'杰', k:'开', l:'艾勒', m:'艾姆', n:'恩', o:'欧', p:'批', q:'丘', r:'阿尔', s:'艾斯', t:'提', u:'优', v:'维', w:'达布溜', x:'艾克斯', y:'歪', z:'贼德'};

// 数字念法（v2.9.4）：配音前由代码把阿拉伯数字转成念法，字幕照原样显示（成对的 display）。
//   年份（19xx、20xx 后面跟“年 / 届 / 级”，或者后面是标点、句尾）逐位念：2024 → 二零二四；后面跟别的字（2000元、2000名）按整数念；
//   其余整数按万、千、百念：14000 → 一万四千，702 → 七百零二，10 → 十，12 → 十二；
//   小数：3.5 → 三点五；百分数：20% → 百分之二十；千、万、亿前的 2 念“两”：20000 → 两万；数字后面的 + 念“多”：130+ → 一百三十多；
//   数字之间的 - 、~ 念“到”：120-140 → 一百二十到一百四十；5 位以上以 0 开头的（编号）逐位念。
// v3.2 通用单位和符号（不分行业，规则只认单位、量词和符号）：
//   紧跟在数字后面的单位换成中文：g 克、kg 公斤、mg 毫克、ml / mL 毫升、L 升、cm 厘米、mm 毫米、km 公里、m 米、m² / ㎡ 平方米、h 小时、min 分钟、mAh 毫安时、Hz 赫兹、°C / ℃ 摄氏度、°F 华氏度、° 度，
//     km/h、m/s 这类念“每”；100m-200m 两头同单位念“一百到二百米”；数字前面连着字母的（型号、pH5.5、B5、v3.2）不换单位；
//     单个字母的 g、L、l、m、h 紧挨着运算符时（2m+1、2m-1）当算式里的字母不换；零下温度 -5℃ → 零下五摄氏度；‰ → 千分之。
//   加号：连在字母后面的 + 念“加”（SPF50+ → SPF五十加，PA+++ → PA加加加），两个数之间的 + 念“加”（1+1），只跟在数字后面的照旧念“多”。
//   时间：8:30 → 八点三十，9:00 → 九点，2:30 → 两点三十，10:00-22:00 → 十点到二十二点。百分数范围：10%-20%、10-20% → 百分之十到百分之二十。
//   单独的 2 在常见量词、单位前念“两”（2支、2瓶、2小时、2分钟、2克、2万；2-3天 → 两到三天）；序数和专名照旧念“二”（第2、2年级、2次方、2号、2楼、2月、2分、2点）。
// 少见写法（型号、版本号、pH5.5、B5）代码不猜，照上面保守地转；要别的念法由写手在脚本里给念法对照（readings，见 scriptReadings），代码照用、盖过默认念法。
// 11/26（审查后收紧，宁少转不错转）：
//   单个字母的单位（g、L、l、m、h）默认不转，照字母念（“质量为2m”“高度为2h”里是物理量）；只有本片产品资料的事实里出现过“数字+这个字母”的才转（寻荟记资料里有 40g，g 就念克）。
//     其余要念成单位的交给写手的 readings。多个字母的单位（kg、ml、cm、min、mAh、℃ 这类）不会和算式字母混，照转。
//   冒号只在时间语境里念“点”（前后几个字里有早上、晚上、每天、周几、开门、直播、提醒这类词，或者是 10:00-22:00 这种时间段），否则原样不动（比例尺1:20、配比1:3）。
//   负号默认念“负”（-45° → 负四十五度）；只有温度念“零下”（℃、°C、°F，或者前面有气温、温度、体温这类词）。
const DIGITS = '零一二三四五六七八九';
const below10000 = n => {
  const units = ['', '十', '百', '千'], ds = String(n).split('').map(Number).reverse();
  let out = '', zero = false;
  for (let i = ds.length - 1; i >= 0; i -= 1) {
    const d = ds[i];
    if (d === 0) { zero = out !== ''; continue; }
    if (zero) { out += '零'; zero = false; }
    out += DIGITS[d] + units[i];
  }
  return out;
};
export function readInteger(n) {
  n = Number(n);
  if (!Number.isFinite(n)) return '';
  if (n === 0) return '零';
  const yi = Math.floor(n / 1e8), wan = Math.floor((n % 1e8) / 1e4), rest = n % 1e4;
  let out = '';
  if (yi) out += below10000(yi) + '亿';
  if (wan) out += (yi && wan < 1000 ? '零' : '') + below10000(wan) + '万';
  if (rest) out += ((yi || wan) && rest < 1000 ? '零' : '') + below10000(rest);
  return out.replace(/^一十/u, '十').replace(/^二(?=[千万亿])/u, '两');
}
const digitsByDigit = s => s.split('').map(d => DIGITS[Number(d)]).join('');
// 单独的 2 在这些量词、单位前念“两”；年级、次方照旧念“二”（“分”“点”“月”“号”“楼”不在里面：2分、2点、2月、2号、2楼念“二”）
const LIANG = /^(?:平方(?:米|厘米|公里)|小时|分钟|毫升|毫克|毫米|厘米|公里|公斤|公分|千克|千米|[个种次步位件条遍倍名节天周年块张道套本门类招支瓶盒管片克袋包罐颗粒只台家款份杯岁秒斤米升页组滴场轮句段圈千万亿])/u;
const NOT_LIANG = /^(?:年级|次方)/u;
/** following：数字后面紧跟的几个字（只看开头）；previous：数字前面那个字。 */
export function readNumber(written, following = '', previous = '') {
  const s = String(written).replace(/,/gu, '');
  if (/^\d+\.\d+$/u.test(s)) { const [a, b] = s.split('.'); return `${readInteger(a)}点${digitsByDigit(b)}`; }
  if (/^(19|20)\d\d$/u.test(s) && (/^[年届级]/u.test(following) || !/^[\p{L}\p{N}]/u.test(following))) return digitsByDigit(s);
  if (/^0\d{4,}$/u.test(s) || s.length > 12) return digitsByDigit(s);
  if (s === '2' && LIANG.test(following) && !NOT_LIANG.test(following) && previous !== '第') return '两';
  return readInteger(s);
}

const NUM = String.raw`\d+(?:\.\d+)?`;
// 单位：长的写在前面（°C 在 ° 前，m² / mAh / min / mg / ml / mm 在 m 前）；大写 G、M 不算单位（5G、3M 照字母念）
const UNITS = {'°C':'摄氏度', '℃':'摄氏度', '°F':'华氏度', '℉':'华氏度', 'm²':'平方米', '㎡':'平方米', 'cm²':'平方厘米', 'km²':'平方公里', kg:'公斤', Kg:'公斤', KG:'公斤', mAh:'毫安时', min:'分钟', mg:'毫克', ml:'毫升', mL:'毫升', ML:'毫升', km:'公里', KM:'公里', cm:'厘米', mm:'毫米', Hz:'赫兹', g:'克', L:'升', l:'升', m:'米', h:'小时', '°':'度'};
const PER = {s:'秒', h:'小时', min:'分钟'};
const UNIT_ALT = Object.keys(UNITS).join('|'), AMOUNT = String.raw`\d+(?:,\d{3})*(?:\.\d+)?`;
const UNIT_RE = new RegExp(`(?<![A-Za-z\\d.])(${AMOUNT})[ \\t]?(${UNIT_ALT})(?:/(min|s|h))?(?![A-Za-z])`, 'gu');
const RANGE_NEXT = new RegExp(`^\\s*[-~～—–]\\s*${AMOUNT}[ \\t]?(${UNIT_ALT})?(?:/(min|s|h))?(?![A-Za-z])`, 'u');
// 单个字母的单位（g、L、l、m、h）也常是算式里的字母：默认不转；产品资料事实里出现过“数字+这个字母”的才转，转的时候紧挨着运算符的（2m+1、2m-1、3+2h）仍不当单位
const SINGLE_UNIT = new Set(['g', 'L', 'l', 'm', 'h']);
let factUnitsCache = {key:null, set:new Set()};
/** 本片产品资料事实里出现过的单字母单位（数字后面紧跟 g、L、l、m、h）。读不到产品资料就是空的（都不转）。 */
export function factUnits() {
  let facts; try { facts = (product()?.facts || []).map(f => String(f?.text ?? f)).join('\n'); } catch { return new Set(); }
  if (factUnitsCache.key === facts) return factUnitsCache.set;
  const set = new Set([...facts.matchAll(/\d[ \t]?([gLlmh])(?![A-Za-z²])/gu)].map(m => m[1]));
  factUnitsCache = {key:facts, set};
  return set;
}
function unitSpoken(allowed, match, n, unit, per, at, whole) {
  if (SINGLE_UNIT.has(unit) && !allowed.has(unit)) return match;
  const after = whole.slice(at + match.length), next = after.match(RANGE_NEXT);
  if (next && next[1] === unit && (next[2] || '') === (per || '')) return n; // 100m-200m：范围两头同一个单位，只念后面那个（一百到二百米）
  if (SINGLE_UNIT.has(unit) && !per && (/^\s*[+=×÷*^<>≤≥]/u.test(after) || /[+×÷*^]\s*$/u.test(whole.slice(0, at)) || (next ? next[1] !== unit : /^\s*[-−]\s*\d/u.test(after)))) return match;
  return `${n}${UNITS[unit]}${per ? `每${PER[per]}` : ''}`;
}
/** 单位、零下温度、加号（字母和数字转之前做：°C 的 C、1L 的 L 不当单独的字母念）。 */
const TEMP_WORDS = /(?:气温|温度|体温|水温|室温|油温|低温|高温|降温|升温|零下|冷到|热到)[^。！？!?\n]{0,8}$/u;
function symbolsSpoken(text, allowed = new Set()) {
  return String(text || '')
    .replace(UNIT_RE, (...a) => unitSpoken(allowed, ...a))
    .replace(/(?<![\d.][ \t]*)[-－−](?=\d+(?:\.\d+)?(?:\s*[-~～—–]\s*\d+(?:\.\d+)?)?(?:摄氏度|华氏度))/gu, '零下')
    .replace(/(?<![\d.][ \t]*)[-－−](?=\d+(?:\.\d+)?度)/gu, (m, at, whole) => (TEMP_WORDS.test(whole.slice(Math.max(0, at - 12), at)) ? '零下' : '负'))
    .replace(/(?<![\dA-Za-z.)）\]%‰°℃℉²][ \t]*)[-－−](?=\d)/gu, '负') // 跟在数字、字母、单位符号后面的是范围或算式，不念负
    .replace(/(?<=[A-Za-z][ \t]?[\d.]*)\++/gu, m => '加'.repeat(m.length))
    .replace(/\+(?=[ \t]*\d)/gu, '加');
}
const lettersSpoken = text => String(text || '').replace(/(?<![A-Za-z])[A-Za-z](?![A-Za-z])/gu, ch => LETTERS[ch.toLowerCase()] || ch);
const clockHour = h => (Number(h) === 2 ? '两' : readInteger(h));
const clockMinute = m => (m === '00' ? '' : m[0] === '0' ? `零${DIGITS[Number(m[1])]}` : readInteger(m));
const PERCENT = {'%':'百分之', '‰':'千分之'};
// 时间语境：冒号前后几个字里有这些词，或者是“10:00-22:00”这种时间段，才把 8:30 念成八点三十；不然原样（比例、配比）
const TIME_WORDS = /早上|早晨|上午|中午|下午|晚上|傍晚|凌晨|夜里|今晚|明早|明天|今天|每天|每晚|每周|周[一二三四五六日天末]|星期|礼拜|点[前后钟]|开门|关门|营业|开播|直播|开讲|开课|上课|下课|提醒|闹钟|截止|准时|时间|时段|几点|起床|睡觉|到店|开抢|上线|发车/u;
const PROTECT = 0xE300; // 不念的冒号写法先换成私用区字，后面的数字规则碰不到，最后换回原样
const protect = s => s.replace(/\d/gu, d => String.fromCharCode(PROTECT + Number(d)));
const unprotect = s => s.replace(/[\uE300-\uE309]/gu, ch => String(ch.charCodeAt(0) - PROTECT));
function numbersSpoken(text) {
  return unprotect(String(text || '')
    .replace(/(?<![\d.:])(\d{1,2})[:：]([0-5]\d)(?!\d)(?![:：]\d)(\s*[-~～—–]\s*(?=\d{1,2}[:：][0-5]\d))?/gu, (m, h, mm, dash, at, whole) => {
      const range = dash || /\d{1,2}[:：][0-5]\d\s*[-~～—–]\s*$/u.test(whole.slice(Math.max(0, at - 9), at)); // 时间段的后一半（10:00-22:00 的 22:00）
      const near = whole.slice(Math.max(0, at - 8), at) + whole.slice(at + m.length, at + m.length + 6);
      return Number(h) > 24 || !(range || TIME_WORDS.test(near)) ? protect(m) : `${clockHour(h)}点${clockMinute(mm)}${dash ? '到' : ''}`; })
    .replace(/(?<![\d.:：])\d+(?:\.\d+)?[:：]\d+(?:\.\d+)?(?![\d:：])/gu, protect) // 不是时间的“数字:数字”（比例、配比）原样不动
    .replace(new RegExp(`(${NUM})\\s*([%‰])?\\s*[-~～—–]\\s*(${NUM})\\s*([%‰])`, 'gu'), (_, a, p1, b, p2) => `${PERCENT[p1 || p2]}${readNumber(a)}到${PERCENT[p2]}${readNumber(b)}`)
    .replace(new RegExp(`(${NUM})\\s*([%‰])`, 'gu'), (_, n, p) => `${PERCENT[p]}${readNumber(n)}`)
    .replace(new RegExp(`(${NUM})\\s*[-~～—–]\\s*(?=${NUM}(.{0,3}))`, 'gu'), (_, n, after, at, whole) => `${readNumber(n, after, whole[at - 1] || '')}到`)
    .replace(/(\d+(?:,\d{3})*(?:\.\d+)?)(\+?)(?=(.{0,3}))/gu, (_, n, plus, next, at, whole) => `${readNumber(n, plus ? '' : next, whole[at - 1] || '')}${plus ? '多' : ''}`));
}
/** 阿拉伯数字换成念法（年份、整数、小数、百分数、范围、时间、单位、“+”）。 */
export const numberSpoken = (text, units = factUnits()) => numbersSpoken(symbolsSpoken(text, units));

/** 念法对照整理：[{display 稿子里的写法, spoken 念法}]，去空白、写法至少两个字，长的先换。 */
export function normalizeReadings(list) {
  const seen = new Set();
  return (Array.isArray(list) ? list : []).map(r => ({display:String(r?.display ?? '').replace(/\s+/gu, ''), spoken:String(r?.spoken ?? '').replace(/\s+/gu, '')}))
    .filter(r => Array.from(r.display).length >= 2 && r.spoken && !seen.has(r.display) && seen.add(r.display))
    .slice(0, 500).sort((a, b) => Array.from(b.display).length - Array.from(a.display).length);
}
let readingsCache = {key:null, list:[]};
/** 写手在脚本里给的念法对照（script.json 的 readings）：型号、版本号、pH5.5 这类代码不猜的写法，写手给念法，代码照用。脚本改了就重读。 */
export function scriptReadings() {
  let key;
  try { const st = fs.statSync(stateFile('script.json')); key = `${stateFile('script.json')}:${st.mtimeMs}:${st.size}`; } catch { return []; }
  if (readingsCache.key !== key) readingsCache = {key, list:normalizeReadings(readState('script.json')?.readings)};
  return readingsCache.list;
}
const MARK = 0xE000; // 念法对照先换成私用区占位字，默认规则碰不到，最后换回写手给的念法
const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
function convert(text, readings, units = factUnits()) {
  let s = String(text || '');
  readings.forEach((r, i) => { s = s.replace(new RegExp(Array.from(r.display).map(escapeRe).join('\\s*'), 'gu'), String.fromCharCode(MARK + i)); });
  s = numbersSpoken(lettersSpoken(symbolsSpoken(s, units)));
  return readings.length ? s.replace(/[\uE000-\uE1F3]/gu, ch => readings[ch.charCodeAt(0) - MARK]?.spoken ?? ch) : s;
}
/** 按给定的念法对照转（不读脚本）：写手的念法先换，其余照默认规则。 */
export const spokenWith = (text, readings = [], units = factUnits()) => convert(text, normalizeReadings(readings), units);

/** 单独的英文字母换成读音，阿拉伯数字、单位、符号换成念法（v2.9.4 起）；脚本里有写手给的念法对照时先按它换（v3.2）。 */
export const spokenForm = text => convert(text, scriptReadings());

/** 转了念法的句子成对给字幕：念的是转后的，显示的是原文；同一句念法在全文里不唯一时退到整段。 */
export function displayPairsFor(paragraphs) {
  const spokenAll = paragraphs.map(spokenForm).join('\n'), count = s => spokenAll.split(s).length - 1, pairs = [];
  for (const para of paragraphs) {
    if (spokenForm(para) === para) continue;
    const sentences = para.split(/(?<=[。！？!?；;])/u).filter(Boolean);
    const all = sentences.map(s => [spokenForm(s), s]).filter(([sp, s]) => sp !== s);
    if (all.every(([sp]) => count(sp) === 1)) for (const [sp, s] of all) pairs.push({spoken:sp, display:s});
    else if (count(spokenForm(para)) === 1) pairs.push({spoken:spokenForm(para), display:para});
  }
  return pairs;
}

/** 这次脚本是不是交给写手写（导演只审不改）。 */
export function scriptWriterOn() {
  try { return subagentsForTask(env(), task()).includes('script-writer'); } catch { return false; }
}

/** 每段的镜头文字拼起来要和配音稿一字不差（v2.9.37）。配音稿里阿拉伯数字、单个字母已转成念法（只用在配音和对齐上）；
 *  镜头照脚本原文给也收：代码逐镜转成念法再对，对上了镜头里存念法（对齐、切音频要用），字幕照原样显示照旧由配音的显示对照管。数字不能切在两镜中间。
 *  shots 会被就地改成念法；返回问题清单。 */
export function matchShotTexts(shots, paragraphs, {spoken = true} = {}) {
  const problems = [];
  paragraphs.forEach((p, i) => {
    const mine = shots.filter(s => s.paragraph === i + 1), own = mine.map(s => s.text).join('');
    if (own === p) return;
    if (spoken && spokenForm(own) === p) {
      if (mine.map(s => spokenForm(s.text)).join('') === p) { for (const s of mine) s.text = spokenForm(s.text); return; }
      problems.push(`第 ${i + 1} 段有数字或字母被切在两镜中间（转成念法后对不上）：一个数字要整个留在同一镜里`); return;
    }
    problems.push(`第 ${i + 1} 段拼起来对不上：\n  脚本：${p}\n  镜头：${own || '（没有镜头）'}`);
  });
  return problems;
}
