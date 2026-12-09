// 单测：网络断了自动续上（v2.9.2）。用假的 agy acp 模拟“这一轮以网络报错结束”“session/prompt 回 EOF”，确认在同一会话里续、不当交付、不当失败、
// 不占 JSON 重试；续满次数、网络一直不通时报“网络问题”；大脑进程崩了编排器自动续跑（最多 3 次）。不连网络（探测用 AGY_NET_PROBE_MOCK），不花钱。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {run, flush} from '../brains/antigravity.mjs';
import {endsWithNetworkError, splitNetworkWarnings, waitForNetwork, NETWORK_ERROR, turnBrokeByNetwork, isNetworkLine, busyBackoffSeconds} from '../brains/net-probe.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = tag => fs.mkdtempSync(path.join(os.tmpdir(), `film-agent-net-${tag}-`));
const ISSUE = '⚠ There was a network issue connecting to the server, please try again.';
const BROKEN = '⚠ API error (attempt 4): request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": write: broken pipe';
const EOF_MSG = 'request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": EOF';
const withEnv = async (vars, fn) => { const old = {}; for (const k of Object.keys(vars)) { old[k] = process.env[k]; process.env[k] = vars[k]; }
  try { return await fn(); } finally { for (const k of Object.keys(vars)) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } } };

// 假的 agy acp：开工自检两问照常答；正式那几轮按 breaks 依次断（'chunk' = 回复以 ⚠ 网络报错结束、照常 end_turn；'eof' = 直接回 EOF 错误），断完照常交 finalText
function fakeAgy(dir, {breaks = [], finalText = '活干完了'} = {}) {
  const file = path.join(dir, 'fake-agy.mjs');
  fs.writeFileSync(file, `#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';
const seen = ${JSON.stringify(path.join(dir, 'seen.jsonl'))}, breaks = ${JSON.stringify(breaks)}, BROKEN = ${JSON.stringify(BROKEN)}, EOF_MSG = ${JSON.stringify(EOF_MSG)}, FINAL = ${JSON.stringify(finalText)}, ISSUE = ${JSON.stringify(ISSUE)};
const send = m => process.stdout.write(JSON.stringify(m) + '\\n');
const chunk = text => send({jsonrpc:'2.0', method:'session/update', params:{sessionId:'s-1', update:{sessionUpdate:'agent_message_chunk', content:{type:'text', text}}}});
const done = id => send({jsonrpc:'2.0', id, result:{stopReason:'end_turn', usage:{inputTokens:1, outputTokens:1}}});
let prompts = 0;
readline.createInterface({input:process.stdin}).on('line', line => { const m = JSON.parse(line); fs.appendFileSync(seen, line + '\\n');
  if (m.method === 'initialize') return send({jsonrpc:'2.0', id:m.id, result:{protocolVersion:1}});
  if (m.method === 'session/new') return send({jsonrpc:'2.0', id:m.id, result:{sessionId:'s-1', models:{availableModels:[{modelId:'gemini-4-neon-high'}]}}});
  if (m.method === 'session/set_model') return send({jsonrpc:'2.0', id:m.id, result:{}});
  if (m.method !== 'session/prompt') return;
  const ask = m.params.prompt[0].text;
  if (ask.startsWith('开工前先核对工具')) { chunk('[]'); return done(m.id); }
  if (ask.startsWith('下面这些工具你能直接调用吗')) { chunk('{}'); return done(m.id); }
  prompts += 1;
  const brk = breaks[prompts - 1];
  if (brk === 'eof') return send({jsonrpc:'2.0', id:m.id, error:{code:-32603, message:EOF_MSG}});
  if (brk === 'chunk') { chunk('做到一半，先存了总纲'); chunk('\\n' + BROKEN + '\\n'); return done(m.id); }
  const think = text => send({jsonrpc:'2.0', method:'session/update', params:{sessionId:'s-1', update:{sessionUpdate:'agent_thought_chunk', content:{type:'text', text}}}});
  const tool = (id, status) => send({jsonrpc:'2.0', method:'session/update', params:{sessionId:'s-1', update:{sessionUpdate:status ? 'tool_call_update' : 'tool_call', toolCallId:id, name:'mcp_workspace_read_doc', args:{name:'x'}, status:status || 'in_progress'}}});
  // 开工没多久（0.8 分钟）就收到：一句开场白、想一想，就来了这句，没调过工具
  if (brk === 'early') { chunk('好的，我先看一下这段的分镜。'); think('先读分镜'); chunk(ISSUE); return done(m.id); }
  // 交差前收到：调过工具，还没交差就来了这句（不带 ⚠ 的那种）
  if (brk === 'before') { tool('t1'); tool('t1', 'completed'); think('接着排版'); chunk(ISSUE.replace(/^⚠\\s*/u, '')); return done(m.id); }
  // 交差后收到：调过工具、交差的话说完了，又单独来了这句
  if (brk === 'after') { tool('t1'); tool('t1', 'completed'); chunk(FINAL); think('收尾'); chunk(ISSUE); return done(m.id); }
  if (brk === 'busy') { chunk('⚠ API error: 503 Service Unavailable'); return done(m.id); }
  chunk(FINAL); return done(m.id);
});`);
  fs.chmodSync(file, 0o755);
  return file;
}
const seenOf = dir => fs.readFileSync(path.join(dir, 'seen.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
const mainPrompts = dir => seenOf(dir).filter(m => m.method === 'session/prompt').map(m => m.params.prompt[0].text).filter(t => !/^(开工前先核对工具|下面这些工具你能直接调用吗)/u.test(t));
const linesOf = file => fs.readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l));
const brainArgs = (dir, breaks, extra = {}) => ({brain:{binary:fakeAgy(dir, {breaks, ...extra}), model:'gemini-4-neon-high'}, instructions:'x', prompt:'干活', runDir:dir, timeoutMs:30_000, servers:[]});

