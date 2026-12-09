// 工作区工具：Agent 不能写文件，它的总纲、分镜、文档、每一轮的想法、自评差距清单都经这里存下来（留痕、能回放）。
// 总纲 state/docs/outline.json（每存一次升一版，之前的版本留在 versions/）；分镜 state/docs/storyboard.json（按镜合并，每镜记依据的总纲版本）；
// 文档 state/docs/<名字>.md；每一轮 state/rounds.jsonl；自评差距清单 state/self-reviews.jsonl；写手用到的公开知识 state/public-knowledge.jsonl，同时写成文档 state/docs/公开知识.md（v3.2）。
import fs from 'node:fs';
import path from 'node:path';
import {serve, callTool} from './lib/mcp.mjs';
import {family, alias, combine} from './lib/family.mjs';
import {stateFile, appendLog, readJson, writeJson, readState, caseValue, env, task, resolveFromRoot, withLock} from './lib/env.mjs';
import {storyboardProblems, storyboardHints, rowProblems, STORYBOARD_FILE, planOf} from './lib/storyboard.mjs';
import {ELEMENT_SCHEMA, WEIGHTS, DEVICES, skeletonDiff, skeletonDirection} from './lib/composition.mjs';
import {pathToFileURL} from 'node:url';
import {OUTLINE_FILE, currentOutline, outlineVersion, outlineProblems, paragraphProblems, staleProducts, writeOutlineVersion} from './lib/outline.mjs';
import {queueAutoGenerate} from './lib/auto-generate.mjs';
import {colorBases} from './lib/auto-place.mjs';
import {BLOCKS, OWN, ITEMS, LIMITS, GROUP_MAX, filmProblems, filmHints, ourOutlineBlocks} from './lib/outline-blocks.mjs';
const itemSchema = key => ({type:'object', properties:Object.fromEntries(ITEMS[key].map(i => [i.key, key === 'pictureAndStoryboard' && i.key === 'structure' ? {type:'array', items:{type:'object', properties:{paragraphs:{type:'array', items:{type:'integer'}}, pictures:{type:'string'}}, required:['paragraphs', 'pictures']}, description:`${i.name}：${i.what}`} : {type:'string', description:`${i.name}：${i.what}`}])), required:ITEMS[key].map(i => i.key)});
import {deliveryGaps, STEP_COMPARE} from './lib/delivery.mjs';
import {outlineMixHints, actualMix, weightedMix} from './lib/picture-mix.mjs';
import {limitNote} from './lib/field-limits.mjs';
import {spokenForm} from './lib/spoken.mjs';
import {voiceMatchesScript} from './lib/voice-cache.mjs';
import {addPart, saveDraft, clearDraft, draftStatus, readDraft} from './lib/outline-draft.mjs';
/** 一段的目标秒数（给画面组合加权）：workspace.read（what=numbers） 算过同一段（段号和对应案例段都一样）就用它的目标秒数，否则按对应案例段的秒数（两者成正比）。 */
const paragraphWeight = p => { const plan = readState('plan-numbers.json')?.paragraphs?.find(x => Number(x.no) === Number(p.no) && JSON.stringify(x.caseParagraphs) === JSON.stringify(p.caseParagraphs));
  if (plan?.目标秒数) return plan.目标秒数; return (caseValue()?.shots || []).filter(s => (p.caseParagraphs || []).includes(s.paragraph)).reduce((a, s) => a + (Number(s.seconds) || 0), 0); };
import {CASE_STUDY_FILE, DIMENSIONS, RELATIONS, readCaseStudies} from './lib/case-studies.mjs';
import {VIEWED_FILE} from './lib/viewed.mjs';

const productFacts = () => { const entry = (env().products || {})[task().product]; const brief = entry ? readJson(resolveFromRoot(entry.file)) : null; return brief ? new Set((brief.facts || []).map(f => String(f.id))) : null; };
const caseShotIds = () => new Set((caseValue()?.shots || []).map(s => s.id));
const cutShots = () => readState('shots.json')?.shots || [];
// 案例拆解里的画面题材叫法（分镜映射里案例那一镜的题材大类要用这些词）
const caseGenres = () => new Set((caseValue()?.shots || []).map(s => s.visualSystem).filter(Boolean));
// 案例每镜的合成拆解（比那一招、比骨架用；没有拆解就不比）
let caseCompCache = null;
async function caseComps() {
  if (caseCompCache) return caseCompCache;
  try { const lib = await import(pathToFileURL(path.join(path.dirname(new URL(import.meta.url).pathname), 'lib', 'case-composition.mjs')).href); const comp = lib.loadComposition(task().caseId || Object.keys(env().cases || {})[0]);
    caseCompCache = new Map(Object.entries(comp?.shots || {})); } catch { caseCompCache = new Map(); }
  return caseCompCache;
}
const gate = (sb, comps = null) => storyboardProblems({storyboard:sb, shots:cutShots(), caseShots:caseShotIds(), genres:caseGenres(), caseComps:comps});
const hints = sb => storyboardHints({storyboard:sb, shots:cutShots(), genres:caseGenres()});
/** 存分镜、自查分镜共用的检查结果（v2.9.8）：格式问题、和案例骨架比、花钱前关口——关口只列这次交的那几镜（列全），别的镜头只给个数。 */
function storyboardReport(next, shots, comps) {
  const order = new Map(cutShots().map((x, i) => [x.id, i])), ids = new Set(shots.map(r => r.shotId));
  const format = shots.map(r => [r.shotId, rowProblems(r, {caseShots:caseShotIds(), genres:caseGenres(), order, caseComps:comps})]).filter(([, m]) => m.length).map(([id, m]) => `${id}：${m.join('、')}`);
  const check = gate(next, comps), mine = check.filter(x => ids.has(String(x).split('：')[0])), others = check.filter(x => !ids.has(String(x).split('：')[0]));
  // 和所引案例那一镜的骨架比：保留了的、改了写了原因的
  const skel = shots.filter(r => r.plan).map(r => { const ref = String(r.caseShot || '').split(/[,，、\s]+/u)[0], cc = comps.get(ref); return {id:r.shotId, ref, diff:cc ? skeletonDiff(r.plan, cc) : null, dir:cc ? skeletonDirection(r.plan, cc) : null, why:String(r.plan.skeletonWhy || '').trim()}; }).filter(x => x.diff);
  return {format, mine, others:others.length, skel, tips:hints(next)};
}
const str = {type:'string'};
const PARAGRAPH = {type:'object', properties:{no:{type:'integer', description:'段号，从 1 连续'}, role:{type:'string', description:'结构角色（比如痛点放大）'}, mainIdea:{type:'string', description:'一句话主旨（观众视角）'}, caseParagraphs:{type:'array', items:str, description:'对应的案例段（案例的段落号）'}, facts:{type:'array', items:str, description:'产品事实编号（F1…），每条只分给一段'},
  script:{type:'string', description:'给脚本的一句方向'}, visuals:{type:'string', description:'给分镜画面的一句方向：以什么题材和手法为主、节奏'}, packaging:{type:'string', description:'给包装的一句方向：轻重、贴纸放在哪类地方、什么情绪'},
  visualMix:{type:'array', description:'这段的画面题材组合：几类画面各占多少时长（share 0–1，合计约 1），照案例对应段的题材组成（叫法同案例拆解），偏了在 deviation 写原因',
    items:{type:'object', properties:{genre:{type:'string'}, share:{type:'number'}}, required:['genre', 'share']}},
  compositionDirection:{type:'string', description:'合成方向：底用什么、换底多快、表情包和大字多密，照案例对应段的合成统计，偏了写原因'},
  deviation:{type:'string', description:'和案例对应段做法不一样的地方和原因；一样就不写'}, note:str}, required:['no', 'role', 'mainIdea', 'caseParagraphs', 'visualMix', 'compositionDirection', 'script', 'visuals', 'packaging']};

