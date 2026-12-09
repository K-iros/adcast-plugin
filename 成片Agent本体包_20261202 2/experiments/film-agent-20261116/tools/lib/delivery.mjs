// 交付关口（代码，A 类）：任务范围内每一步，最后一版产物之后，至少有一轮调用过本步对照工具的对照自评，否则不收交付。
// “一轮”= 最后一版产物之后调过本步的对照工具（compare.*），并且在这次调用之后记了这一步的差距清单（workspace.record（kind=review））。
// 第 3 步另外要在最后一次改画面之后做过 look.look（source=blind）（只看画面能不能看懂）。
// v2.9.27：任务里有第 5 步时，第 3 步收尾的全片画面对照和盲测合进第 5 步——最后一次合成之后，全片画面对照（compare_visuals 或 compare_shot）、
//   look.look（source=blind）、成片对照（compare_film）都做过，再记第 5 步的自评；第 3 步就不单独查（检查没丢，只是换到渲染后一次做）。任务只到第 3 步的照旧在第 3 步查。
// 第 4 步（v2.8）另外要落实分镜合成方案里要包装担的大字、表情包：没放的要在 set_packaging 的 skipped 写原因，否则不收交付。
// 对照自评不受独立审片开关影响。
// v2.9.34：脚本由写手写时，第 1 步不要导演的对照自评（写手存稿时代码当场查），只看脚本过了检查、配音对上；第 0 步按导演最后一次自己存的总纲算。
import fs from 'node:fs';
import path from 'node:path';
import {stateFile, readJson, readState, FILM_DIR} from './env.mjs';
import {fulfillment} from './assembly.mjs';
import {STORYBOARD_FILE, planOf} from './storyboard.mjs';
import {scriptWriterOn} from './spoken.mjs';
import {voiceTask, voiceMatchesScript} from './voice-cache.mjs';

export const STEP_COMPARE = {0:'compare_outline', 1:'compare_script', 2:'compare_storyboard', 3:'compare_shot', 4:'compare_packaging', 5:'compare_film'};
// 第 3 步全片对照用 compare_visuals 一次看完全片也算（v2.9.13）
const ALSO = {3:['compare_visuals']};
const STEP_NAME = {0:'总纲', 1:'脚本', 2:'分镜', 3:'分镜画面', 4:'包装', 5:'成片'};
const lines = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []);
const latest = (...ats) => ats.filter(Boolean).sort().at(-1) || null;

/** 这一步最后一版产物的时间；还没有产物返回 null。 */
export function lastProductAt(step) {
  // v2.9.34：代码按脚本同步出来的总纲版本不经导演，第 0 步按导演最后一次自己存的那版算
  if (step === 0) { const o = readJson(stateFile('docs/outline.json')); return o?.directorAt || o?.at || null; }
  if (step === 1) return latest(readJson(stateFile('script.json'))?.at, readJson(stateFile('voice.json'))?.at);
  if (step === 2) return readJson(stateFile('docs/storyboard.json'))?.at ? latest(readJson(stateFile('docs/storyboard.json')).at, readJson(stateFile('shots.json'))?.at) : null;
  if (step === 3) return lines(stateFile('visuals.jsonl')).at(-1)?.at || null;
  // v2.9.23：第 4 步只看包装预览、不单独渲染（用户 11/23 定），产物是最后一次存包装；第 5 步是最后一次合成
  if (step === 4) return lines(stateFile('packaging.jsonl')).at(-1)?.at || null;
  return readJson(stateFile('film.json'))?.versions?.at(-1)?.at || null;
}

/** 合成方案里要包装担、但包装没放也没写原因的元素（每镜一条）。 */
export function packagingOpen() {
  const sb = readJson(stateFile('docs/storyboard.json'));
  return (readState('shots.json')?.shots || []).map(s => [s.id, fulfillment(s.id, {storyboard:sb}).没落实.filter(m => m.类.startsWith('包装'))]).filter(([, m]) => m.length)
    .map(([id, m]) => `${id} ${m.map(x => `${x.类.slice(3)}缺 ${x.方案 - x.实际 - (x.写了原因的 || 0)} 处（${x.缺的.join('、')}）`).join('，')}`);
}