test('认网络报错：回复最后一行是 ⚠ 网络报错才算断；正文里提到 EOF 不算；报错行从正文里分出来', () => {
  assert.equal(endsWithNetworkError(`做到一半\n${BROKEN}\n`), true);
  assert.equal(endsWithNetworkError('做到一半\n⚠ The stream was interrupted. Please continue the task you were working on.'), true);
  assert.equal(endsWithNetworkError('⚠ API error (attempt 1): request failed: Post "x": use of closed network connection'), true);
  assert.equal(endsWithNetworkError(`${BROKEN}\n接着做完了，交付如下`), false, 'agy 自己重试成功后接着说完的，不算断');
  assert.equal(endsWithNetworkError('读到文件末尾 EOF 了，结论如下'), false, '没有 ⚠ 开头的不算');
  assert.ok(NETWORK_ERROR.test(EOF_MSG) && NETWORK_ERROR.test('Eligibility check failed'));
  assert.deepEqual(splitNetworkWarnings(`正文一\n${BROKEN}\n正文二`), {body:'正文一\n正文二', warnings:[BROKEN]});
  const state = {thought:'', message:`做到一半\n${BROKEN}\n`, lastMessage:'', seq:0};
  const items = flush(state).map(e => e.item);
  assert.deepEqual(items.map(i => i.type), ['error', 'agent_message']);
  assert.match(items[0].message, /^网络断了（agy 自己在重试）/u); assert.equal(state.lastMessage, '做到一半');
});

test('等网络：通了马上返回；一直不通等到上限返回 ok=false', async () => {
  await withEnv({AGY_NET_PROBE_MOCK:'up'}, async () => { const w = await waitForNetwork(); assert.equal(w.ok, true); assert.equal(w.probes, 1); });
  await withEnv({AGY_NET_PROBE_MOCK:'down'}, async () => { const w = await waitForNetwork({maxMinutes:0.002, everySeconds:0.03}); assert.equal(w.ok, false); assert.ok(w.probes >= 2); });
});

test('这一轮以网络报错结束：不当交付，在同一会话里发“接着做”，续上后正常交付', () => withEnv({AGY_NET_PROBE_MOCK:'up'}, async () => {
  const dir = tmp('chunk');
  const r = await run(brainArgs(dir, ['chunk']));
  assert.equal(r.failed, null); assert.equal(r.text, '活干完了', '交付的是续上之后那一轮，不是断掉的半截话');
  assert.deepEqual(r.network, {resumes:1, waitedSeconds:0, softResumes:1});
  assert.equal(seenOf(dir).filter(m => m.method === 'session/new').length, 1, '同一个会话，没有重开');
  const asks = mainPrompts(dir);
  assert.equal(asks.length, 2); assert.equal(asks[1], '刚才网络断了，接着刚才的活往下做，做完照原来要求交付。');
  const timeline = linesOf(path.join(dir, 'timeline.jsonl'));
  assert.ok(timeline.some(e => e.type === 'network.resumed' && e.attempt === 1 && /broken pipe/u.test(e.why)));
  assert.ok(timeline.some(e => e.type === 'turn.completed' && e.network === true));
  assert.ok(timeline.some(e => e.item?.type === 'error' && /网络断了/u.test(e.item.message)));
  fs.rmSync(dir, {recursive:true, force:true});
}));