const FILM_SCHEMA = {type:'object', properties:{creativeStrategy:{type:'string', description:'全片创意策略：一句话打法＋几句综合结论'}, script:{...itemSchema('script'), description:`脚本总纲，四项合计不超过 ${LIMITS.script} 字`}, pictureAndStoryboard:{...itemSchema('pictureAndStoryboard'), description:`分镜与画面总纲，五项合计不超过 ${LIMITS.pictureAndStoryboard} 字，走法每组不超过 ${GROUP_MAX} 字、各组按顺序盖满全部段`}, packaging:{type:'string', description:`包装总纲，只写方向，不超过 ${LIMITS.packaging} 字`}, music:{type:'string', description:'配乐'}, truthRules:{type:'array', items:str, description:'真实性底线，精简几条'}, recurring:{type:'array', items:str, description:'跨段反复出现的人物和场景，每个一句：谁或哪里、长什么样；分镜画师写生成提示词都照这个写，全片才一致。没有就不写'}, deviation:{type:'string', description:'和案例不一样的地方和原因'}}, required:['creativeStrategy', 'script', 'pictureAndStoryboard', 'packaging', 'truthRules']};
const docsDir = () => stateFile('docs');
const safe = name => { const n = String(name || '').trim(); if (!/^[\p{L}\p{N}_\-.]{1,60}$/u.test(n)) throw new Error('名字只用中英文、数字、-、_、.，不超过 60 字'); return n.replace(/\.md$/u, ''); };

