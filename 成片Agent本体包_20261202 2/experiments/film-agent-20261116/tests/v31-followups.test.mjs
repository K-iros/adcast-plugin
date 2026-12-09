// v3.1 测后待办：自评只对照改过的（compare changed_only）、读本片稿子和念法（workspace.read what=script）、子 Agent 统一等待（信箱按会话分、写手不挂等待）、
// 3050 删过的项目号不再用。中性假数据，不调模型、不花钱、不连 3050。
import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {neutralCase} from './fixtures/neutral-case.mjs';
import {acpServers, toolInventory} from '../brains/antigravity.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = tag => fs.mkdtempSync(path.join(os.tmpdir(), `film-agent-v31-${tag}-`));
const write = (file, value) => { fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };
const jsonl = (file, rows) => write(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
const at = m => new Date(Date.UTC(2026, 10, 25, 4, m)).toISOString();
const dirs = []; after(() => dirs.forEach(d => fs.rmSync(d, {recursive:true, force:true})));
/** 在一个运行目录里跑一段代码（env.mjs 开头就读环境变量，所以开子进程）。 */
const inFilm = (fx, code, extra = {}) => {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {cwd:ROOT, encoding:'utf8', env:{...fx.env(fx.dir), ...extra}});
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').at(-1));
};
function film(tag) {
  const fx = neutralCase({tag}), st = path.join(fx.dir, 'state');
  write(path.join(fx.dir, 'task.json'), {task:{playbook:'case-0to1', caseId:fx.caseId, steps:[0, 5]}});
  write(path.join(st, 'shots.json'), {fps:30, shots:[1, 2, 3, 4].map(i => ({id:`shot_00${i}`, paragraph:i <= 2 ? 1 : 2, text:`第${i}句`, startFrame:(i - 1) * 60, endFrame:i * 60, frames:60, seconds:2}))});
  return {fx, st};
}

test('changed_only：按存稿记录算这一步上次自评之后改过哪几段（分镜、画面、包装、成片各看各的）', () => {
  const {fx, st} = film('changed');
  jsonl(path.join(st, 'self-reviews.jsonl'), [{at:at(10), step:2}, {at:at(10), step:3}, {at:at(10), step:4}, {at:at(10), step:5}]);
  jsonl(path.join(st, 'docs.jsonl'), [{at:at(5), name:'storyboard', shots:['shot_001', 'shot_002', 'shot_003', 'shot_004']}, {at:at(12), name:'storyboard', shots:['shot_003']}]);
  jsonl(path.join(st, 'visuals.jsonl'), [{at:at(13), shotId:'shot_001', kind:'color'}]);
  jsonl(path.join(st, 'packaging.jsonl'), [{at:at(9), shotId:'shot_002'}, {at:at(14), shotId:'shot_004'}]);
  const v = inFilm(fx, `const {changedSinceReview} = await import(${JSON.stringify(path.join(ROOT, 'tools/compare.mjs'))});
console.log(JSON.stringify(Object.fromEntries([2, 3, 4, 5].map(s => [s, changedSinceReview(s)?.paragraphs]))));`);
  assert.deepEqual(v, {2:[2], 3:[1], 4:[2], 5:[1, 2]});
  fx.cleanup();
});

test('changed_only：这一步还没自评过返回 null（照常全看）；compare 家族有 changed_only 参数', () => {
  const {fx} = film('changed-none');
  const v = inFilm(fx, `const {changedSinceReview, TOOLS} = await import(${JSON.stringify(path.join(ROOT, 'tools/compare.mjs'))});
const fam = TOOLS.find(t => t.name === 'compare'); console.log(JSON.stringify({none:changedSinceReview(2), param:fam.inputSchema.properties.changed_only?.type}));`);
  assert.deepEqual(v, {none:null, param:'boolean'});
  fx.cleanup();
});

test('workspace.read（what=script）：每段稿子和念法；配音没好时念法按稿子换算（数字念成汉字）', () => {
  const {fx, st} = film('script');
  write(path.join(st, 'script.json'), {at:at(2), paragraphs:['甲段有 2024 年', '乙段'], checks:{passed:true}});
  const v = inFilm(fx, `const {toolsOf} = await import(${JSON.stringify(path.join(ROOT, 'tools/lib/mcp.mjs'))});
console.log(JSON.stringify(await (await toolsOf('workspace')).find(t => t.name === 'read').run({what:'script'})));`);
  assert.match(v.配音, /配音还没好/u);
  assert.deepEqual(v.每段.map(p => [p.段, p.稿子]), [[1, '甲段有 2024 年'], [2, '乙段']]);
  assert.match(v.每段[0].念法, /二零二四/u);
  fx.cleanup();
});

