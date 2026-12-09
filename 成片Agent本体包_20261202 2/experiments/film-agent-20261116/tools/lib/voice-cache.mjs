// 配音提前配（v2.9.26；v2.9.29 撤掉按音色历史快慢先算语速，配音直接用任务语速、不卡时长）。
// 脚本一交就开配：脚本存好（shots.set_script）就在后台起一个配音（runtime/voice-prepare.mjs，结果放 state/voice-cache/<键>/），和导演审稿同时进行；
//    导演调 synthesize_voiceover 时，稿子和配音设置一样（键一样）就直接用后台配好的，还在配就等它；稿子改了键就变了，照常重配（旧的后台配音停掉）。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawn} from 'node:child_process';
import {stateFile, readState, task, env, ROOT, FILM_DIR} from './env.mjs';
import {spokenForm, normalizeReadings} from './spoken.mjs';

/** 稿子和配音设置一样，键就一样。 */
export const voiceKey = settings => crypto.createHash('sha1').update(JSON.stringify(settings)).digest('hex').slice(0, 16);
export const cacheDir = key => stateFile('voice-cache', key);
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** 后台配好的结果：配好了就返回；还在配（进程活着）就等，最多 waitMs；没有、或者后台那个已经没了，返回 null（照常自己配）。 */
export async function awaitPrepared(key, {waitMs = 20 * 60_000, everyMs = 3000} = {}) {
  const dir = cacheDir(key), done = path.join(dir, 'done.json'), running = path.join(dir, 'running.json');
  const deadline = Date.now() + waitMs;
  for (;;) {
    if (fs.existsSync(done)) { try { return JSON.parse(fs.readFileSync(done, 'utf8')); } catch { return null; } }
    let r = null; try { r = JSON.parse(fs.readFileSync(running, 'utf8')); } catch {}
    if (!r || !alive(r.pid) || Date.now() >= deadline) return null;
    await new Promise(res => setTimeout(res, everyMs));
  }
}
export function markRunning(key) { const dir = cacheDir(key); fs.mkdirSync(dir, {recursive:true}); fs.writeFileSync(path.join(dir, 'running.json'), JSON.stringify({pid:process.pid, at:new Date().toISOString()})); }
export function markDone(key, data) { const dir = cacheDir(key); fs.mkdirSync(dir, {recursive:true}); fs.writeFileSync(path.join(dir, 'done.json'), JSON.stringify({...data, finishedAt:new Date().toISOString()})); fs.rmSync(path.join(dir, 'running.json'), {force:true}); }

/** 脚本存好后在后台起配音（先停掉上一份稿子还在配的那个，只停自己记下的进程组）。返回起的进程号。 */
export function startPrepare({envFile = process.env.AGENT_ENV_FILE} = {}) {
  const base = stateFile('voice-cache'); fs.mkdirSync(base, {recursive:true});
  const latest = path.join(base, 'latest.json');
  try { const old = JSON.parse(fs.readFileSync(latest, 'utf8')); if (old?.pid && alive(old.pid)) process.kill(-old.pid, 'SIGTERM'); } catch {}
  const cmd = process.env.AGENT_VOICE_PREPARE_CMD ? [process.env.AGENT_VOICE_PREPARE_CMD] : [path.join(ROOT, 'runtime', 'voice-prepare.mjs')];
  const log = fs.openSync(path.join(base, 'prepare.log'), 'a');
  // 不继承 AGENT_EXPOSE：那是存稿那个工具服务（只开放 set_script）的限定，带过去配音工具服务就一个工具都不开放了（11/23 实跑踩过）
  const {AGENT_EXPOSE, ...inherited} = process.env;
  const child = spawn(process.execPath, cmd, {cwd:ROOT, detached:true, stdio:['ignore', log, log],
    env:{...inherited, AGENT_RUN_DIR:FILM_DIR, AGENT_FILM_DIR:FILM_DIR, ...(envFile ? {AGENT_ENV_FILE:envFile} : {}), FILM_VOICE_PREPARE:'1', AGENT_NAME:'配音预备', AGENT_CALLS_FILE:path.join(base, 'calls.jsonl')}});
  child.unref();
  fs.writeFileSync(latest, JSON.stringify({pid:child.pid, at:new Date().toISOString()}));
  return child.pid;
}

