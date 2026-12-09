// Seedance 被拒后的自动补救（不经过 Agent、不算重做次数，都记进日志）：
//   参考图被判含真人（提交时就拒，不扣费）：去掉被点名的那张参考图重交；再被拒就去掉全部参考图重交。
//   生成结果被判可能涉及版权：先照原文重交一次；再失败就让模型改写提示词（代码核对没丢画面设计的要点）再交。最多 2 次，还不行交回 Agent。
//   限流（429、并发满）：等一会儿再交，不算失败。
// 万相 3.0（阿里百炼，v3.0.3）的拒绝码一起认（百炼错误码文档 help.aliyun.com/zh/model-studio/error-code）：
//   IPInfringementSuspect（输入疑似知识产权侵权）按版权补救，输入审核是确定的、照原文重交没用，直接改写；DataInspectionFailed 里点名输入图片的按参考图补救（去掉参考图再交）；
//   Throttling*、Too many requests 是限流；欠费、账单逾期、预算或免费额度用完不是限流（有的也回 429），等也没用，直接交回。
// 分类和 3040 lib/seedance-review.mjs 同一口径（版权的错误原话写 copyright）。
import {PEOPLE_WORDS, anyOf} from './generic-words.mjs';
// v3.2：人物词换成跨行业通用表
const PEOPLE = anyOf(PEOPLE_WORDS);
const MEDIA = [
  {name:'实拍', test:/实拍|真人|摄影|照片|纪实|写实/u},
  {name:'2D 插画动画', test:/插画|卡通|动画|二维|2D|扁平|手绘|漫画|线稿|简笔/iu},
  {name:'三维', test:/三维|3D|立体渲染|建模/iu},
];
const positive = text => String(text).replace(/(?:不要|禁止|不得|不能|避免|非|无)[^，。；\n]{0,35}/gu, '');
const mediaOf = text => new Set(MEDIA.filter(m => m.test.test(positive(text))).map(m => m.name));
const words = text => new Set(String(text).match(PEOPLE) || []);
const bigrams = text => { const a = Array.from(String(text)).filter(ch => /\p{Script=Han}/u.test(ch)), out = new Set(); for (let i = 0; i + 1 < a.length; i += 1) out.add(a[i] + a[i + 1]); return out; };
const size = text => Array.from(String(text)).length;

/** 被拒的是哪一类：billing / rate-limit / real-person / copyright（input=输入被判，万相）/ reference-image（万相输入图片审核）/ null（其他的交回 Agent）。 */
export function classifyRefusal(message) {
  const m = String(message || '');
  if (/Arrearage|BillOverdue|BudgetLimitExceeded|FreeTierOnly|insufficient_quota|OUT_OF_SERVICE|Free allocated quota exceeded/iu.test(m)) return {kind:'billing'};
  if (/SEEDANCE_API_429|TooManyRequests|RateLimit|rate limit|ServerOverloaded|concurrency|QuotaExceeded|Throttling|Too many requests/iu.test(m)) return {kind:'rate-limit'};
  if (/PrivacyInformation|real person/iu.test(m)) { const i = m.match(/content\[(\d+)\]/u); return {kind:'real-person', contentIndex:i ? Number(i[1]) : null}; }
  if (/copyright/iu.test(m)) return {kind:'copyright'};
  if (/IPInfringementSuspect|IP infringement/iu.test(m)) return {kind:'copyright', input:true};
  if (/Input (?:image|media)\b[^\n]*inappropriate|image content does not comply/iu.test(m)) return {kind:'reference-image', contentIndex:null};
  return null;
}

/** 改写后的提示词核对：不能为空、不能原样、改动不能太大，人物不增不减、媒介不变，画面设计的要点还在。返回问题清单（空 = 通过）。 */
export function checkRewrite({before, after, design = ''}) {
  const text = String(after || '').trim(), problems = [];
  if (!text) return ['改写结果是空的'];
  if (text === String(before || '').trim()) problems.push('提示词没有任何改动');
  const base = size(before), length = size(text);
  if (length < base * 0.5 || length > base * 1.6 + 40) problems.push(`改动太大（原来 ${base} 字，改后 ${length} 字），只改和拒绝原因有关的词句`);
  const was = words(before), now = words(text);
  if (was.size && !now.size) problems.push('原来画面里有人物，改后不能把人物去掉，可以换角度、景别或只拍到手和背影');
  // 只在改写比原稿多出人物时才算（11/26：人物词表扩大以后，换个说法——学生换成青年——不该算加人物）
  const count = t => (String(t).match(PEOPLE) || []).length, more = count(text) - count(before);
  if (was.size && more > 0) problems.push(`改后人物比原来多了（多了 ${more} 处人物说法：${[...now].filter(w => !was.has(w)).join('、') || '同一种说法写了更多次'}），不能加人物`);
  else if (!was.size && now.size) problems.push(`原来画面里没有人物，改后不能加人物：${[...now].join('、')}`);
  const m0 = mediaOf(before), m1 = [...mediaOf(text)].filter(n => !m0.has(n));
  if (m1.length) problems.push(`媒介不能变：原来是${[...m0].join('、') || '原提示词的媒介'}，改后出现了${m1.join('、')}`);
  const keys = [...bigrams(design)].filter(g => String(before).includes(g));
  if (keys.length >= 4) { const kept = keys.filter(g => text.includes(g)).length; if (kept < keys.length * 0.5) problems.push(`画面设计的要点丢得太多（分镜里写的场景和动作，原提示词里有 ${keys.length} 处，改后只剩 ${kept} 处）`); }
  return problems;
}

export const REWRITE_RULES = [
  '你在帮视频生成改一段画面提示词。原提示词生成出来的视频被平台判定可能涉及版权，要改写后重新生成。',
  '目的：保留这一镜要表达的东西（场景、人物、动作、构图、画风），把可能让画面像某部具体作品、某个具体角色或某个具体真人的描写换成通用的说法。',
  '最常被判的两类写法，先查这两处：一是单一纯色的简笔小动物加一件招牌配饰（眼镜、领结、围巾这类）或固定的招牌动作，改成双色或带花纹、身形有自己的特点，去掉装饰性的配饰，只留剧情要用的道具；二是把画面说成某类现成作品的片段（动画切片、影视片段、二创、名场面、表情包原图这类说出处的词），删掉这些词，只写画面里有什么、什么画风（笔触、线条、色彩、质感）。',
  '要求：只改和拒绝原因有关的词句，其余照原文；人物不增不减、不换人；媒介不变（实拍还是实拍，插画还是插画）；不写任何具体作品名、角色名、品牌和明星类字眼；画面里不出字。',
  '交回 JSON：content 是改写后的完整提示词，changes 用一句话说改了什么。',
].join('\n');

/** 远端已经生成好之后下载：出错就等一会儿、重新查一次任务拿地址再下；几次都不行返回 {ok:false}，由调用方按已扣费记账。
 *  download(url) 下载；requery() 返回新的视频地址（查不到返回空）；delays 每次重下前等多久；onRetry 记一笔。 */
export async function downloadWithRetry({url, download, requery, delays, sleep, onRetry = () => {}}) {
  let current = url;
  for (let attempt = 0; ; attempt += 1) {
    try { await download(current); return {ok:true, attempts:attempt + 1}; }
    catch (error) {
      if (attempt >= delays.length) return {ok:false, attempts:attempt + 1, error};
      onRetry({attempt:attempt + 1, waitMs:delays[attempt], error});
      await sleep(delays[attempt]);
      try { current = (await requery()) || current; } catch { /* 查不到就用原来的地址再试 */ }
    }
  }
}
