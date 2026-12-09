// 第 1 步不设导演审稿（v2.9.34，用户 11/23 定：“让脚本子 Agent 自己注意一下就行了，不要再多加一步审稿”）。
// v2.9.37（用户 11/23 定：“代码怎么能查事实呢？agent 自己是知道要遵守事实的”）：存稿时代码只核对段数（不审内容，只保证脚本能按段对上总纲，切镜和分镜靠它），
// 不再查事实；总字数偏离目标只标出来写进摘要，不退回（配音和时长不卡，目标秒数只用来给写手定字数）。遵守事实由写手自己把关。
// 存上以后：写手给了每段用到的事实编号，代码照这个同步总纲各段的事实（存成总纲新版，by = 代码按脚本同步，不经导演）；
// 后台照这版稿子配音并直接存成正式配音；导演只收到一段摘要（scriptSummary），接着切镜。
import {readState, task} from './env.mjs';
import {caseCharsPerSecond} from './case-rate.mjs';
import {currentOutline, writeOutlineVersion, SYNC_BY} from './outline.mjs';
import {product} from './product-facts.mjs';
import {voiceTask, voiceMatchesScript, prepareRunning} from './voice-cache.mjs';

/** 念出来的字数（字母、数字、汉字；标点不算），和存稿时的估算秒数同一个数法。 */
export const spokenCount = text => Array.from(String(text)).filter(ch => /[\p{L}\p{N}]/u.test(ch)).length;
// 字数：写稿目标按案例语速从目标时长算（开工带的“长度”一节）。偏出目标 CHARS_TOLERANCE 以上才在摘要里标一句，不退回
// （目标本身就写成一个范围，留够写的余地；偏得多了导演心里有数）。
export const CHARS_TOLERANCE = 0.1;
export function charTarget() {
  const seconds = Number(task().targetSeconds) || 0, cps = caseCharsPerSecond(); // v3.2：案例登记值 → 案例原子数据 → 常数，和切镜、配音同一个取法
  if (!seconds) return null;
  const target = seconds * cps;
  return {seconds, cps, target:Math.round(target), lo:Math.round(target * (1 - CHARS_TOLERANCE)), hi:Math.round(target * (1 + CHARS_TOLERANCE))};
}

/** 存稿时会退回的检查：只核对段数和总纲一致。返回问题清单。 */
export function scriptProblems({texts}) {
  const paras = currentOutline()?.paragraphs || [];
  return paras.length && texts.length !== paras.length
    ? [`段数：总纲定了 ${paras.length} 段（${paras.map(p => `${p.no} ${p.role || ''}`.trim()).join('、')}），你交了 ${texts.length} 段。照总纲分段写，一段对应总纲的一段；确实非改分段不可，不要存稿，在交付里写明理由交回导演`]
    : [];
}
/** 只标出来、不退回的：总字数和目标差多少（写进给导演的摘要）。 */
export function scriptNotes({texts}) {
  const t = charTarget(), n = texts.reduce((a, x) => a + spokenCount(x), 0);
  if (!t) return [];
  return n < t.lo || n > t.hi ? [`总字数 ${n}，目标约 ${t.target}（${t.seconds} 秒按案例语速每秒 ${t.cps} 字），偏出 ${Math.round(CHARS_TOLERANCE * 100)}% 以上，配音会比目标${n > t.hi ? '长' : '短'}一些（不卡时长）`] : [];
}

/** 代码按脚本同步总纲：各段的事实改成写手实际用到的；有变化就存成总纲新版（by = 代码按脚本同步）。返回 {version, changed, 改了的段}。 */
export function syncOutlineFacts(facts) {
  const o = currentOutline();
  if (!Array.isArray(facts) || !o?.paragraphs?.length || o.paragraphs.length !== facts.length) return null;
  let ids = null; try { ids = new Set((product().facts || []).map(f => String(f.id))); } catch {}
  const norm = list => (Array.isArray(list) ? list : []).map(String).filter(id => !ids || ids.has(id)); // 资料里没有的编号不同步进总纲（不退回）
  const paragraphs = o.paragraphs.map((p, i) => ({...p, facts:norm(facts[i])}));
  const changed = paragraphs.filter((p, i) => norm(o.paragraphs[i].facts).join() !== p.facts.join()).map(p => p.no);
  if (!changed.length) return {version:o.version, changed:false, 改了的段:[]};
  const next = writeOutlineVersion({film:o.film, paragraphs, why:`代码按脚本同步：第 ${changed.join('、')} 段的事实改成写手实际用到的`, by:SYNC_BY});
  return {version:next.version, changed:true, 改了的段:changed};
}

/** 写手交回时给导演的摘要（段数、字数、存稿检查、总纲同步、配音）。 */
export function scriptSummary() {
  const s = readState('script.json');
  if (!s) return '## 代码摘要（第 1 步）\n\n写手没有存脚本：看它的交付里写的理由（比如认为必须改分段），你来决定改不改总纲，再交给它重写。';
  const counts = s.paragraphs.map(spokenCount), total = counts.reduce((a, b) => a + b, 0);
  const voice = !voiceTask() ? '这次不配音' : voiceMatchesScript() ? `已配好，${readState('voice.json')?.durationSeconds ?? '?'} 秒` : prepareRunning() ? '后台正在按这版稿子配，切镜时会等它配好' : '没配上：用 voice.synthesize 配';
  const sync = s.checks?.outlineSync;
  return ['## 代码摘要（第 1 步）', '',
    `- 脚本第 ${s.version} 版：${s.paragraphs.length} 段，共 ${total} 字（各段 ${counts.join(' / ')}）`,
    `- 存稿时的代码检查：${s.checks?.passed ? '段数和总纲一致' : '没查'}`,
    ...((s.checks?.notes || []).map(n => `- 标一下（不退回）：${n}`)),
    `- 总纲：${sync?.changed ? `代码按脚本同步成第 ${sync.version} 版（第 ${sync.改了的段.join('、')} 段的事实）` : '各段事实和写手用到的一致，没改'}`,
    `- 配音：${voice}`, '',
    '第 1 步到这里就完了，不用再审稿：直接切镜（shots.cut_shots）。'].join('\n');
}
