// 结果信箱（v3.0，D15）：生图、生视频、被代理转成“还在跑”的长调用，做完都往本片 state/inbox/ 写一份结果；
// subagents.wait 一个等待统一收（子 Agent 的结果它自己进程里就有），导演不用分开轮询子 Agent、图、视频和各服务的 wait_job。
// 每份结果一个文件（先写临时文件再改名，几个进程同时写也不会读到半个）；收过的挪进 inbox/done/，不再交回。
// 在途的：图看 state/image-jobs.json，视频看 state/generation-jobs.json，长调用看 inbox/running/（代理开始等时写、做完删）。
import fs from 'node:fs';
import path from 'node:path';

const STATE = () => path.join(process.env.AGENT_FILM_DIR || process.env.AGENT_RUN_DIR || '.', 'state');
export const inboxDir = (state = STATE()) => path.join(state, 'inbox');
const readJson = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const writeAtomic = (file, value) => { fs.mkdirSync(path.dirname(file), {recursive:true}); const tmp = `${file}.${process.pid}.${Date.now()}.tmp`; fs.writeFileSync(tmp, JSON.stringify(value, null, 1)); fs.renameSync(tmp, file); };
const safe = s => String(s).replace(/[^\w.-]+/gu, '_').slice(0, 60);
let seq = 0;
// v3.1：子 Agent 也用统一等待后，信箱按会话分：子 Agent 会话（AGENT_NAME 带 # 或 @，比如 storyboard-artist#03、审片@编排器）只收自己的；
// 其余（导演、主会话、没记 agent 的旧记录）都算导演的。生图、生视频只在导演会话里，子 Agent 的等待不等它们。
export const sessionOf = name => (/[#@]/u.test(String(name || '')) ? String(name) : '导演');
const me = () => sessionOf(process.env.AGENT_NAME);

/** 投一份结果。kind：image / video / call；text：给大脑看的文字（字符串或对象）；images：[{file, label}]（图要是已经存好的文件）。 */
export function post({kind, id, shot = null, tool = null, text, images = [], agent = me()}, state = STATE()) {
  const at = new Date().toISOString(), file = path.join(inboxDir(state), `${Date.now()}-${String(++seq).padStart(6, '0')}-${process.pid}-${safe(kind)}-${safe(id)}.json`); // 同一毫秒投的几份按投的先后排
  writeAtomic(file, {kind, id, shot, tool, agent:sessionOf(agent), at, text:typeof text === 'string' ? text : JSON.stringify(text, null, 1), images:images.filter(i => i?.file)});
  return file;
}

/** 还没收过的结果（按投的先后）。 */
export function unread(state = STATE(), who = me()) {
  const dir = inboxDir(state);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(n => n.endsWith('.json')).sort().map(n => ({file:path.join(dir, n), ...(readJson(path.join(dir, n)) || {})})).filter(x => x.kind && sessionOf(x.agent) === who);
}

/** 收走：挪进 done/（不删，复盘能查）。 */
export function take(entries, state = STATE()) {
  const done = path.join(inboxDir(state), 'done');
  fs.mkdirSync(done, {recursive:true});
  for (const e of entries) { try { fs.renameSync(e.file, path.join(done, path.basename(e.file))); } catch {} }
}

/** 长调用开始等（代理交回“还在跑”时）和做完（结果投进来时）。 */
export function markRunning({id, tool, server, agent = me()}, state = STATE()) { writeAtomic(path.join(inboxDir(state), 'running', `${safe(id)}.json`), {id, tool, server, agent:sessionOf(agent), since:new Date().toISOString()}); }
export function clearRunning(id, state = STATE()) { fs.rmSync(path.join(inboxDir(state), 'running', `${safe(id)}.json`), {force:true}); }

const alive = pid => { try { process.kill(Number(pid), 0); return true; } catch (error) { return error.code === 'EPERM'; } };
/** 在途的：图、视频、长调用。图的进程没了还标着在画的，算“丢了”（只报一次，记在 inbox/lost-reported.json）。 */
export function inflight(state = STATE(), who = me()) {
  const out = {图:[], 视频:[], 长调用:[], 丢了的图:[]}, director = who === '导演';
  const reportedFile = path.join(inboxDir(state), 'lost-reported.json'), reported = new Set(readJson(reportedFile, []));
  for (const [key, j] of director ? Object.entries(readJson(path.join(state, 'image-jobs.json'), {}) || {}) : []) {
    if (!['queued', 'running'].includes(j.status)) continue;
    if (alive(j.pid)) out.图.push({shot:j.shotId, 状态:j.status === 'queued' ? '排队' : '在画'});
    else if (!reported.has(key)) { out.丢了的图.push({shot:j.shotId, 说明:'生图的进程没了，这张没画完，要的话重交'}); reported.add(key); }
  }
  if (out.丢了的图.length) writeAtomic(reportedFile, [...reported]);
  const gen = readJson(path.join(state, 'generation-jobs.json'), {}) || {};
  for (const [shot, j] of director ? Object.entries(gen.jobs || gen) : []) if (j && ['queued', 'running', 'submitting'].includes(j.status)) out.视频.push({shot, 状态:j.status});
  const running = path.join(inboxDir(state), 'running');
  if (fs.existsSync(running)) for (const n of fs.readdirSync(running).filter(x => x.endsWith('.json'))) { const r = readJson(path.join(running, n)); if (r && sessionOf(r.agent) === who) out.长调用.push({job_id:r.id, 工具:`${r.server}.${r.tool}`, 已跑秒:Math.round((Date.now() - Date.parse(r.since)) / 1000)}); }
  return out;
}