test('信箱按会话分：子 Agent 会话（名字带 # 或 @）只收自己的；导演收自己的和旧记录；生图生视频只算导演在途', () => {
  const {fx, st} = film('inbox');
  write(path.join(st, 'generation-jobs.json'), {shot_001:{status:'running'}});
  const code = who => `const I = await import(${JSON.stringify(path.join(ROOT, 'tools/lib/inbox.mjs'))});
console.log(JSON.stringify({mine:I.unread().map(e => e.id), flying:I.inflight()}));`;
  inFilm(fx, `const I = await import(${JSON.stringify(path.join(ROOT, 'tools/lib/inbox.mjs'))}); I.post({kind:'call', id:'a', text:'导演的'}); I.markRunning({id:'job-d', tool:'look', server:'look'}); console.log('{}');`, {AGENT_NAME:'导演'});
  inFilm(fx, `const I = await import(${JSON.stringify(path.join(ROOT, 'tools/lib/inbox.mjs'))}); I.post({kind:'call', id:'b', text:'画师的'}); I.markRunning({id:'job-p', tool:'compare', server:'compare'}); console.log('{}');`, {AGENT_NAME:'storyboard-artist#03'});
  write(path.join(st, 'inbox', `0-000000-1-call-old.json`), {kind:'call', id:'old', text:'没记 agent 的旧记录', at:at(1)});
  const director = inFilm(fx, code(), {AGENT_NAME:'导演'}), painter = inFilm(fx, code(), {AGENT_NAME:'storyboard-artist#03'}), other = inFilm(fx, code(), {AGENT_NAME:'packaging-artist#04'});
  assert.deepEqual(director.mine.sort(), ['a', 'old']);
  assert.deepEqual(painter.mine, ['b']);
  assert.deepEqual(other.mine, []);
  assert.deepEqual(director.flying.视频.map(v => v.shot), ['shot_001'], '生视频算导演在途');
  assert.deepEqual(painter.flying.视频, [], '子 Agent 的等待不等生视频');
  assert.deepEqual(director.flying.长调用.map(c => c.job_id), ['job-d']);
  assert.deepEqual(painter.flying.长调用.map(c => c.job_id), ['job-p']);
  fx.cleanup();
});

test('写手不挂等待（noWait）：工具清单没有 wait_job，代理 AGY_PROXY_WAIT=off；挂了 subagents.wait 的照旧 0，别的 1', () => {
  const dir = tmp('nowait'); dirs.push(dir);
  const file = path.join(dir, 'srv.mjs');
  fs.writeFileSync(file, `import readline from 'node:readline';
readline.createInterface({input:process.stdin}).on('line', l => { const r = JSON.parse(l); if (r.id !== undefined) process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:r.id, result:r.method === 'tools/list' ? {tools:[{name:'set_script', description:'存稿', inputSchema:{type:'object'}}]} : {}}) + '\\n'); });`);
  const srv = {name:'shots', command:process.execPath, args:[file], env:{}};
  assert.ok(!toolInventory([srv], {preferFull:true, noWait:true}).names.includes('mcp_shots_wait_job'));
  assert.ok(toolInventory([srv], {preferFull:true}).names.includes('mcp_shots_wait_job'), '不给 noWait 照旧每个服务一个 wait_job');
  const envOf = (servers, o) => Object.fromEntries(acpServers(servers, dir, o)[0].env.map(e => [e.name, e.value]));
  assert.equal(envOf([srv], {noWait:true}).AGY_PROXY_WAIT, 'off');
  assert.equal(envOf([srv], {}).AGY_PROXY_WAIT, '1');
  assert.equal(envOf([srv, {name:'subagents', command:'x', args:[], expose:['wait'], env:{}}], {noWait:true}).AGY_PROXY_WAIT, '0', '有统一等待就用统一等待');
});

test('代理 AGY_PROXY_WAIT=off：慢的调用也等做完原样交回，不转“还在跑”，工具清单不加 wait_job', async () => {
  const dir = tmp('proxy-off'); dirs.push(dir);
  const file = path.join(dir, 'slow.mjs');
  fs.writeFileSync(file, `import readline from 'node:readline';
readline.createInterface({input:process.stdin}).on('line', l => { const r = JSON.parse(l); if (r.id === undefined) return;
  if (r.method === 'tools/list') return process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:r.id, result:{tools:[{name:'slow', description:'慢', inputSchema:{type:'object'}}]}}) + '\\n');
  setTimeout(() => process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:r.id, result:{content:[{type:'text', text:'做完了'}]}}) + '\\n'), 2500); });`);
  const p = spawn(process.execPath, [path.join(ROOT, 'brains/agy-mcp-proxy.mjs'), process.execPath, file], {env:{...process.env, AGY_PROXY_WAIT:'off', AGY_PROXY_LIMIT_SEC:'1', AGY_PROXY_SERVER:'shots'}});
  const waiters = new Map(); let buf = '';
  p.stdout.on('data', d => { buf += d; const ls = buf.split('\n'); buf = ls.pop(); for (const l of ls) { const m = JSON.parse(l); waiters.get(m.id)?.(m); } });
  const ask = (id, method, params) => new Promise(res => { waiters.set(id, res); p.stdin.write(JSON.stringify({jsonrpc:'2.0', id, method, params}) + '\n'); });
  assert.deepEqual((await ask(1, 'tools/list', {})).result.tools.map(t => t.name), ['slow']);
  const r = await ask(2, 'tools/call', {name:'slow', arguments:{}});
  assert.equal(r.result.content[0].text, '做完了');
  p.kill();
});

test('3050 删过的项目号不再用：目录在的、删过的都跳过', async () => {
  const root = tmp('ids'); dirs.push(root);
  fs.mkdirSync(path.join(root, 'multi-shot-projects', 'film-agent-x-p1'), {recursive:true});
  write(path.join(root, '.project-deletions', 'film-agent-x-p2.json'), {status:'deleted'});
  const {freeProjectId} = await import('../tools/compose.mjs');
  assert.deepEqual(freeProjectId(root, 'film-agent-x', 1), {n:3, id:'film-agent-x-p3'});
});

test('装配表：写手 wait:false（不挂等待），分镜画师、包装师、审片用统一等待', () => {
  const env = JSON.parse(fs.readFileSync(path.join(ROOT, 'environment.json'), 'utf8'));
  assert.equal(env.subagents['script-writer'].wait, false);
  for (const name of ['storyboard-artist', 'packaging-artist', 'film-reviewer']) assert.notEqual(env.subagents[name].wait, false, name);
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'subagents.mjs'), 'utf8');
  assert.match(src, /useWait \? \[\.\.\.own, 'subagents'\] : own/u);
  assert.match(src, /noWait:!useWait/u);
});
