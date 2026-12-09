// 分镜过关即交生成（v2.9.38，指挥会话 11/23 定方案、用户批）：分镜画师交稿时，给要生成的视频元素写好来源和提示词
// （origin=生成、prompt；召回到素材的写 origin=素材、clip，代码不交）。这一镜存分镜时过了花钱前关口，代码就把它要生成的视频记进待交清单
// （state/auto-generate.jsonl）；导演会话里一直开着的生成工具服务定时取出来，照 generate_videos 同一条路交（先估价、账本上限、每镜生成次数照卡，
// 被拒后的补救也一样），导演照常用 collect_videos 收，看得到是哪个画师按什么提示词交的，不满意照常重做。
// 只在任务含第 3 步（出画面）、这次允许花钱时才记；分镜写了真实来源要求的镜头一律不交生成。同一个元素只自动交一次，之后改了提示词由导演决定重不重做。
import fs from 'node:fs';
import {stateFile, readState, writeState, task, withLock, appendLog} from './env.mjs';
import {stepRange} from '../../runtime/assemble.mjs';
import {caseRefs, hasMustBeReal, planOf} from './storyboard.mjs';

export const AUTO_FILE = 'auto-generate.jsonl';
const DONE_FILE = 'auto-generate-done.json';
const readLines = name => { const f = stateFile(name); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []; };

/** 这次任务能不能自动交：要做到第 3 步，而且没关掉花钱。不能交时返回原因。 */
export function autoGenerateOff() {
  const t = task();
  if (!stepRange(t).includes(3)) return '这次任务不做第 3 步（出画面），分镜里写的生成不自动交';
  if (t.paid === false) return '这次任务不花钱，分镜里写的生成不自动交';
  return null;
}

const asIds = v => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[,，、\s]+/u) : []).map(x => String(x).trim()).filter(Boolean);
/** 一镜分镜里要自动交的视频：origin=生成、写了提示词的视频元素；第一个底是主画面，其余存成叠层视频。写了真实来源要求的镜头一个都不交。 */
export function autoItemsOf(shotId, row) {
  const p = planOf(row);
  if (!p || hasMustBeReal(row?.realSource)) return [];
  const els = p.elements || [], firstBase = els.findIndex(e => e?.layer === '底');
  return els.map((e, i) => ({e, i})).filter(({e}) => e?.kind === '视频' && e?.origin === '生成' && String(e?.prompt || '').trim())
    .map(({e, i}) => ({key:`${shotId}#${i}`, shotId, element:i, prompt:String(e.prompt).trim(), asLayer:i !== firstBase, caseShotId:caseRefs(row)[0] || null, role:e.role || '',
      ...(asIds(e.appearance).length ? {appearance:asIds(e.appearance)} : {})}));  // v3.2：分镜写了外观编号，自动交时带上（写成字符串也认）
}

/** 存分镜后调：这几镜（已经过了花钱前关口）里要生成的视频记进待交清单，同一个元素只记一次。返回 {记了, 没记}。 */
export function queueAutoGenerate({storyboard, shotIds, by}) {
  const items = shotIds.flatMap(id => autoItemsOf(id, storyboard.shots?.[id]));
  if (!items.length) return {记了:[], 没记:[]};
  const off = autoGenerateOff();
  if (off) return {记了:[], 没记:[off]};
  const old = new Map(readLines(AUTO_FILE).map(r => [r.key, r])), queued = [], notes = [];
  for (const it of items) { const id = it.shotId;
    const was = old.get(it.key);
    if (was) { if (was.prompt !== it.prompt) notes.push(`${id} 第 ${it.element + 1} 个元素已经自动交过一次，改了提示词不再自动交：要重做由导演用 generate_videos 交`); continue; }
    const req = {id:`auto-${Date.now().toString(36)}-${queued.length}`, at:new Date().toISOString(), by, ...it, why:`分镜画师 ${by} 交稿时写的${it.role ? `（这个元素的作用：${it.role}）` : ''}`};
    appendLog(AUTO_FILE, req); queued.push(`${id}${it.asLayer ? '（叠层视频）' : ''}`);
  }
  return {记了:queued, 没记:notes};
}

/** 生成工具服务取待交的（锁里取、取了就记下，几个进程同时取也只交一次）。 */
export async function claimAutoRequests() {
  if (!fs.existsSync(stateFile(AUTO_FILE))) return [];
  return withLock('auto-generate', () => {
    const done = new Set(readState(DONE_FILE) || []), fresh = readLines(AUTO_FILE).filter(r => !done.has(r.id));
    if (fresh.length) writeState(DONE_FILE, [...done, ...fresh.map(r => r.id)]);
    return fresh;
  });
}
