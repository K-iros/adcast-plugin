// 总纲分块存（v2.9.51）：一次把全片方向和每段方向塞进一个调用，参数几千字、嵌套好几层，Gemini（agy）偶尔会写出格式不对的调用被整条丢掉
// （11/24 测试片第 0 步连续 3 次 Malformed function call，总纲没存上）。改成可以分块存：part=film 存全片方向，part=paragraphs 每次存几段，
// 代码按段号拼成草稿（state/docs/outline-draft.json），全片方向和 1…N 段都齐了，再整份检查、存成新版本。
// 已经有总纲时，草稿从现在这一版起拼：只改全片方向或只改几段，交那一块就行，齐了马上存成新版本。整份一次给（outline）照旧可以。
import fs from 'node:fs';
import {stateFile, readJson, writeJson} from './env.mjs';
import {currentOutline} from './outline.mjs';
import {REQUIRED, BLOCKS, OWN} from './outline-blocks.mjs';
const NAME = Object.fromEntries([...BLOCKS, ...OWN].map(b => [b.key, b.name]));
/** 全片方向还差哪几块（v2.9.52：全片方向也能分几次存，每次给一两块，按块合并）。 */
export const filmMissing = film => REQUIRED.filter(k => !film?.[k] || (typeof film[k] === 'string' && !film[k].trim()));

export const DRAFT_FILE = 'docs/outline-draft.json';
export const readDraft = () => readJson(stateFile(DRAFT_FILE));
export const clearDraft = () => fs.rmSync(stateFile(DRAFT_FILE), {force:true});

/** 现在的草稿：没有草稿时从现在这一版总纲起（改版只交改的那块）；什么都没有就是空草稿。 */
function draftNow() {
  const d = readDraft();
  if (d) return d;
  const o = currentOutline();
  return o ? {film:o.film, paragraphs:Object.fromEntries(o.paragraphs.map(p => [p.no, p])), total:o.paragraphs.length, from:o.version, whys:[]} : {film:null, paragraphs:{}, total:null, from:0, whys:[]};
}

/** 收一块。返回 {draft, complete, outline, missing}：complete 时 outline 是拼好的整份 {film, paragraphs}。 */
export function addPart({part, film, paragraphs, total_paragraphs, why}) {
  const d = draftNow();
  if (part === 'film') {
    if (!film || typeof film !== 'object' || Array.isArray(film)) throw new Error('part=film 要给 film：全片按块写的对象（creativeStrategy、script、pictureAndStoryboard、packaging、truthRules……）');
    d.film = {...(d.film || {}), ...film};  // v2.9.52：按块合并，全片方向可以分几次存
  } else if (part === 'paragraphs') {
    if (!Array.isArray(paragraphs) || !paragraphs.length) throw new Error('part=paragraphs 要给 paragraphs：这次要存的几段（每段带 no 段号）');
    const bad = paragraphs.filter(p => !Number.isInteger(Number(p?.no)) || Number(p.no) < 1);
    if (bad.length) throw new Error('paragraphs 每段都要有 no（从 1 起的段号）');
    for (const p of paragraphs) d.paragraphs[Number(p.no)] = {...p, no:Number(p.no)};
  } else throw new Error('part 只能是 film 或 paragraphs');
  if (total_paragraphs != null) {
    const n = Number(total_paragraphs);
    if (!Number.isInteger(n) || n < 1) throw new Error('total_paragraphs 要是总段数（正整数）');
    d.total = n;
    for (const no of Object.keys(d.paragraphs)) if (Number(no) > n) delete d.paragraphs[no];
  }
  if (why) d.whys = [...(d.whys || []), String(why)];
  d.at = new Date().toISOString();
  const nos = Array.from({length:d.total || 0}, (_, i) => i + 1), missing = d.total ? nos.filter(no => !d.paragraphs[no]) : null;
  const complete = Boolean(d.film && !filmMissing(d.film).length && d.total && !missing.length);
  return {draft:d, complete, missing, outline:complete ? {film:d.film, paragraphs:nos.map(no => d.paragraphs[no])} : null};
}
export const saveDraft = d => writeJson(stateFile(DRAFT_FILE), d);

/** 草稿现状一句话（返回给导演，也给补救会话看）。 */
export function draftStatus(d = readDraft()) {
  if (!d) return null;
  const have = Object.keys(d.paragraphs || {}).map(Number).sort((a, b) => a - b), missing = d.total ? Array.from({length:d.total}, (_, i) => i + 1).filter(no => !d.paragraphs?.[no]) : null;
  const fm = d.film ? filmMissing(d.film) : null;
  return `总纲草稿：全片方向${!d.film ? '还没存（part=film）' : fm.length ? `已存一部分，还差${fm.map(k => `「${NAME[k] || k}」`).join('')}` : '已存'}；分段${have.length ? `已有第 ${have.join('、')} 段` : '一段都还没存'}${d.total ? `，共 ${d.total} 段${missing.length ? `，还差第 ${missing.join('、')} 段` : '，都齐了'}` : '，还没给总段数（part=paragraphs 时写 total_paragraphs）'}`;
}