/** 任务范围内还差哪几步的对照自评。 */
export function deliveryGaps(steps) {
  const calls = lines(path.join(FILM_DIR, 'calls.jsonl')), reviews = lines(stateFile('self-reviews.jsonl')), gaps = [];
  const mergedVisuals = steps.includes(3) && steps.includes(5);
  for (const step of steps) {
    if (step === 3 && mergedVisuals) continue;
    // v2.9.34：脚本由写手写时第 1 步不设导演审稿：写手存稿过了代码检查、配音对上现在的脚本就算完
    if (step === 1 && scriptWriterOn()) {
      const script = readState('script.json');
      if (!script) gaps.push('第 1 步：还没有脚本');
      else if (!script.checks?.passed) gaps.push('第 1 步：脚本没经过写手存稿时的代码检查（要由 script-writer 用 shots.set_script 存）');
      else if (voiceTask() && !voiceMatchesScript()) gaps.push('第 1 步：配音和现在的脚本对不上（切镜前会等后台配好；后台没在配就用 voice.synthesize 配）');
      continue;
    }
    const tool = STEP_COMPARE[step], at = lastProductAt(step);
    if (step === 4) { const open = packagingOpen(); if (open.length) gaps.push(`第 4 步：分镜合成方案要包装担的元素没放、也没在 set_packaging 的 skipped 写原因（${open.length} 镜）：${open.slice(0, 12).join('；')}`); }
    if (!at) { gaps.push(`第 ${step} 步：还没有${step === 4 ? '存过包装' : step === 5 ? '合成出成片' : STEP_NAME[step]}`); continue; }
    const call = calls.find(c => c.server === 'compare' && (c.tool === tool || (ALSO[step] || []).includes(c.tool)) && !c.error && c.at > at);
    if (!call) { gaps.push(`第 ${step} 步：最后一版${STEP_NAME[step]}（${at.slice(11, 19)}）之后没有用 compare.${tool} 对照过`); continue; }
    if (step === 5 && mergedVisuals) {
      const vis = calls.find(c => c.server === 'compare' && [STEP_COMPARE[3], ...(ALSO[3] || [])].includes(c.tool) && !c.error && c.at > at);
      const blind = calls.find(c => c.server === 'look' && c.tool === 'blind_check' && !c.error && c.at > at);
      if (!vis) gaps.push(`第 5 步：最后一次合成（${at.slice(11, 19)}）之后没有做全片画面对照（compare.compare（step=visuals），第 3 步收尾的画面自查合到这里一次做）`);
      if (!blind) gaps.push(`第 5 步：最后一次合成（${at.slice(11, 19)}）之后没有用 look.look（source=blind） 只看画面检查过（第 3 步收尾的盲测合到这里一次做）`);
      const last = [call, vis, blind].filter(Boolean).map(c => c.at).sort().at(-1);
      if (vis && blind && !reviews.some(r => Number(r.step) === 5 && r.at > last)) { gaps.push(`第 5 步：渲染后的成片对照、全片画面对照和盲测做了，但之后没有用 workspace.record（kind=review） 记这一轮的差距清单`); continue; }
    }
    if (!reviews.some(r => Number(r.step) === step && r.at > call.at)) gaps.push(`第 ${step} 步：${at.slice(11, 19)} 之后用 compare.${tool} 对照了，但之后没有用 workspace.record（kind=review） 记这一轮的差距清单`);
    // 第 3 步（v2.7）：最后一次改画面之后，还要只看画面检查一遍（look.look（source=blind）：遮字幕、不标口播，看能不能猜出这句在讲什么）
    if (step === 3 && !calls.some(c => c.server === 'look' && c.tool === 'blind_check' && !c.error && c.at > at)) gaps.push(`第 3 步：最后一次改画面（${at.slice(11, 19)}）之后没有用 look.look（source=blind） 只看画面检查过（遮掉字幕，看能不能猜出每镜在讲什么）`);
  }
  return gaps;
}

// ---- 续跑判哪步没做完（v3.0.9）：除了上面的对照自评，还按实际产物判 ----
// 起因 20261125-1237：停的时候分镜只存了 7 段里的 4 段、第 3 步画面基本没做，可第 2 步最后一版之后对照自评过、第 3 步的检查又合进了第 5 步，
// 续跑就从第 4 步接，导演开工几分钟就交付、被关口打回。判不清就从更早的那步起。
const shotsNow = () => readState('shots.json')?.shots || [];
const subagentOpen = name => { const log = lines(stateFile('subagent-calls.jsonl')), ended = new Set(log.filter(e => e.event === 'end').map(e => e.dir));
  return log.filter(e => e.event === 'start' && e.name === name && !ended.has(e.dir)).map(e => e.dir); };