// ---- v2.9.34：第 1 步不设导演审稿。后台配好就直接存成正式配音（runtime/voice-prepare.mjs），切镜时等它配好 ----
/** 这次任务要不要配音（任务单定了音色，配音工具开着）。 */
export const voiceTask = () => { const t = task(); return Boolean(t.voice?.voice || t.voice?.provider === 'minimax') && env().tools?.voice?.enabled !== false; };
const flat = list => (list || []).map(x => String(x).replace(/\s+/gu, '')).filter(Boolean).join('\n');
// v2.9.37：比的是“这份配音是按哪版稿子配的”。配音记录里存了配音用的原稿（scriptParagraphs），拿它和现在的脚本原文比；
// 念法转换（阿拉伯数字、单个字母转成怎么念）只用在配音和对齐上，不拿念出来的文字比（以前这么比，稿子里有数字就永远对不上）。
const norm = t => String(t || '').replace(/\s+/gu, '');
const around = (text, k) => { const a = Array.from(text); return a.slice(Math.max(0, k - 8), k + 12).join(''); };
/** 配音和现在的脚本哪里不一样：对得上返回 null；对不上返回 {说明, 段, 脚本, 配音用的稿子}（段落从 1 数，给出第一处不同附近的字）。 */
export function voiceScriptDiff() {
  const s = readState('script.json'), v = readState('voice.json');
  if (!s) return {说明:'还没有脚本'};
  if (!v) return {说明:'还没有正式配音'};
  const now = s.paragraphs.map(norm), used = v.scriptParagraphs ? v.scriptParagraphs.map(norm) : null;
  // 旧的配音记录没存原稿：按念法比（老办法，兼容 v2.9.36 及以前的运行）
  const a = used ? now : now.map(spokenForm), b = used || (v.paragraphs || []).map(norm);
  // v3.2：原文一样但写手给的念法（readings）改了，配音也要重配
  if (a.join('\n') === b.join('\n')) return JSON.stringify(normalizeReadings(s.readings)) === JSON.stringify(normalizeReadings(v.readings)) ? null : {说明:'稿子没变，念法（readings）改了：配音是按旧念法配的'};
  if (a.length !== b.length) return {说明:`现在的脚本 ${a.length} 段，配音是按 ${b.length} 段的稿子配的`};
  const i = a.findIndex((x, k) => x !== b[k]), x = Array.from(a[i]), y = Array.from(b[i]);
  let k = 0; while (k < x.length && x[k] === y[k]) k += 1;
  return {说明:`第 ${i + 1} 段第 ${k + 1} 个字起不一样`, 段:i + 1, 脚本:around(a[i], k), 配音用的稿子:around(b[i], k)};
}
/** 正式配音（voice.json）是不是现在这版脚本配的。 */
export const voiceMatchesScript = () => !voiceScriptDiff();
/** 后台配音还在跑（最近起的那个进程活着）。 */
export const prepareRunning = () => { try { const l = JSON.parse(fs.readFileSync(stateFile('voice-cache', 'latest.json'), 'utf8')); return Boolean(l?.pid && alive(l.pid)); } catch { return false; } };
/** 等后台把现在这版脚本配好（后台没在跑就不等）；返回配音是不是对上了现在的脚本。 */
export async function waitVoiceForScript({waitMs = 20 * 60_000, everyMs = 3000} = {}) {
  const started = Date.now();
  while (!voiceMatchesScript() && prepareRunning() && Date.now() - started < waitMs) await new Promise(res => setTimeout(res, everyMs));
  return voiceMatchesScript();
}