test('session/prompt 回 EOF：不当失败，续上；断的次数不占 JSON 重试（断 3 次仍收到 JSON）', () => withEnv({AGY_NET_PROBE_MOCK:'up'}, async () => {
  const dir = tmp('eof');
  const r = await run({...brainArgs(dir, ['eof', 'chunk', 'eof'], {finalText:'```json\n{"delivered":true}\n```'}), schema:{type:'object', required:['delivered']}});
  assert.equal(r.failed, null); assert.deepEqual(r.result, {delivered:true});
  assert.equal(r.network.resumes, 3);
  assert.equal(mainPrompts(dir).length, 4, '正式一轮 + 三次接着做，没有“再要一次 JSON”');
  fs.rmSync(dir, {recursive:true, force:true});
}));

test('ACP 报网络错误续满 10 次还断：失败，报错写清是网络问题', () => withEnv({AGY_NET_PROBE_MOCK:'up'}, async () => {
  const dir = tmp('many');
  const r = await run(brainArgs(dir, Array(11).fill('eof')));
  assert.match(r.failed, /^网络问题：网络断了已经续了 10 次，还是断/u);
  assert.equal(r.network.resumes, 10);
  fs.rmSync(dir, {recursive:true, force:true});
}));

test('网络一直不通：等到上限失败，报错写清是网络问题', () => withEnv({AGY_NET_PROBE_MOCK:'down', AGY_NET_WAIT_MINUTES:'0.002', AGY_NET_PROBE_SECONDS:'0.03'}, async () => {
  const dir = tmp('down');
  const r = await run(brainArgs(dir, ['eof']));
  assert.match(r.failed, /^网络问题：网络断了，等了 \d+ 分钟还没恢复/u);
  assert.equal(r.network.resumes, 0);
  fs.rmSync(dir, {recursive:true, force:true});
}));

// 编排器：假大脑第一次回“agy 提前退出”，编排器等网络后开新会话从当前步骤接着；一直崩就续满 3 次后按大脑出错停下
async function runOrchestrator(tag, extraEnv) {
  const env = JSON.parse(fs.readFileSync(path.join(ROOT, 'environment.json'), 'utf8'));
  env.brain = {...env.brain, adapter:'tests/fixtures/crash-brain.mjs'}; env.defaultBrain = 'codex';
  const dir = tmp(tag), envFile = path.join(dir, 'environment.json'), promptLog = path.join(dir, 'prompts.jsonl');
  fs.writeFileSync(envFile, JSON.stringify(env));
  const runDir = path.join(ROOT, 'runs', `_net-${tag}-test-${process.pid}`);
  const child = spawn(process.execPath, ['runtime/run.mjs', 'tasks/xes-0to1-v2.json', '--run-dir', runDir], {cwd:ROOT, stdio:'ignore',
    env:{...process.env, AGENT_ENV_FILE:envFile, AGY_NET_PROBE_MOCK:'up', CRASH_BRAIN_LOG:promptLog, AGENT_CALLS_FILE:'/dev/null', ...extraEnv}});
  const code = await new Promise(r => child.on('exit', r));
  const out = {code, status:JSON.parse(fs.readFileSync(path.join(runDir, 'run-status.json'), 'utf8')), log:fs.readFileSync(path.join(runDir, 'orchestrator.log'), 'utf8'), prompts:linesOf(promptLog)};
  fs.rmSync(runDir, {recursive:true, force:true}); fs.rmSync(dir, {recursive:true, force:true});
  return out;
}