const inFlight = () => Object.entries(readState('generation-jobs.json') || {}).filter(([, j]) => !j.collected && ['queued', 'running'].includes(j.status)).map(([id]) => id);

/** 第 2、3 步按产物还差什么：第 2 步每一镜都有分镜（合成方案）；第 3 步分镜要的画面（底、叠层）每镜都落了、没有在途的生成。返回“第 N 步：…”清单。 */
export function resumeGaps(steps) {
  const gaps = [], shots = shotsNow(), sb = readJson(stateFile(STORYBOARD_FILE));
  if (!shots.length) return gaps;
  if (steps.includes(2)) {
    const missing = shots.filter(s => !planOf(sb?.shots?.[s.id]));
    if (missing.length) gaps.push(`第 2 步：第 ${[...new Set(missing.map(s => s.paragraph))].join('、')} 段还有 ${missing.length} 镜没有分镜`);
  }
  if (steps.includes(3)) {
    const short = shots.filter(s => planOf(sb?.shots?.[s.id]) && fulfillment(s.id, {storyboard:sb}).没落实.some(m => m.类.startsWith('画面'))).map(s => s.id);
    if (short.length) gaps.push(`第 3 步：${short.length} 镜分镜要的画面还没落（${short.slice(0, 12).join('、')}${short.length > 12 ? ' 等' : ''}）`);
    const flying = inFlight();
    if (flying.length) gaps.push(`第 3 步：还有 ${flying.length} 条生成在途（${flying.join('、')}）`);
  }
  return gaps;
}

/** 续跑从哪步接：交付关口的对照自评 + 按产物判（resumeGaps），取最早没做完的一步；都做完返回 null。 */
export function firstOpenStep(steps) {
  const open = new Set([...deliveryGaps(steps), ...resumeGaps(steps)].map(g => Number(g.match(/^第 (\d+) 步/u)?.[1])).filter(Number.isFinite));
  return steps.find(s => open.has(s)) ?? null;
}

/** 续跑时交代给导演的现状（代码按产物列，接着做的步骤里有第 2、3 步时才给）：哪几段分镜已存、哪几段没存；哪几镜视频已生成、哪几条在途。 */
export function resumeDetail(steps) {
  const shots = shotsNow(), sb = readJson(stateFile(STORYBOARD_FILE)), out = [];
  if (!shots.length) return out;
  if (steps.includes(2)) {
    const byPara = new Map();
    for (const s of shots) { const p = byPara.get(s.paragraph) || {all:0, have:0}; p.all += 1; if (planOf(sb?.shots?.[s.id])) p.have += 1; byPara.set(s.paragraph, p); }
    const done = [...byPara].filter(([, p]) => p.have === p.all).map(([no]) => no), part = [...byPara].filter(([, p]) => p.have && p.have < p.all), none = [...byPara].filter(([, p]) => !p.have).map(([no]) => no);
    out.push(`- 分镜：${done.length ? `第 ${done.join('、')} 段已存全，不要重写；` : ''}${part.length ? `第 ${part.map(([no, p]) => `${no} 段（存了 ${p.have}/${p.all} 镜）`).join('、')}没存全，补没存的镜；` : ''}${none.length ? `第 ${none.join('、')} 段还没有分镜，只给这几段派分镜画师；` : ''}${!part.length && !none.length ? '每段都存了。' : ''}`);
    const open = subagentOpen('storyboard-artist');
    if (open.length) out.push(`- 上次派出、没交回就停了的分镜画师：${open.join('、')}（它们的段落按上面这条判断存没存全）`);
  }
  if (steps.includes(3)) {
    const generated = shots.filter(s => readState(`visuals/${s.id}.json`)?.kind === 'generated').map(s => s.id);
    const layers = fs.existsSync(stateFile('videos')) ? fs.readdirSync(stateFile('videos')).map(f => readJson(stateFile('videos', f))).filter(v => v?.asLayer).map(v => `${v.shotId}（叠层 ${v.id}）`) : [];
    const flying = inFlight();
    if (generated.length || layers.length) out.push(`- 已经生成好的视频：${[...generated, ...layers].join('、')}——不要重交（要重做按重做规矩来）`);
    if (flying.length) out.push(`- 上次中断时还在生成的：${flying.join('、')}——生成工具会按任务号接着取（collect_videos 收），不要重交`);
  }
  return out;
}
