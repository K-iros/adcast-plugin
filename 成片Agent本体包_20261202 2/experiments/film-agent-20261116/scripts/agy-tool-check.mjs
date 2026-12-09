#!/usr/bin/env node
// 真起 agy 只做开工自检：导演、这次会开放的每个子 Agent、审片各起一个会话，让模型列出它看得见的工具，和代码开放的清单对。
// 免费：不发正式任务、不跑成片、不调 Seedance；每个会话只问一轮“列出工具”（看不全再问一轮）。
// 装配和正式运行同一套：导演照 runtime/run.mjs（toolsForTask、serversFor、步骤 skill）；审片照编排器（编排器直接起）；
// 其余子 Agent 走真实的派法（v3.0.5）：照 agy 起导演会话的 subagents 服务那样（代理 + 导演会话给它的环境，含统一等待），调 subagents.start 派、等它们开工自检完。
// 只做开工自检靠 FILM_AGENT_SELFCHECK_ONLY=1（只有这个脚本设），子 Agent 会话列完工具就收。
//   node scripts/agy-tool-check.mjs [--task <任务单 json>] [--only 导演,storyboard-artist] [--no-skills（排查用：不装步骤 skill）]
// 改了工具（名字、说明、参数）或 agy 换了版本，先跑它。全都看得见退出码 0，有看不见的或会话没起来退出码 1。
// 结果：.runtime/agy-tool-check/<时间>/结果.json，各会话的过程在同目录下（tool-inventory.json、tool-selfcheck.json、events.jsonl）。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {loadEnv, serversFor, toolsForTask, subagentsForTask, brainConfigFor, brainOf} from '../runtime/assemble.mjs';
import {skillsFor} from '../tools/lib/skills.mjs';
import {toolInventory, acpServers} from '../brains/antigravity.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const envFile = path.join(root, 'environment.json'), env = loadEnv(envFile);

// 任务单：默认用最近一份 Studio 任务单（tasks/studio 里最新的）
const taskFile = arg('--task') || (() => {
  const dir = path.join(root, 'tasks', 'studio');
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => path.join(dir, f)) : [];
  return files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
})();
if (!taskFile || !fs.existsSync(taskFile)) { console.error('没有任务单：用 --task 指定一份'); process.exit(1); }
const raw = JSON.parse(fs.readFileSync(taskFile, 'utf8')), task = raw.task || raw;

const out = path.join(root, '.runtime', 'agy-tool-check', new Date().toISOString().replace(/[:.]/gu, '-'));
const filmDir = path.join(out, 'film');
fs.mkdirSync(path.join(filmDir, 'state'), {recursive:true});
// 本片任务单照原样，只把审片打开（让 subagents 服务能派到登记的每个子 Agent）
fs.writeFileSync(path.join(filmDir, 'task.json'), JSON.stringify({task:{...task, review:true}}, null, 1));
// 资料地图放一份自检用的，每个会话列完工具再用 read_file 读它第一行（资料地图在会话工作目录外，agy 要来要权限，要批得下来）
const dataMap = path.join(filmDir, '资料', '资料地图.md');
fs.mkdirSync(path.dirname(dataMap), {recursive:true});
fs.writeFileSync(dataMap, `# 资料地图（开工自检 ${Date.now().toString(36)}）\n\n这一份只给开工自检读。\n`);
process.env.FILM_AGENT_SELFCHECK_ONLY = '1'; process.env.FILM_AGENT_SELFCHECK_READ = dataMap;

// 导演（照 runtime/run.mjs）
const {names:toolNames, expose} = toolsForTask(env, task);
const sessions = [{who:'导演', agent:null, skills:skillsFor(root, task.playbook).filter(s => s.kind === 'step'),
  servers:dir => serversFor(env, root, toolNames, {envFile, runDir:filmDir, filmDir, taskType:task.playbook, agentName:'导演', expose})}];
// 审片由编排器直接起（照 runtime/run.mjs 的审片：导演有的工具才给）
const pb = env.playbooks?.[task.playbook], opened = new Set(subagentsForTask(env, task));
if (pb?.reviewer && env.subagents?.[pb.reviewer]) {
  const agent = env.subagents[pb.reviewer];
  const useWait = agent.wait !== false, own = agent.tools.filter(t => t !== 'subagents' && toolNames.includes(t)); // 和 runtime/run.mjs 的审片同一套（v3.1 统一等待）
  sessions.push({who:`${pb.reviewer}（编排器起）`, note:opened.has(pb.reviewer) ? '' : '（这次任务不开）', agent, skills:[], noWait:!useWait,
    servers:dir => serversFor(env, root, useWait ? [...own, 'subagents'] : own, {envFile, runDir:dir, filmDir, taskType:task.playbook, callsFile:path.join(filmDir, 'calls.jsonl'), agentName:'审片@编排器', expose:{...(agent.expose || {}), ...(useWait ? {subagents:['wait']} : {})}})});
}
const only = arg('--only') ? new Set(arg('--only').split(',')) : null;
// 导演派的子 Agent：装配表登记的全派（这次任务不开的也派，标出来）
const viaDirector = Object.keys(env.subagents || {}).filter(k => k !== 'note' && env.subagents[k]?.tools && (!only || only.has(k)));

