// 工具共用：装配表、这次运行的目录、3050 的位置、本片状态（工具之间共享，Agent 只读不写文件，改状态都经过工具）。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const ENV_FILE = process.env.AGENT_ENV_FILE || path.join(ROOT, 'environment.json');
export const env = () => JSON.parse(fs.readFileSync(ENV_FILE, 'utf8'));
export const RUN_DIR = process.env.AGENT_RUN_DIR || path.join(ROOT, 'runs', '_scratch');
/** 子 Agent 的过程放在 <运行目录>/subagents/<序号>-<名字>/，但本片状态、账本都在主运行目录（AGENT_FILM_DIR）。 */
export const FILM_DIR = process.env.AGENT_FILM_DIR || RUN_DIR;
export const STATE = path.join(FILM_DIR, 'state');
export const resolveFromRoot = file => (path.isAbsolute(file) ? file : path.resolve(ROOT, file));
export const studio = () => { const s = env().studio; return {root:resolveFromRoot(s.root), api:s.api, pipeline:path.join(resolveFromRoot(s.root), 'pipeline-studio')}; };
export const studioImport = async rel => import(pathToFileURL(path.join(studio().root, rel)).href);
export const task = () => readJson(path.join(FILM_DIR, 'task.json'), {})?.task || {};

export function readJson(file, fallback = null) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
/** 先写临时文件再改名，几个工具服务同时写也不会读到半个文件。 */
export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), {recursive:true});
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 1)}\n`);
  fs.renameSync(tmp, file);
  return value;
}
export const stateFile = (...parts) => path.join(STATE, ...parts);
export const readState = (name, fallback = null) => readJson(stateFile(name), fallback);
export const writeState = (name, value) => writeJson(stateFile(name), value);

/** 文件锁（mkdir 原子）：账本这类几个进程都会改的东西，改之前先锁。 */
export async function withLock(name, fn) {
  const dir = stateFile(`.${name}.lock`);
  fs.mkdirSync(STATE, {recursive:true});
  for (let i = 0; ; i += 1) {
    try { fs.mkdirSync(dir); break; } catch {
      try { if (Date.now() - fs.statSync(dir).mtimeMs > 120_000) fs.rmSync(dir, {recursive:true, force:true}); } catch {}
      if (i > 600) throw new Error(`等锁超时：${name}`);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  try { return await fn(); } finally { fs.rmSync(dir, {recursive:true, force:true}); }
}

/** 追加一行历史（每个镜头的画面、包装改了几次都留痕）。 */
export const appendLog = (name, entry) => { fs.mkdirSync(STATE, {recursive:true}); fs.appendFileSync(stateFile(name), JSON.stringify({at:new Date().toISOString(), agent:process.env.AGENT_NAME || 'main', ...entry}) + '\n'); };
export const shotIds = () => (readState('shots.json')?.shots || []).map(shot => shot.id);
export const shotOf = id => { const shot = (readState('shots.json')?.shots || []).find(item => item.id === id); if (!shot) throw new Error(`没有镜头 ${id}（先用 shots.cut_shots 切镜，或用 workspace.read（what=shots） 看编号）`); return shot; };

/** 这次任务的主案例（3050 case.json）。 */
export function caseValue(id = task().caseId || Object.keys(env().cases || {})[0]) {
  const entry = (env().cases || {})[id];
  return entry ? readJson(path.join(resolveFromRoot(entry.dir), 'case.json')) : null;
}
export const caseEntry = (id = task().caseId || Object.keys(env().cases || {})[0]) => ({id, ...(env().cases || {})[id], dir:resolveFromRoot((env().cases || {})[id].dir)});

/** 本机 Codex 的配置：工具内部的生图、逐条小判断、版权补救改写一律用它，和导演、子 Agent 用哪个大脑无关。
 *  装配表 brains.codex 写了完整配置就用它；写的是 {use:"brain"} 就用 brain；都不是 Codex 就报错，不悄悄换成别的大脑。 */
export function codexBrain(e = env()) {
  const c = e.brains?.codex;
  const cfg = c?.adapter ? c : e.brain;
  if (!cfg || !/brains\/codex\.mjs$/u.test(cfg.adapter || '') || !/codex/u.test(cfg.binary || '')) throw new Error('装配表里找不到本机 Codex 的配置（brains.codex 或 brain 要指向 brains/codex.mjs 和 codex 命令）：生图、大字判断、改写都要用它');
  return cfg;
}