// v3.0（D9）：存分镜前试算，数归代码：这次给的几镜所在段，各题材的秒数和占比（每镜一个主画面、按整镜秒数，和全片画面占比表同一个数法）、和总纲这段 visualMix 差多少、平均每镜几层画面。
const PICTURE_KINDS = new Set(['视频', '图片', '纯色底']);
function storyboardNumbers(rows) {
  const shots = readState('shots.json')?.shots || [], outline = currentOutline(), old = readJson(stateFile(STORYBOARD_FILE), {shots:{}});
  const byId = {...old.shots, ...Object.fromEntries(rows.map(r => [r.shotId, r]))}, paras = [...new Set(rows.map(r => shots.find(s => s.id === r.shotId)?.paragraph).filter(p => p != null))].sort((a, b) => a - b);
  const pct = v => Math.round(v * 100);
  return paras.map(no => {
    const own = shots.filter(s => Number(s.paragraph) === Number(no)), a = actualMix(own, id => byId[id]), got = a.每段[Number(no)] || {}, sec = a.每段秒数[Number(no)] || 0;
    const want = Object.fromEntries(((outline?.paragraphs || []).find(p => Number(p.no) === Number(no))?.visualMix || []).map(m => [m.genre, Number(m.share) || 0]));
    const keys = [...new Set([...Object.keys(got), ...Object.keys(want)])], drawn = own.filter(s => byId[s.id]);
    const layers = drawn.map(s => (planOf(byId[s.id])?.elements || []).filter(e => PICTURE_KINDS.has(e?.kind)).length);
    return {段:no, 镜头:`${drawn.length}/${own.length} 镜有分镜`, 秒:+sec.toFixed(1),
      题材:keys.map(k => ({题材:k, 秒:+((got[k] || 0) * sec).toFixed(1), 占比:`${pct(got[k] || 0)}%`, 总纲这段:`${pct(want[k] || 0)}%`, 差:`${(got[k] || 0) >= (want[k] || 0) ? '+' : ''}${pct((got[k] || 0) - (want[k] || 0))} 个点`})),
      平均每镜几层画面:layers.length ? +(layers.reduce((x, y) => x + y, 0) / layers.length).toFixed(1) : null, ...(a.missing.length ? {还没写底题材的镜头:a.missing} : {})};
  });
}
// v3.0（D21）：交付草稿由代码拼：每一步交了什么、每轮差距和改了什么、还剩的差距来自自评记录；成片版本、真实来源的镜头来自本片状态。导演只写总结、没做完的、环境缺什么，核对真实来源。
function deliveryDraft(steps) {
  const reviews = (() => { const f = stateFile('self-reviews.jsonl'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []; })();
  const outline = currentOutline(), script = readState('script.json'), voice = readState('voice.json'), sb = readJson(stateFile(STORYBOARD_FILE), {shots:{}}), cut = readState('shots.json')?.shots || [], film = readState('film.json')?.versions?.at(-1);
  const vis = id => readState(`visuals/${id}.json`), kinds = {};
  for (const s of cut) { const v = vis(s.id); if (v) kinds[v.kind] = (kinds[v.kind] || 0) + 1; }
  const packed = cut.filter(s => readState(`packaging/${s.id}.json`)).length;
  const product = {0:outline ? `总纲第 ${outline.version} 版（${outline.paragraphs?.length || 0} 段）` : '没有总纲', 1:script ? `脚本第 ${script.version} 版${voice ? `，配音 ${voice.durationSeconds} 秒` : ''}` : '没有脚本',
    2:`切镜 ${cut.length} 镜，分镜第 ${sb.version || 0} 版（${Object.keys(sb.shots || {}).length} 镜有合成方案）`, 3:`${Object.values(kinds).reduce((x, y) => x + y, 0)}/${cut.length} 镜有画面（${Object.entries(kinds).map(([k, n]) => `${{footage:'素材', generated:'生成视频', image:'生图', color:'纯色底', card:'制卡'}[k] || k} ${n}`).join('、') || '无'}）`,
    4:`${packed}/${cut.length} 镜定了包装`, 5:film ? `成片 ${film.version}（${film.seconds} 秒）：${film.file}` : '还没合成'};
  const stepRows = steps.map(step => { const mine = reviews.filter(r => Number(r.step) === step && (r.agent === '导演' || !r.agent));
    const last = mine.at(-1); return {step, product:product[step] || '', rounds:mine.map(r => ({round:Number(r.round) || 0, gaps:(r.gaps || []).map(g => (typeof g === 'string' ? g : [g.shot, g.caseShot, g.gap].filter(Boolean).join('｜'))), changed:(r.changed || []).map(String)})), remainingGaps:(last?.remaining || []).map(String)}; });
  const real = Object.entries(sb.shots || {}).filter(([, r]) => String(r?.realSource || '').trim()).map(([id, r]) => { const v = vis(id); return {what:`${id}：${r.realSource}`, how:v ? `${{footage:'客户素材', generated:'生成视频', image:'生图', color:'纯色底', card:'制卡'}[v.kind] || v.kind}${v.name ? ` ${v.name}` : ''}${v.clipId ? `（${v.clipId}）` : ''}` : '还没有画面', checked:'（你核对后写）'}; });
  return {summary:'（你写：一段话总结这条片子怎么做的、和案例像在哪、取舍）', steps:stepRows, ...(steps.includes(4) || steps.includes(5) ? {filmVersion:film?.version || '（还没合成）'} : {}), ...(steps.includes(5) ? {realContent:real} : {}), unfinished:['（你写：没做完的，没有就留空数组）'], notes:['（你写：环境里缺什么、在哪一步、怎么凑合的；没有就留空数组）']};
}
// v3.0（D1）：总纲“画面组合”那一行由代码按各段 visualMix × 每段秒数（计划秒数，没有就用案例对应段秒数）算好填上，和各段对得上；导演只定各段的比例。
function fillMix(outline) {
  const pas = outline?.film?.pictureAndStoryboard;
  if (!pas || typeof pas !== 'object' || Array.isArray(pas)) return null;
  const mix = Object.entries(weightedMix(outline.paragraphs || [], paragraphWeight)).sort((a, b) => b[1] - a[1]);
  if (!mix.length) return null;
  const line = mix.map(([k, v]) => `${k} ${Math.round(v * 100)}%`).join(' / '), before = typeof pas.mix === 'string' ? pas.mix : '';
  pas.mix = line;
  return before && before !== line ? `画面组合那行代码按各段 visualMix 和秒数算好填上：${line}（原来写的「${before}」）` : `画面组合那行代码按各段 visualMix 和秒数算好填上：${line}`;
}
export const TOOLS = [
  {name:'save_doc', description:'存一份文档（同名覆盖、之前的留着），存在本片 state/docs/，之后直接读那个文件。',
    inputSchema:{type:'object', properties:{name:{type:'string', description:'如 script-alt、notes'}, content:{type:'string'}, note:{type:'string', description:'这一版改了什么'}}, required:['name', 'content']},
    run: ({name, content, note = ''}) => {
      const n = safe(name), file = path.join(docsDir(), `${n}.md`);
      fs.mkdirSync(path.join(docsDir(), 'versions'), {recursive:true});
      const old = fs.existsSync(file);
      if (old) fs.copyFileSync(file, path.join(docsDir(), 'versions', `${n}.${Date.now()}.md`));
      fs.writeFileSync(file, content);
      appendLog('docs.jsonl', {name:n, chars:content.length, note, replaced:old});
      return `已存 ${n}（${content.length} 字${old ? '，之前的版本已留' : ''}）`;
    }},
  {name:'read_doc', description:'读一份存过的文档。', inputSchema:{type:'object', properties:{name:{type:'string'}}, required:['name']},
    run: ({name}) => { const file = path.join(docsDir(), `${safe(name)}.md`); if (!fs.existsSync(file)) throw new Error(`没有 ${name}，有：${fs.existsSync(docsDir()) ? fs.readdirSync(docsDir()).filter(f => f.endsWith('.md')).join('、') : '（空）'}`); return fs.readFileSync(file, 'utf8'); }},
  {name:'list_docs', description:'列出存过的文档。', inputSchema:{type:'object', properties:{}},
    run: () => fs.existsSync(docsDir()) ? fs.readdirSync(docsDir()).filter(f => f.endsWith('.md')).map(f => ({name:f.replace(/\.md$/u, ''), chars:fs.readFileSync(path.join(docsDir(), f), 'utf8').length})) : []},
  {name:'save_outline', description:`存总纲（每存一次升一版，改版写 why）。内容长（参数超过约 3000 字）就分块存：part="film" 存全片方向（可分几次）、part="paragraphs" 存几段（第一次写 total_paragraphs）；短的整份一次给 outline。齐了代码整份检查、存成新版本，已有总纲时只交改的那块。代码查：段号连续、案例段存在、事实编号在资料里，脚本总纲 ≤${LIMITS.script} 字、分镜与画面总纲 ≤${LIMITS.pictureAndStoryboard} 字、包装总纲 ≤${LIMITS.packaging} 字；画面组合那行代码算好填上；返回过期清单。`,
    inputSchema:{type:'object', properties:{part:{type:'string', enum:['film', 'paragraphs'], description:'分块存（内容长时用）：film 存全片方向（给 film）；paragraphs 存几段（给 paragraphs，第一次写 total_paragraphs）。不给 part 就整份给 outline'},
      film:{...FILM_SCHEMA, description:'part=film 时给：全片按块写'}, paragraphs:{type:'array', items:PARAGRAPH, description:'part=paragraphs 时给：这次存的几段（按 no 段号；已存过的同号段会被换掉）'},
      total_paragraphs:{type:'integer', description:'全片一共几段（part=paragraphs 第一次存时写；改段数时再写）'},
      outline:{type:'object', description:'整份一次给：{film, paragraphs}，两块的字段同 film、paragraphs 参数。内容长（参数超过约 3000 字）就改用 part 分块存'}, why:{type:'string', description:'第一版写“初稿”；改版写为什么改、改了哪几段'}}, required:['why']},
    run: ({outline = null, part = null, film = null, paragraphs = null, total_paragraphs = null, why}) => {
      const checks = {factIds:productFacts(), caseParagraphIds:new Set((caseValue()?.caseCard?.paragraphs || []).map(p => p.id))};
      if (!part && !outline) throw new Error('总纲没存：要么分块给（part="film" 带 film；part="paragraphs" 带这次的几段 paragraphs，第一次写 total_paragraphs），要么整份给 outline（{film, paragraphs}）');
      // v2.9.51 分块存：每块先单独查，齐了再整份查；不过就退回，说清改哪块
      if (part) {
        // 全片方向可以分几次给（每次一两块）：这次给的块先查字数和项，还差哪几块不算错，齐了再整份查
        if (part === 'film') { const fp = filmProblems(film).filter(x => !/^全片少了/u.test(x) && !/^film 要写/u.test(x)); if (fp.length) throw new Error(`全片方向没存：\n- ${fp.join('\n- ')}`); }
        if (part === 'paragraphs') { const pp = (Array.isArray(paragraphs) ? paragraphs : []).flatMap(p => paragraphProblems(p, checks)); if (pp.length) throw new Error(`这几段没存：\n- ${pp.join('\n- ')}`); }
        const r = addPart({part, film, paragraphs, total_paragraphs, why});
        if (!r.complete) { saveDraft(r.draft); return {草稿:draftStatus(r.draft), 下一步:'接着用 part 存还差的那块；全片方向和每一段都齐了，代码整份检查、存成新版本'}; }
        fillMix(r.outline);
        const all = [...filmProblems(r.outline.film, r.outline.paragraphs), ...outlineProblems(r.outline, checks)];
        if (all.length) { saveDraft(r.draft); throw new Error(`总纲草稿拼齐了，但整份检查没过（草稿留着，改哪块就重存哪块：part=film，或 part=paragraphs 只给要改的那几段）：\n- ${all.join('\n- ')}`); }
        outline = r.outline; why = [...new Set((r.draft.whys || []).filter(Boolean))].join('；') || why;
      }
      const mixNote = outline ? fillMix(outline) : null;
      const problems = [...filmProblems(outline?.film, outline?.paragraphs), ...outlineProblems(outline, checks)];
      if (problems.length) throw new Error(`总纲没存：\n- ${problems.join('\n- ')}`);
      const next = writeOutlineVersion({film:outline.film, paragraphs:outline.paragraphs, why, by:process.env.AGENT_NAME || 'main'});
      clearDraft();
      const stale = staleProducts();
      const hints = [...filmHints(next.film), ...outlineMixHints(next.film, next.paragraphs, paragraphWeight)];
      return {已存:`总纲第 ${next.version} 版（${next.paragraphs.length} 段）`, ...(mixNote ? {画面组合:mixNote} : {}), 过期的下游产物:stale.length ? stale : '没有', ...(hints.length ? {提示_不拦:hints} : {})};
    }},
  {name:'read_outline', description:'读总纲：现在这一版（或指定版本）、每一版改了什么，以及依据之前版本、所在段又改过的下游产物（过期清单，只重做这些）。只要某几段就给 paragraphs。',
    inputSchema:{type:'object', properties:{version:{type:'integer'}, paragraphs:{type:'array', items:{type:'integer'}}}},
    run: ({version = null, paragraphs = null}) => {
      const now = currentOutline();
      if (!now) return `还没有总纲（第 0 步用 workspace.save_outline 存，总纲大就分块存）${readDraft() ? `；${draftStatus()}` : ''}`;
      const o = version && version !== now.version ? readJson(stateFile('docs', 'versions', `outline.v${version}.json`)) : now;
      if (!o) throw new Error(`没有第 ${version} 版`);
      const history = fs.existsSync(stateFile('outline.jsonl')) ? fs.readFileSync(stateFile('outline.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).map(e => ({版本:e.version, 时间:e.at, 原因:e.why})) : [];
      return {版本:o.version, 现在是第几版:now.version, 全片总纲:Object.fromEntries(ourOutlineBlocks(o.film).map(r => [r.块, r.内容])), paragraphs:paragraphs ? o.paragraphs.filter(p => paragraphs.includes(Number(p.no))) : o.paragraphs, 改版记录:history, 过期的下游产物:staleProducts()};
    }},
  {name:'save_storyboard', description:'存分镜：每镜的镜头合成方案，生成画面前代码按它卡关口。按镜合并（给哪几镜就更新哪几镜，其余保留，之前的版本留着，每镜记下依据的总纲版本）；存前代码查格式、字数和关口，过不了就退回并写明原因；和所引案例那一镜骨架不一样的写 plan.skeletonWhy，代码会算差别、查写没写。不写具体的字、样式、精确时间（第 4 步定）。',
    inputSchema:{type:'object', properties:{shots:{type:'array', items:{type:'object', properties:{shotId:{type:'string', description:'镜头编号（shot_001…）'}, text:{type:'string', description:'这一镜的口播'}, audienceGets:{type:'string', description:limitNote('audienceGets')}, caseShot:{type:'string', description:'参考的案例镜头 id，几镜用逗号分开（先看过拆解和截图）'},
      plan:{type:'object', properties:{effect:{type:'string', description:`本片这一镜要达成的效果——${limitNote('effect')}`}, device:{type:'string', enum:DEVICES, description:'看懂的那一招'},
        deviceWhy:{type:'string', description:`和案例那一镜的那一招不一样时写为什么——${limitNote('deviceWhy')}`}, skeletonWhy:{type:'string', description:`和所引案例那一镜的骨架（元素种类和层、几个底、有没有大字和表情包、谁是主体）不一样时写为什么——${limitNote('skeletonWhy')}`}, weight:{type:'string', enum:Object.keys(WEIGHTS), description:'意思主要靠什么讲：visual 画面 / shared 画面和包装 / packaging 包装'},
        elements:{type:'array', items:ELEMENT_SCHEMA, description:'元素列表（画面原子：视频、图片、纯色底；包装原子：大字、表情包）。一镜里画面先后换，就按出现时间列几个底：第一个一开始就在，后面的写 at，同一时刻只有一个底'}, why:{type:'string', description:`为什么这样合成——${limitNote('why')}`}}, required:['effect', 'device', 'weight', 'elements', 'why']},
      realSource:{type:'string', description:`需要真实来源时的要求；不需要就不写——${limitNote('realSource')}`}, note:{type:'string', description:limitNote('note')}},
      required:['shotId', 'text', 'audienceGets', 'caseShot', 'plan']}}, note:{type:'string', description:'这一版改了什么'},
      dry_run:{type:'boolean', description:'true：只查不存：列出存稿会退回的问题，再给这几镜所在段的题材秒数和占比、和 visualMix 差多少、平均每镜几层画面'}}, required:['shots']},
    // 几个分镜画师会同时存（各自一个进程）：读、合并、写要在锁里做，否则后存的会把先存的那几镜盖掉
    run: async ({shots, note = '', dry_run = false}) => {
      if (dry_run) { const check = await TOOLS.find(t => t.name === 'check_storyboard').run({shots}); return {检查:check, 这几段的数:storyboardNumbers(shots || []), 说明:'只查不存；数是参照，偏了改几镜还是写原因自己定'}; }
      const comps = await caseComps(); return withLock('storyboard', async () => {
      const file = stateFile(STORYBOARD_FILE), old = readJson(file, {version:0, shots:{}});
      if (old.version) { fs.mkdirSync(path.join(path.dirname(file), 'versions'), {recursive:true}); fs.copyFileSync(file, path.join(path.dirname(file), 'versions', `storyboard.v${old.version}.json`)); }
      const next = {version:old.version + 1, at:new Date().toISOString(), note, shots:{...old.shots}}, ov = outlineVersion();
      for (const row of shots) next.shots[row.shotId] = {...row, outlineVersion:ov, savedBy:process.env.AGENT_NAME || 'main', savedAt:next.at};
      writeJson(file, next);
      appendLog('docs.jsonl', {name:'storyboard', version:next.version, shots:shots.map(r => r.shotId), note});
      const {format, mine, others, skel, tips} = storyboardReport(next, shots, comps), check = mine;
      // v2.9.38：过了格式检查和花钱前关口的几镜，画师写了 origin=生成 的视频记进待交清单，导演那边的生成工具服务会直接交
      const bad = new Set([...format, ...mine].map(x => String(x).split('：')[0]));
      const auto = queueAutoGenerate({storyboard:next, shotIds:shots.map(r => r.shotId).filter(id => !bad.has(id)), by:process.env.AGENT_NAME || 'main'});
      // v3.0（D13）：过了关的几镜里第一个底是纯色底、还没有画面的，代码照分镜落上
      const colors = [];
      for (const c of colorBases(next, shots.map(r => r.shotId).filter(id => !bad.has(id)))) {
        try { await callTool('footage', 'use_color', {shot_id:c.shotId, color:c.color, why:c.why}); colors.push(`${c.shotId} ${c.color}`); } catch (error) { colors.push(`${c.shotId} 没落上：${error.message}`); }
      }
      return {已存:`分镜第 ${next.version} 版（这次更新 ${shots.length} 镜，共 ${Object.keys(next.shots).length} 镜，依据总纲第 ${ov || '—'} 版）`, ...(format.length ? {这次存的格式问题:format} : {}),
        ...(skel.length ? {和案例骨架比:{保留了骨架:skel.filter(x => !x.diff.length).map(x => `${x.id}（${x.ref}）`), 改了骨架:skel.filter(x => x.diff.length).map(x => `${x.id}（${x.ref}，${x.dir}）：${x.diff.join('；')}${x.why ? `｜原因：${x.why}` : '｜还没写原因'}`), 往少改的:skel.filter(x => x.dir === '往少改').length, 说明:'改骨架只为本片内容放不进案例那个元素；往少改的逐镜看一遍：是放不进，还是嫌密'}} : {}),
        花钱前关口:check.length ? {这次存的几镜还不能生成:check, 共:check.length} : '这次存的几镜链和合成方案都齐了',
        ...(colors.length ? {自动落的纯色底:colors} : {}),
        ...(auto.记了.length || auto.没记.length ? {自动交生成:{...(auto.记了.length ? {已记下马上交:auto.记了} : {}), ...(auto.没记.length ? {没交:auto.没记} : {})}} : {}), ...(others ? {别的镜头还差:`${others} 镜（不是这次存的；全片看 read_storyboard）`} : {}), ...(tips.length ? {提示_不拦:tips} : {})};
    }); }},
  {name:'check_storyboard', description:'存分镜之前先自查（不存）：shots 和 save_storyboard 一样给；代码按存分镜时同一套检查（格式、和案例骨架比、花钱前关口）只查这几镜，问题一次列全。都过了再用 save_storyboard 存，一次存好。',
    inputSchema:{type:'object', properties:{shots:{type:'array', items:{type:'object', description:'一镜的分镜，字段和 save_storyboard 的一样'}}}, required:['shots']},
    run: async ({shots}) => {
      if (!Array.isArray(shots) || !shots.length) throw new Error('shots 是空的：一项一镜，字段和 save_storyboard 一样');
      const comps = await caseComps(), old = readJson(stateFile(STORYBOARD_FILE), {version:0, shots:{}}), next = {version:old.version + 1, shots:{...old.shots}};
      for (const row of shots) next.shots[row.shotId] = {...row};
      const {format, mine, skel} = storyboardReport(next, shots, comps), changed = skel.filter(x => x.diff.length && !x.why);
      const all = [...format, ...mine.filter(x => !format.some(y => y.split('：')[0] === String(x).split('：')[0])), ...changed.map(x => `${x.id}：改了案例 ${x.ref} 的骨架（${x.diff.join('；')}），在 plan.skeletonWhy 写一句原因`)];
      return all.length ? {还差:all, 共:all.length, 说明:'改完再查一次，都过了再存'} : `这 ${shots.length} 镜都过了，可以用 save_storyboard 存`;
    }},
  {name:'read_storyboard', description:'读现在的分镜（按镜）：离“可以生成”还差什么，以及不拦的提示。', inputSchema:{type:'object', properties:{shot_ids:{type:'array', items:{type:'string'}}}},
    run: async ({shot_ids = null}) => {
      const sb = readJson(stateFile(STORYBOARD_FILE), {version:0, shots:{}});
      return {版本:sb.version, 镜头:shot_ids ? shot_ids.map(id => sb.shots[id] || `${id}：没有`) : sb.shots, 还差:gate(sb, await caseComps()), 提示_不拦:hints(sb)};
    }},
  {name:'log_decision', description:'记一个关键决定：哪一步、决定什么事、选了什么、还考虑过哪几种、为什么选这个、主要是哪个制约起了作用（硬约束由工具卡，软约束自己取舍：表达、美感和 PPT 感、像不像案例、做不做得出来、花钱、风险、前后一致、有没有素材）。分镜里每镜的 mapping.why 已经算留痕，这里记跨镜头、跨段的决定。',
    inputSchema:{type:'object', properties:{step:{type:'integer'}, what:str, chosen:str, considered:{type:'array', items:str}, why:str, constraint:{type:'string', description:'主要是哪个制约起了作用'}}, required:['step', 'what', 'chosen', 'why']},
    run: ({step, what, chosen, considered = [], why, constraint = ''}) => { appendLog('decisions.jsonl', {step, what, chosen, considered, why, constraint}); return `已记第 ${step} 步的决定：${what}`; }},
  {name:'delivery_check', description:'交付前自查（编排器交付时也按这个查）：这次任务范围内每一步，最后一版产物之后有没有一轮对照自评——调过本步的对照工具（总纲 compare_outline、脚本 compare_script、分镜 compare_storyboard、画面 compare_shot、包装 compare_packaging（最后一次存包装之后）、成片 compare_film；任务里有第 3 步和第 5 步时，第 3 步收尾的全片画面对照和 look.look（source=blind） 改在第 5 步最后一次合成之后查），并在那之后用 record_review 记了差距清单。对照自评不受独立审片开关影响。',
    inputSchema:{type:'object', properties:{}},
    run: () => { const [a, b] = Array.isArray(task().steps) ? task().steps : [0, 5]; const steps = Array.from({length:b - a + 1}, (_, i) => a + i); const gaps = deliveryGaps(steps);
      return {...(gaps.length ? {还不能交付:gaps} : {可以交付:`第 ${a}–${b} 步最后一版之后都有对照自评`}), 交付草稿:deliveryDraft(steps), 草稿怎么用:'各步的产物、每轮差距和改了什么、还剩的差距、成片版本、真实来源的镜头，代码从记录里拼好了，照这个交；summary、unfinished、notes 你写，realContent 每条的 checked 你核对后写（核对过没有、怎么核的）'}; }},
  {name:'record_review', description:'记一轮对照自评（不受独立审片开关影响）：哪一步、第几轮（每步最多 3 轮）、差距清单（每条写哪一镜或哪一段、和案例哪一镜或哪一段比、差在哪）、这一轮改了什么；第 1 步起还要写 outline_check：做出来的和总纲对应那块的方向对得上吗，没对上的写原因或回去改（代码只查写没写，不判对错）。只列具体差距，不打分。报告里的“每轮差距清单”就从这里来。',
    inputSchema:{type:'object', properties:{step:{type:'integer', description:'第几步（0–5）'}, round:{type:'integer', description:'这一步的第几轮，从 1 起'}, outline_check:{type:'string', description:'第 1 步起必写：做出来的和总纲对应那块（加全片创意策略）方向对得上吗；没对上写原因或写回去改了什么'}, gaps:{type:'array', items:{type:'object', properties:{shot:{type:'string', description:'本片哪一镜或哪一段（如 shot_012、第 3 段）'}, caseShot:{type:'string', description:'和案例哪一镜或哪一段比'}, gap:{type:'string', description:'差在哪'}}, required:['gap']}}, changed:{type:'array', items:str, description:'这一轮改了什么（只改差的）；第一轮还没改就留空'}, remaining:{type:'array', items:str, description:'看过、决定不改或改不了的差距和原因'},
      round_name:{type:'string', description:'轮名，如 2-分镜：收工时顺带记一轮，连同 thinking、decisions、next'}, thinking:{type:'string', description:'和 round_name 一起给：这一轮想了什么'}, decisions:{type:'array', items:str, description:'和 round_name 一起给：决定了什么'}, next:{type:'string', description:'和 round_name 一起给：下一步做什么'}}, required:['step', 'round', 'gaps']},
    run: ({step, round, gaps, changed = [], remaining = [], outline_check = '', round_name = '', thinking = '', decisions = [], next = ''}) => {
      if (Number(step) >= 1 && !String(outline_check || '').trim()) throw new Error('第 1 步起要写 outline_check：这一步做出来的和总纲对应那块的方向对得上吗，没对上的写原因或者写回去改了什么（代码只查写没写）');
      appendLog('self-reviews.jsonl', {step, round, gaps, changed, remaining, ...(outline_check ? {outlineCheck:outline_check} : {})});
      // v3.0（D22）：收工的自评顺带记一轮（和 log_round 同一份 rounds.jsonl，同一个格式）
      if (String(round_name || '').trim()) appendLog('rounds.jsonl', {round:String(round_name).trim(), thinking:String(thinking || outline_check || '').trim(), decisions, next});
      return `已记第 ${step} 步第 ${round} 轮：差距 ${gaps.length} 条、改了 ${changed.length} 处${round >= 3 ? '。已经第 3 轮了：还差的写进交付的 remainingGaps，不再继续改' : ''}`;
    }},
  {name:'record_case_study', description:'记一条自拆：觉得案例库的拆解不够或不准、自己回原片拆了，就按固定格式记一笔，存进本片工作区。交付时编排器会自动汇总“这次自己拆了什么”，不用另写；以后定期汇总，人确认后才补进案例库。每条：案例、段、拆的维度、结论、依据（看了哪几张截图或哪个片段）、和案例库现有拆解的关系（补充 / 不一致 / 库里没有），不一致时写库里原来怎么说。',
    inputSchema:{type:'object', properties:{case_id:{type:'string', description:'案例编号，不给就是当前主案例'}, paragraph:{type:'string', description:'案例的段号；说的是全片就写“全片”'}, dimension:{type:'string', enum:DIMENSIONS},
      conclusion:{type:'string', description:'拆出来的结论，一两句'}, basis:{type:'string', description:'依据：看了哪几张截图（镜头号）或哪个片段（几秒到几秒）、读了哪段口播'},
      relation:{type:'string', enum:RELATIONS, description:'和案例库现有拆解的关系'}, library_says:{type:'string', description:'不一致时，库里原来怎么写的'}, step:{type:'integer', description:'在第几步拆的'}},
      required:['paragraph', 'dimension', 'conclusion', 'basis', 'relation']},
    run: ({case_id = null, paragraph, dimension, conclusion, basis, relation, library_says = '', step = null}) => {
      const caseId = case_id || task().caseId, entry = (env().cases || {})[caseId];
      if (!entry) throw new Error(`没有登记案例 ${caseId}`);
      const paras = (readJson(path.join(resolveFromRoot(entry.dir), 'case.json'))?.caseCard?.paragraphs || []).map(p => p.id);
      if (paragraph !== '全片' && !paras.includes(paragraph)) throw new Error(`案例 ${caseId} 没有段 ${paragraph}（有：${paras.join('、')}，说全片写“全片”）`);
      if (!String(conclusion).trim() || !String(basis).trim()) throw new Error('结论和依据都要写：依据写看了哪几张截图或哪个片段');
      if (relation === '不一致' && !String(library_says).trim()) throw new Error('关系是“不一致”时，library_says 写库里原来怎么说');
      appendLog(CASE_STUDY_FILE, {caseId, paragraph, dimension, conclusion, basis, relation, ...(library_says ? {librarySays:library_says} : {}), ...(step != null ? {step} : {})});
      const viewed = fs.existsSync(stateFile(VIEWED_FILE)) && fs.readFileSync(stateFile(VIEWED_FILE), 'utf8').split('\n').filter(Boolean).some(l => { try { const e = JSON.parse(l); return e.caseId === caseId && /case_frames|case_clip|case_transcript/u.test(e.via || ''); } catch { return false; } });
      const n = readCaseStudies(path.dirname(stateFile(CASE_STUDY_FILE))).length;
      return `已记自拆第 ${n} 条：${caseId} ${paragraph}｜${dimension}｜${relation}${viewed ? '' : '。提示（不拦）：运行记录里还没有回原片看这条案例的记录（case_frames / case_clip / case_transcript），依据要来自原片'}`;
    }},
  // v3.2：写手用到的公开知识和出处。每条进 state/public-knowledge.jsonl（同一条知识再记就换掉），再整份写成本片文档 state/docs/公开知识.md，分镜、包装、审片直接读那份，全片只有这一个出处
  {name:'record_knowledge', description:'记写手用到的公开知识和出处（原理、成分、通用知识这类；关于本品的说法不记，那些只认产品资料）。代码存成本片文档「公开知识」，分镜、包装、审片要用就读那份。同一条知识再记就换掉。',
    inputSchema:{type:'object', properties:{items:{type:'array', description:'用到的公开知识，一条一项', items:{type:'object', properties:{knowledge:{type:'string', description:'这条公开知识，一句'}, paragraph:{type:'integer', description:'用在第几段'}, source:{type:'string', description:'出处：网页标题和网址；常识写“常识”'}}, required:['knowledge', 'source']}}}, required:['items']},
    run: ({items}) => {
      const list = (Array.isArray(items) ? items : []).map(i => ({knowledge:String(i?.knowledge || '').trim(), paragraph:Number.isFinite(Number(i?.paragraph)) && i?.paragraph != null ? Number(i.paragraph) : null, source:String(i?.source || '').trim()}));
      if (!list.length) throw new Error('items 是空的：一条公开知识一项，写 knowledge 和 source');
      // 11/26：出处没写不退回，记成“没写出处”照存；只有 knowledge 本身是空的才算调用写错
      const bad = list.filter(i => !i.knowledge);
      if (bad.length) throw new Error(`有 ${bad.length} 条没写 knowledge（这条知识）`);
      for (const i of list) if (!i.source) i.source = '没写出处';
      const file = stateFile('public-knowledge.jsonl'), old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
      const at = new Date().toISOString(), by = process.env.AGENT_NAME || 'main', fresh = new Set(list.map(i => i.knowledge));
      const all = [...old.filter(o => !fresh.has(o.knowledge)), ...list.map(i => ({...i, by, at}))];
      fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, all.map(e => JSON.stringify(e)).join('\n') + '\n');
      fs.mkdirSync(docsDir(), {recursive:true});
      fs.writeFileSync(path.join(docsDir(), '公开知识.md'), `# 公开知识\n\n写手用到的公开知识和出处，全片照这一份用；关于本品的说法只认产品资料。\n\n${all.map(e => `- ${e.paragraph != null ? `第 ${e.paragraph} 段：` : ''}${e.knowledge}（出处：${e.source}）`).join('\n')}\n`);
      appendLog('docs.jsonl', {name:'公开知识', items:list.length, total:all.length});
      return `已记 ${list.length} 条公开知识（本片文档「公开知识」现有 ${all.length} 条）`;
    }},
  {name:'log_round', description:'记一轮：这一轮想了什么、决定了什么、为什么、下一步做什么。每完成一步（总纲、脚本、分镜、画面、包装、合成）都记一次，报告里的“每一轮的思路”就从这里来。',
    inputSchema:{type:'object', properties:{round:{type:'string', description:'如 1-蓝图、3-出画面、5-审片后修改'}, thinking:{type:'string'}, decisions:{type:'array', items:{type:'string'}}, next:{type:'string'}}, required:['round', 'thinking']},
    run: ({round, thinking, decisions = [], next = ''}) => { appendLog('rounds.jsonl', {round, thinking, decisions, next}); return `已记第「${round}」轮`; }},
  // v3.1：看本片稿子和念法（1237 导演没有读稿的读法，借 cut_shots 的报错看配音稿）。切镜要和“念法”一字不差
  {name:'read_script', description:'本片每段的稿子，和切镜要对上的念法（配音念的字）。', inputSchema:{type:'object', properties:{}},
    run: () => {
      const s = readState('script.json'); if (!s?.paragraphs?.length) return '还没有脚本';
      const v = readState('voice.json'), ready = Boolean(v?.paragraphs?.length) && voiceMatchesScript();
      return {配音:ready ? '配好了：念法就是配音念的字，切镜照这个一字不差' : '配音还没好（存稿时后台在配）：念法先按稿子换算，配好后以配音为准，切镜要等配好',
        每段:s.paragraphs.map((p, i) => ({段:i + 1, 稿子:p, 念法:ready ? v.paragraphs[i] : spokenForm(p)}))};
    }},
  {name:'list_rounds', description:'看已经记过的每一轮（中途接手时先看这个）。', inputSchema:{type:'object', properties:{}},
    run: () => { const file = stateFile('rounds.jsonl'); return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []; }},
];
// v3.0 工具家族：读本片的东西只挂 read，记录只挂 record；存总纲、存分镜、存文档照旧各一个
TOOLS.push(await family({name:'read', local:TOOLS, intro:'读本片现在的状态。what 选读哪样；参数说明里标了哪种读法用。', routes:{
  outline:{service:'self', tool:'read_outline', say:'总纲某一版、改版记录和过期清单。'},
  storyboard:{service:'self', tool:'read_storyboard', say:'现在的分镜和离能生成还差什么。'},
  script:{service:'self', tool:'read_script', say:'本片每段的稿子和念法（切镜要和念法一字不差）。'},
  shots:{service:'shots', tool:'get_shots', say:'切镜、逐字时间、每段切镜参照。'},
  voice:{service:'voice', tool:'voice_status', say:'配音现状和每段时长。'},
  assembly:{service:'look', tool:'assembly_of', say:'每镜合成方案落实了几样。'},
  // v3.0.5：plan_numbers 的 paragraphs 是 [{no, caseParagraphs}]，和 outline 的 paragraphs（段号）同名不同义，给 Agent 看的叫 paragraph_plan
  numbers:{service:'planner', tool:'plan_numbers', say:'按目标秒数算每段秒数、字数、镜头数参照。', rename:{paragraph_plan:'paragraphs'}},
  quota:{service:'packaging', tool:'packaging_quota', say:'每段大字、贴纸、音效额度（按案例频率算好）。'},
  budget:{service:'ledger', tool:'budget_status', say:'生成视频花了多少、还剩多少。'},
  delivery:{service:'self', tool:'delivery_check', say:'交付自查和交付草稿。'},
  rounds:{service:'self', tool:'list_rounds', say:'记过的每一轮。'},
}}));
TOOLS.push(await family({name:'record', key:'kind', local:TOOLS, intro:'记一条记录。kind 选记哪种；参数说明里标了哪种用。', routes:{
  review:{service:'self', tool:'record_review', say:'一轮对照自评：差距清单、改了什么、和总纲对没对上。'},
  round:{service:'self', tool:'log_round', say:'一轮：想了什么、决定了什么、下一步做什么（轮名写在 round_name）。', rename:{round_name:'round'}},
  decision:{service:'self', tool:'log_decision', say:'一个跨镜头或跨段的关键决定。'},
  case_study:{service:'self', tool:'record_case_study', say:'自己回原片拆出来的一条案例结论。'},
}}));
serve({name:'workspace', tools:TOOLS});