/** 照 agy 起导演会话的 subagents 服务：代理 + 导演会话给这个服务的环境；调 subagents.start 派，等每个子 Agent 开工自检完，读它们的自检结果。 */
async function dispatchViaDirector(names) {
  if (!names.length) return [];
  const directorServers = serversFor(env, root, toolNames, {envFile, runDir:filmDir, filmDir, taskType:task.playbook, agentName:'导演', expose});
  const inv = toolInventory(directorServers, {preferFull:true});
  const acp = acpServers(directorServers, out, {compact:inv.compact, compactOnly:inv.compactOnly}).find(s => s.name === 'subagents');
  if (!acp) return names.map(who => ({who, failed:'导演这次没挂 subagents 服务'}));
  const childEnv = {...process.env, ...Object.fromEntries(acp.env.map(e => [e.name, e.value]))};
  const child = spawn(acp.command, acp.args, {env:childEnv, stdio:['pipe', 'pipe', 'inherit'], detached:true});
  const started = Date.now(), waiters = new Map(); let buf = '', id = 0;
  child.stdout.on('data', d => { buf += d; const ls = buf.split('\n'); buf = ls.pop(); for (const l of ls) { let m; try { m = JSON.parse(l); } catch { continue; } waiters.get(m.id)?.(m); } });
  const ask = (method, params) => new Promise(resolve => { const i = ++id; waiters.set(i, resolve); child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:i, method, params})}\n`); });
  try {
    await ask('initialize', {protocolVersion:'2025-06-18'});
    const r = await ask('tools/call', {name:'start', arguments:{jobs:names.map(name => ({name, reason:'开工自检：只看工具列不列得全', task:'（开工自检）'}))}});
    const text = (r.result?.content || []).map(c => c.text || '').join('\n');
    const log = path.join(filmDir, 'state', 'subagent-calls.jsonl');
    const ends = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(e => e.event === 'end') : []);
    while (ends().length < names.length && Date.now() - started < 10 * 60_000) await new Promise(res => setTimeout(res, 2000));
    const dirs = fs.existsSync(path.join(filmDir, 'subagents')) ? fs.readdirSync(path.join(filmDir, 'subagents')) : [];
    return names.map(name => {
      const d = dirs.find(x => x.endsWith(`-${name}`)), dir = d && path.join(filmDir, 'subagents', d), end = ends().find(e => e.name === name);
      const read = f => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch { return null; } };
      const inv2 = dir && read('tool-inventory.json'), chk = dir && read('tool-selfcheck.json');
      const readBad = chk && chk.read && !chk.read.ok;
      return {who:`${name}（导演派）`, note:opened.has(name) ? '' : '（这次任务不开）', compactOnly:inv2?.compactOnly || null, expected:inv2?.names?.length ?? null, total:inv2?.total ?? null, compact:inv2?.compact,
        listed:chk ? chk.listed : null, missing:chk ? chk.missing : null, failed:!dir ? `没派出去：${text.slice(0, 200)}` : !chk ? (end?.failed || '没有开工自检记录') : (chk.missing.length || readBad || !chk.read ? end?.failed || (readBad ? '读不到资料地图' : !chk.read ? '没核读资料地图' : '有工具看不见') : null), read:chk?.read || null,
        seconds:end ? Math.round((new Date(end.at) - started) / 1000) : null};
    });
  } finally { try { process.kill(-child.pid, 'SIGTERM'); } catch {} }
}

const pick = sessions.filter(s => !only || only.has(s.who) || only.has(s.who.replace(/（.*$/u, '')));
console.log(`任务单 ${path.basename(taskFile)}；${[...pick.map(s => s.who), ...viaDirector.map(n => `${n}（导演派）`)].join('、')} 各起一个 agy 会话只列工具`);
const direct = Promise.all(pick.map(async s => {
  const cfg = brainConfigFor(env, task, s.agent);
  if (!/antigravity/u.test(cfg.adapter || '')) return {who:s.who, skipped:`大脑不是 agy（${cfg.adapter || '本机 Codex'}），不用这个检查`};
  const brain = await brainOf(env, root, task, s.agent), dir = path.join(out, s.who);
  fs.mkdirSync(dir, {recursive:true});
  const r = await brain.run({brain:cfg, effort:s.agent?.effort || cfg.effort, instructions:'（开工自检：只列工具，不干活）', prompt:'（开工自检）', servers:s.servers(dir), runDir:dir,
    timeoutMs:10 * 60_000, skills:process.argv.includes('--no-skills') ? [] : s.skills, agentName:s.who, selfCheckOnly:true, noWait:Boolean(s.noWait)});
  const inv = JSON.parse(fs.readFileSync(path.join(dir, 'tool-inventory.json'), 'utf8'));
  return {who:s.who, note:s.note || '', read:r.result?.read || null, compactOnly:inv.compactOnly || null, model:cfg.model, expected:inv.names.length, total:inv.total, compact:inv.compact, listed:r.result?.listed?.length ?? null, missing:r.result?.missing ?? null, failed:r.failed || null, seconds:r.seconds};
}));
const results = [...await direct, ...await dispatchViaDirector(viaDirector)];
fs.writeFileSync(path.join(out, '结果.json'), JSON.stringify({task:path.basename(taskFile), at:new Date().toISOString(), results}, null, 1));
let bad = 0;
for (const r of results) {
  if (r.skipped) { console.log(`- ${r.who}：${r.skipped}`); continue; }
  const ok = !r.failed && r.missing && !r.missing.length && r.read?.ok === true;
  if (!ok) bad += 1;
  const how = r.compact ? '，全部瘦身' : r.compactOnly ? `，瘦身最大的 ${Object.values(r.compactOnly).flat().length} 个` : '，完整';
  console.log(`${ok ? '✅' : '❌'} ${r.who}${r.note}：工具 ${typeof r.listed === 'number' ? r.listed : r.listed?.length ?? '?'}/${r.expected}（定义合计约 ${r.total}${how}，${r.seconds} 秒；${r.read?.ok ? '能读资料地图' : '读资料地图没过'}）${r.failed ? `；${r.failed}` : ''}`);
}
console.log(`结果：${path.relative(root, path.join(out, '结果.json'))}`);
process.exit(bad ? 1 : 0);
