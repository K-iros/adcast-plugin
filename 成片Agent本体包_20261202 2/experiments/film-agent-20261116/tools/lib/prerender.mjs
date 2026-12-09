// 渲染提前（v2.9.28）：每镜画面和包装都齐了，就在后台先整片渲一遍（不带配乐、不出成片版本，只进渲染缓存）；
// 导演第 5 步合成时，合并稿没变就直接用这份，变了只重渲改过的镜头（compose 原有的“只重渲改动镜头”）。
// 同一时间只渲一份（以前并发渲染会超时）：渲染时占一把锁 state/render.lock.json，合成要等后台这份渲完再开始；
// 后台在渲时又改了包装，记一笔请求，渲完再补渲一次（只渲改过的镜头）。
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {stateFile, readState, task, ROOT, FILM_DIR} from './env.mjs';
import {stepRange} from '../../runtime/assemble.mjs';

const LOCK = () => stateFile('render.lock.json'), REQUEST = () => stateFile('prerender-request.json');
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** 现在谁在渲（锁的主人进程还活着才算）；没人渲返回 null。 */
export function renderHolder() { try { const l = JSON.parse(fs.readFileSync(LOCK(), 'utf8')); return l?.pid && alive(l.pid) ? l : null; } catch { return null; } }
/** 占锁；已经有人在渲（进程活着）就占不上，返回 false。
 *  v2.9.30：原子占锁（文件不存在才建，wx）。以前是先查再写，连着存几批包装时两个先渲进程能同时占上锁，
 *  一个在 3050 建项目时报“项目已存在”，还会在退出时删掉另一个的锁。锁的主人进程没了，就清掉旧锁再占一次。 */
export function takeLock(kind) {
  fs.mkdirSync(path.dirname(LOCK()), {recursive:true});
  // v3.1：带着内容一次建好锁（先写临时文件，再 link 成锁文件；锁文件已有就 EEXIST）。
  // 以前 wx 写是“先建空文件、再写内容”，机器忙时别的进程正好读到空文件，当成没人占，删掉重占，就两个都占上了。
  const tmp = `${LOCK()}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({pid:process.pid, kind, at:new Date().toISOString()}));
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try { fs.linkSync(tmp, LOCK()); return true; }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        if (renderHolder()) return false;
        fs.rmSync(LOCK(), {force:true});
      }
    }
    return false;
  } finally { fs.rmSync(tmp, {force:true}); }
}
export function releaseLock() { try { const l = JSON.parse(fs.readFileSync(LOCK(), 'utf8')); if (l?.pid === process.pid) fs.rmSync(LOCK(), {force:true}); } catch {} }
/** 等别人渲完（锁放了或主人进程没了），最多 waitMs；返回等了多少毫秒。 */
export async function waitRenderFree({waitMs = 30 * 60_000, everyMs = 5000} = {}) {
  const started = Date.now();
  while (renderHolder() && Date.now() - started < waitMs) await new Promise(res => setTimeout(res, everyMs));
  return Date.now() - started;
}

/** 该不该在后台先渲：这次任务要跑到第 5 步，每镜都有画面、都存过包装（或写了不放的原因）。 */
export function prerenderReady() {
  if (!stepRange(task()).includes(5)) return false;
  const shots = readState('shots.json')?.shots || [];
  return shots.length > 0 && shots.every(s => fs.existsSync(stateFile('visuals', `${s.id}.json`)) && fs.existsSync(stateFile('packaging', `${s.id}.json`)));
}
/** 包装存好后调：齐了就请求后台先渲；后台已经在渲就只记请求（它渲完会补一次）。返回 'started' / 'queued' / null。 */
export function requestPrerender() {
  if (!prerenderReady()) return null;
  fs.writeFileSync(REQUEST(), JSON.stringify({at:new Date().toISOString()}));
  if (renderHolder()) return 'queued';
  const log = fs.openSync(stateFile('prerender.log'), 'a');
  const cmd = process.env.AGENT_PRERENDER_CMD ? [process.env.AGENT_PRERENDER_CMD] : [path.join(ROOT, 'tools', 'compose.mjs'), '--prerender'];
  const {AGENT_EXPOSE, ...base} = process.env;  // 不继承包装工具服务的开放限定
  const child = spawn(process.execPath, cmd, {cwd:ROOT, detached:true, stdio:['ignore', log, log],
    env:{...base, AGENT_RUN_DIR:FILM_DIR, AGENT_FILM_DIR:FILM_DIR, AGENT_NAME:'预渲染', AGENT_CALLS_FILE:stateFile('prerender-calls.jsonl')}});
  child.unref();
  return 'started';
}
/** 后台渲完后看：开渲之后又有新的请求，就再渲一次。 */
export function requestedSince(startedAt) { try { return new Date(JSON.parse(fs.readFileSync(REQUEST(), 'utf8')).at).getTime() > startedAt; } catch { return false; } }