test('大脑进程崩了：编排器等网络后自动续跑，从当前步骤接着，不整步重来；次数、等待记进 run-status', async () => {
  const {code, status, log, prompts} = await runOrchestrator('crash1', {});
  assert.equal(code, 0); assert.equal(status.state, 'finished');
  assert.match(log, /自动续跑第 1 次/u);
  assert.match(prompts[1].dir, /自动续跑1$/u);
  assert.match(prompts[1].prompt, /# 接着做（大脑进程断了，自动续跑）/u);
  assert.match(prompts[1].prompt, /从第 0 步接着做|各步都做完了/u);
  assert.equal(status.network.自动续跑, 1);
  assert.equal(status.network.会话里网络续上, 2 + (prompts.length - 1), '每个会话里续上的次数累加');
  assert.ok(status.resumes.some(r => r.自动续跑 && /提前退出/u.test(r.why)));
});

test('大脑进程一直崩：自动续跑 3 次后按大脑出错停下', async () => {
  const {code, status, log, prompts} = await runOrchestrator('crash4', {CRASH_BRAIN_ALWAYS:'1'});
  assert.equal(code, 1); assert.equal(status.state, 'failed');
  assert.equal(prompts.length, 4, '第一次 + 自动续跑 3 次');
  assert.equal(status.network.自动续跑, 3);
  assert.match(log, /大脑出错，停止运行：agy 提前退出（退出码 1）（已自动续跑 3 次）/u);
});

// v2.9.22：agy 那句“There was a network issue connecting to the server, please try again.”（带不带 ⚠）也认成断网；只看最后一条、这一轮没交出结果才算
test('认法：network issue 带不带 ⚠ 都认；正文里长句提到 timed out 不算；交差后单独来的这句不算', () => {
  assert.ok(isNetworkLine(ISSUE) && isNetworkLine(ISSUE.replace(/^⚠\s*/u, '')) && isNetworkLine('⚠ The stream was interrupted.') && isNetworkLine('Service Unavailable'));
  assert.equal(isNetworkLine('这一镜素材加载 timed out 的情况我已经换了一段客户素材，'.repeat(12)), false, '长的正文不算');
  const M = (text, tools) => ({text, tools});
  assert.equal(turnBrokeByNetwork({messages:[M('好的我先看看', 0), M(ISSUE, 0)], tools:0}), true, '开工没多久收到');
  assert.equal(turnBrokeByNetwork({messages:[M('先读分镜', 0), M(ISSUE, 2)], tools:2}), true, '交差前收到');
  assert.equal(turnBrokeByNetwork({messages:[M('做到一半\n' + ISSUE, 1)], tools:1}), true, '做到一半和报错在同一条');
  assert.equal(turnBrokeByNetwork({messages:[M('这段 6 镜包装都存好了，大字 4 处、贴纸 1 张', 3), M(ISSUE, 3)], tools:3}), false, '交差后收到');
  assert.equal(turnBrokeByNetwork({messages:[M(ISSUE, 0)], tools:0, delivered:true}), false, '结构化结果交了就不算');
  assert.equal(turnBrokeByNetwork({messages:[M('活干完了', 2)], tools:2}), false);
  assert.equal(busyBackoffSeconds(0), 30); assert.equal(busyBackoffSeconds(1), 60); assert.equal(busyBackoffSeconds(4), 300); assert.equal(busyBackoffSeconds(9), 300);
});

for (const [kind, what] of [['early', '开工没多久就收到'], ['before', '交差前收到（不带 ⚠）']]) {
  test(`假事件流：${what}——当断网，在同一会话发“接着做”续上，不收工`, () => withEnv({AGY_NET_PROBE_MOCK:'up'}, async () => {
    const dir = tmp(kind);
    const r = await run(brainArgs(dir, [kind]));
    assert.equal(r.failed, null); assert.equal(r.text, '活干完了');
    assert.equal(r.network.softResumes, 1); assert.equal(seenOf(dir).filter(m => m.method === 'session/new').length, 1, '同一个会话');
    const asks = mainPrompts(dir); assert.equal(asks.length, 2); assert.match(asks[1], /^刚才网络断了，接着刚才的活往下做/u);
    assert.ok(linesOf(path.join(dir, 'timeline.jsonl')).some(e => e.type === 'network.resumed' && e.from === '回复里的网络报错' && /network issue/u.test(e.why)));
    fs.rmSync(dir, {recursive:true, force:true});
  }));
}

test('假事件流：交差后才收到这句——照常交差，不续', () => withEnv({AGY_NET_PROBE_MOCK:'up'}, async () => {
  const dir = tmp('after');
  const r = await run(brainArgs(dir, ['after']));
  assert.equal(r.failed, null); assert.equal(r.text, '活干完了', '交差的话照用，报错那句不当交付');
  assert.equal(r.network.resumes, 0); assert.equal(mainPrompts(dir).length, 1);
  fs.rmSync(dir, {recursive:true, force:true});
}));

test('回复里报断网续满 3 次还断：照旧报错交回（导演再按现在的规矩处理）', () => withEnv({AGY_NET_PROBE_MOCK:'up'}, async () => {
  const dir = tmp('cap');
  const r = await run(brainArgs(dir, Array(5).fill('early')));
  assert.match(r.failed, /^网络问题：回复里报网络断了，已经在同一会话续了 3 次，还是断/u);
  assert.equal(r.network.softResumes, 3); assert.equal(mainPrompts(dir).length, 4);
  fs.rmSync(dir, {recursive:true, force:true});
}));

test('服务端忙（Service Unavailable）：网络通着也先退避再续，30 秒起翻倍（单测调小）', () => withEnv({AGY_NET_PROBE_MOCK:'up', AGY_BUSY_BASE_SECONDS:'0.05', AGY_BUSY_MAX_SECONDS:'0.2'}, async () => {
  const dir = tmp('busy');
  const r = await run(brainArgs(dir, ['busy', 'busy']));
  assert.equal(r.failed, null); assert.equal(r.text, '活干完了');
  const busy = linesOf(path.join(dir, 'timeline.jsonl')).filter(e => e.type === 'network.busy');
  assert.deepEqual(busy.map(e => e.waitSeconds), [0.05, 0.1], '翻倍');
  fs.rmSync(dir, {recursive:true, force:true});
}));
