// 单测：Antigravity 大脑（brains/antigravity.mjs 走 agy acp、brains/agy-gate.mjs、brains/agy-mcp-proxy.mjs）、按子 Agent 选大脑、脚本子 Agent 开关。不连网络，用假的 agy。
// 要起工具服务的几条用 tests/fixtures/neutral-case.mjs 搭的中性假案例和假产品，不读登记的真实案例。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {brainConfigFor, subagentsForTask} from '../runtime/assemble.mjs';
import {decide} from '../brains/agy-gate.mjs';
import {translate, flush, codexUsage, prepareWorkspace, acpServers, splitTool, parseJson, missingRequired, run} from '../brains/antigravity.mjs';
import {spokenForm, displayPairsFor} from '../tools/lib/spoken.mjs';
import {neutralCase} from './fixtures/neutral-case.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const env = JSON.parse(fs.readFileSync(path.join(ROOT, 'environment.json'), 'utf8'));
const tmp = tag => fs.mkdtempSync(path.join(os.tmpdir(), `film-agent-agy-${tag}-`));

test('选大脑（v2.9）：默认大脑是 Antigravity（Neon High），导演和所有子 Agent 都用它；codex 留在登记表，任务单或子 Agent 写 codex 能切回', () => {
  assert.equal(env.defaultBrain, 'antigravity');
  const d = brainConfigFor(env, {});
  assert.equal(d.adapter, 'brains/antigravity.mjs'); assert.equal(d.model, 'gemini-4-neon-high'); assert.equal(d.timeoutMinutes, 480);
  for (const name of ['storyboard-artist', 'film-reviewer', 'script-writer']) assert.equal(brainConfigFor(env, {}, env.subagents[name]).model, 'gemini-4-neon-high', name);
  assert.equal(brainConfigFor(env, {brain:'codex'}), env.brain, '任务单写 codex 切回本机 Codex');
  assert.equal(brainConfigFor(env, {}, {brain:'codex'}), env.brain);
  assert.equal(brainConfigFor(env, {}, {brain:'antigravity', model:'gemini-4-hydrogen-high'}).model, 'gemini-4-hydrogen-high');
  assert.throws(() => brainConfigFor(env, {}, {brain:'nope'}), /brains 里没有大脑 nope/u);
  assert.match(env.brain.binary, /codex/u, '工具内部的生图、小判断仍用本机 Codex');
});

test('脚本写手（v2.9）：默认开放、开关能关；只给存脚本、核事实、存文档，开工带案例原口播全文、产品事实、字数目标和总纲的全片创意策略、脚本总纲两块（v2.9.16），不带脚本 skill', () => {
  assert.ok(subagentsForTask(env, {playbook:'case-0to1', steps:[0, 1], review:false}).includes('script-writer'));
  assert.ok(!subagentsForTask(env, {playbook:'case-0to1', steps:[0, 1], review:false, scriptWriter:false}).includes('script-writer'));
  const sw = env.subagents['script-writer'];
  assert.deepEqual(sw.tools, ['shots', 'workspace'], 'v3.0：产品事实开工带上，核事实并进 set_script 的 dry_run，不再挂 product');
  assert.deepEqual(sw.expose.shots, ['set_script']);
  assert.deepEqual(sw.autoContext, {step:1, outlineParagraphs:true, caseTranscript:true, productFacts:true, targetChars:true, outlineBlocks:['creativeStrategy', 'script']}, 'v2.9.34 起还带总纲定的分段');
  assert.ok(!sw.autoContext.skills, '不带整份脚本 skill');
});

test('关口：只放行登记服务的 MCP 工具和 agy 自己会话的转存；终端、读写文件、浏览器、网页、子 Agent 一律拦', () => {
  const cfg = {servers:['workspace', 'case'], images:[], agyHome:'/h/agy'};
  const call = (name, args = {}, extra = {}) => decide({toolCall:{name, args}, ...extra}, cfg).ok;
  assert.equal(call('mcp_workspace_save_doc'), true);
  assert.equal(call('mcp_case_case_overview'), true);
  assert.equal(call('mcp_other_x'), false);
  assert.equal(call('read_file', {Path:'/h/agy/brain/c1/.system_generated/steps/5/media_0.png'}, {conversationId:'c1'}), true);
  assert.equal(call('read_file', {Path:'/h/agy/brain/c2/x.png'}, {conversationId:'c1'}), false);
  assert.equal(call('read_file', {Path:'/Users/x/secret.txt'}), false);
  for (const name of ['run_command', 'write_to_file', 'replace_file_content', 'open_browser_url', 'search_web', 'read_url_content', 'define_subagent', 'invoke_subagent', 'list_dir', 'grep_search']) assert.equal(call(name), false, name);
});

test('事件翻译：思考 → reasoning，回复 → agent_message，MCP 调用带上代理记下的结果，拦下的自带工具 → error', () => {
  const dir = tmp('tr'), results = path.join(dir, 'mcp-results.jsonl');
  fs.writeFileSync(results, `${JSON.stringify({server:'case', tool:'case_overview', content:[{type:'text', text:'16 段'}, {type:'image', file:'event-images/a.png'}]})}\n`);
  const st = {thought:'', message:'', lastMessage:'', seq:0, calls:{}, started:new Set(), finished:new Set(), servers:['case', 'workspace'], resultsFile:results, usedResults:new Set()};
  st.take = (server, tool) => { const rows = fs.readFileSync(results, 'utf8').trim().split('\n').map(l => JSON.parse(l)); const i = rows.findIndex((r, k) => !st.usedResults.has(k) && r.server === server && r.tool === tool); if (i < 0) return null; st.usedResults.add(i); return rows[i]; };
  const ups = [
    {sessionUpdate:'agent_thought_chunk', content:{type:'text', text:'先看案例'}},
    {sessionUpdate:'agent_thought_chunk', content:{type:'text', text:'有几段。'}},
    {sessionUpdate:'tool_call', toolCallId:'t1', name:'mcp_case_case_overview', args:{case_id:'x', toolSummary:'看案例'}, status:'in_progress'},
    {sessionUpdate:'tool_call_update', toolCallId:'t1', name:'mcp_case_case_overview', status:'completed'},
    {sessionUpdate:'tool_call', toolCallId:'t2', name:'run_command', args:{CommandLine:'ls'}, status:'in_progress'},
    {sessionUpdate:'tool_call_update', toolCallId:'t2', name:'run_command', status:'failed'},
    {sessionUpdate:'agent_message_chunk', content:{type:'text', text:'案例有 '}},
    {sessionUpdate:'agent_message_chunk', content:{type:'text', text:'16 段。'}},
  ];
  const out = [...ups.flatMap(u => translate(u, st)), ...flush(st)];
  assert.deepEqual(out.filter(e => e.item?.type === 'reasoning').map(e => e.item.text), ['先看案例有几段。']);
  const started = out.find(e => e.type === 'item.started');
  assert.deepEqual([started.item.server, started.item.tool, started.item.arguments], ['case', 'case_overview', {case_id:'x'}], '去掉 agy 加的 toolSummary');
  const done = out.find(e => e.type === 'item.completed' && e.item.type === 'mcp_tool_call');
  assert.equal(done.item.status, 'completed'); assert.equal(done.item.result.content[0].text, '16 段'); assert.equal(done.item.result.content[1].file, 'event-images/a.png');
  assert.ok(out.some(e => e.item?.type === 'error' && /run_command/u.test(e.item.message)));
  assert.equal(out.find(e => e.item?.type === 'agent_message').item.text, '案例有 16 段。'); assert.equal(st.lastMessage, '案例有 16 段。');
  assert.deepEqual(codexUsage({inputTokens:100, outputTokens:50, cachedReadTokens:300, thoughtTokens:40}), {input_tokens:400, cached_input_tokens:300, output_tokens:50, reasoning_output_tokens:40});
  assert.deepEqual(splitTool('mcp_workspace_save_doc', ['work', 'workspace']), {server:'workspace', tool:'save_doc'});
  assert.deepEqual(parseJson('好了\n```json\n{"a":1}\n```'), {a:1});
  fs.rmSync(dir, {recursive:true, force:true});
});

test('工作目录：git init 截住向上找规则，插件里只有关口；MCP 服务套代理、只在 session/new 里给', () => {
  const dir = tmp('ws'), ws = path.join(dir, 'workspace');
  prepareWorkspace({workspace:ws, runDir:dir, servers:[{name:'workspace'}]});
  assert.ok(fs.existsSync(path.join(ws, '.git', 'HEAD')), '真的 git 仓库');
  assert.ok(!fs.existsSync(path.join(ws, '.agents/plugins/film-agent/mcp_config.json')), '不写 MCP 配置文件');
  assert.match(JSON.parse(fs.readFileSync(path.join(ws, '.agents/plugins/film-agent/hooks.json'), 'utf8'))['film-agent-gate'].PreToolUse[0].hooks[0].command, /agy-gate\.mjs/u);
  const [s] = acpServers([{name:'workspace', command:'/usr/bin/node', args:['tools/workspace.mjs'], env:{AGENT_RUN_DIR:dir, EMPTY:undefined}}], dir);
  assert.match(s.args[0], /agy-mcp-proxy\.mjs$/u); assert.deepEqual(s.args.slice(1), ['/usr/bin/node', 'tools/workspace.mjs']);
  assert.ok(s.env.some(e => e.name === 'AGY_PROXY_SERVER' && e.value === 'workspace')); assert.ok(!s.env.some(e => e.name === 'EMPTY'));
  fs.rmSync(dir, {recursive:true, force:true});
});

// 小的真工具服务：tools/list 回几个工具（开工自检要用它列清单）
function tinyServer(dir, tools = [{name:'save_doc', description:'存文档', inputSchema:{type:'object'}}]) {
  const file = path.join(dir, `tiny-${tools.length}.mjs`);
  fs.writeFileSync(file, `import readline from 'node:readline';
const tools = ${JSON.stringify(tools)};
readline.createInterface({input:process.stdin}).on('line', l => { const r = JSON.parse(l); if (r.id !== undefined) process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:r.id, result:r.method === 'tools/list' ? {tools} : {}}) + '\\n'); });`);
  return {name:'workspace', command:process.execPath, args:[file], env:{}};
}

// 假的 agy acp：按 ACP 回 initialize / session/new / set_model / prompt；开工自检那一轮回 visible 里的工具名；
// 正式那一轮推一段思考、一次 MCP 调用（要权限）、一次终端（要权限），再交用量
// netBreaks：正式那几轮依次怎么断——'chunk' = 这一轮以 agy 的网络报错（⚠ API error … EOF）结束，'eof' = session/prompt 直接回错误 EOF；断完的下一轮照常做
function fakeAgy(dir, {promptError = null, jsonOnSecond = false, visible = ['mcp_workspace_save_doc', 'mcp_workspace_wait_job'], confirm = {}, netBreaks = [], finalText = '脚本存好了'} = {}) {
  const file = path.join(dir, 'fake-agy.mjs');
  fs.writeFileSync(file, `#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';
const seen = ${JSON.stringify(path.join(dir, 'seen.jsonl'))};
const send = m => process.stdout.write(JSON.stringify(m) + '\\n');
fs.appendFileSync(seen, JSON.stringify({argv:process.argv.slice(2), cwd:process.cwd()}) + '\\n');
let promptId = null, permAnswers = {}, prompts = 0;
const say = (id, text) => { send({jsonrpc:'2.0', method:'session/update', params:{sessionId:'s-1', update:{sessionUpdate:'agent_message_chunk', content:{type:'text', text}}}}); send({jsonrpc:'2.0', id, result:{stopReason:'end_turn', usage:{inputTokens:1, outputTokens:1}}}); };
readline.createInterface({input:process.stdin}).on('line', line => { const m = JSON.parse(line); fs.appendFileSync(seen, line + '\\n');
  if (m.method === 'initialize') return send({jsonrpc:'2.0', id:m.id, result:{protocolVersion:1}});
  if (m.method === 'session/new') return send({jsonrpc:'2.0', id:m.id, result:{sessionId:'s-1', models:{availableModels:[{modelId:'gemini-4-neon-xhigh'}, {modelId:'gemini-4-neon-high'}]}}});
  if (m.method === 'session/set_model') return send({jsonrpc:'2.0', id:m.id, result:{}});
  const ask = m.method === 'session/prompt' ? m.params.prompt[0].text : '';
  if (ask.startsWith('开工前先核对工具')) return say(m.id, JSON.stringify(${JSON.stringify(visible)}));
  if (ask.startsWith('下面这些工具你能直接调用吗')) return say(m.id, JSON.stringify(${JSON.stringify(confirm)}));
  if (m.method === 'session/prompt') { promptId = m.id; prompts += 1;
    ${jsonOnSecond ? `if (prompts === 2) { send({jsonrpc:'2.0', method:'session/update', params:{sessionId:'s-1', update:{sessionUpdate:'agent_message_chunk', content:{type:'text', text:'\\u0060\\u0060\\u0060json\\n{"delivered":true}\\n\\u0060\\u0060\\u0060'}}}}); return send({jsonrpc:'2.0', id:m.id, result:{stopReason:'end_turn', usage:{inputTokens:1, outputTokens:1}}}); }` : ''}
    ${promptError ? `return send({jsonrpc:'2.0', id:m.id, error:{code:429, message:${JSON.stringify(promptError)}}});` : ''}
    const brk = ${JSON.stringify(netBreaks)}[prompts - 1];
    if (brk === 'eof') return send({jsonrpc:'2.0', id:m.id, error:{code:-32603, message:'request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": EOF'}});
    if (brk === 'chunk') { send({jsonrpc:'2.0', method:'session/update', params:{sessionId:'s-1', update:{sessionUpdate:'agent_message_chunk', content:{type:'text', text:'做到一半\\n⚠ API error (attempt 4): request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": write: broken pipe\\n'}}}}); return send({jsonrpc:'2.0', id:m.id, result:{stopReason:'end_turn', usage:{inputTokens:1, outputTokens:1}}}); }
    const up = u => send({jsonrpc:'2.0', method:'session/update', params:{sessionId:'s-1', update:u}});
    up({sessionUpdate:'agent_thought_chunk', content:{type:'text', text:'想一想'}});
    up({sessionUpdate:'tool_call', toolCallId:'c1', name:'mcp_workspace_save_doc', args:{name:'x'}, status:'in_progress'});
    send({jsonrpc:'2.0', id:900, method:'session/request_permission', params:{sessionId:'s-1', toolCall:{name:'mcp_workspace_save_doc'}, options:[{optionId:'allow', kind:'allow_once'}, {optionId:'deny', kind:'reject_once'}]}});
    send({jsonrpc:'2.0', id:901, method:'session/request_permission', params:{sessionId:'s-1', toolCall:{name:'run_command'}, options:[{optionId:'allow', kind:'allow_once'}, {optionId:'deny', kind:'reject_once'}]}});
    return;
  }
  if (m.id === 900 || m.id === 901) { permAnswers[m.id] = m.result?.outcome?.optionId;
    if (Object.keys(permAnswers).length === 2) {
      fs.appendFileSync(seen, JSON.stringify({perm:permAnswers}) + '\\n');
      const up = u => send({jsonrpc:'2.0', method:'session/update', params:{sessionId:'s-1', update:u}});
      up({sessionUpdate:'tool_call_update', toolCallId:'c1', name:'mcp_workspace_save_doc', status:'completed'});
      up({sessionUpdate:'agent_message_chunk', content:{type:'text', text:${JSON.stringify(finalText)}}});
      send({jsonrpc:'2.0', id:promptId, result:{stopReason:'end_turn', usage:{inputTokens:10, outputTokens:6, cachedReadTokens:4, thoughtTokens:3}}});
    }
  }
});`);
  fs.chmodSync(file, 0o755);
  return file;
}
const seenOf = dir => fs.readFileSync(path.join(dir, 'seen.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));

test('整条跑一遍（假的 agy acp）：MCP 只在会话里给、只批 MCP 工具的权限、附图进提示、思考和用量落事件', async () => {
  const dir = tmp('run'), img = path.join(dir, 'ref.png');
  fs.writeFileSync(img, 'png');
  const r = await run({brain:{binary:fakeAgy(dir), model:'gemini-4-neon-xhigh'}, effort:'high', instructions:'你是脚本写手', prompt:'写脚本', runDir:dir, timeoutMs:30_000, images:[img],
    servers:[tinyServer(dir)]});
  assert.equal(r.failed, null); assert.equal(r.text, '脚本存好了'); assert.equal(r.session, 's-1');
  assert.deepEqual(r.usage, {input_tokens:15, cached_input_tokens:4, output_tokens:7, reasoning_output_tokens:3}, '含开工自检那一轮');
  const seen = seenOf(dir);
  assert.deepEqual(seen[0].argv, ['acp', '--sandbox', '--include-default-customizations=false']);
  assert.ok(!seen[0].argv.includes('--dangerously-skip-permissions'));
  assert.equal(fs.realpathSync(seen[0].cwd), fs.realpathSync(path.join(dir, 'workspace')));
  const newSession = seen.find(m => m.method === 'session/new');
  assert.deepEqual(newSession.params.mcpServers.map(s => s.name), ['workspace']);
  assert.equal(seen.find(m => m.method === 'session/set_model').params.modelId, 'gemini-4-neon-xhigh');
  const prompt = seen.filter(m => m.method === 'session/prompt').find(m => !m.params.prompt[0].text.startsWith('开工前先核对工具')).params.prompt;
  assert.equal(prompt[1].type, 'image'); assert.match(prompt[0].text, /mcp_workspace_save_outline/u);
  assert.deepEqual(seen.find(m => m.perm).perm, {900:'allow', 901:'deny'}, 'MCP 工具批，终端拒');
  const events = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.ok(events.some(e => e.item?.type === 'reasoning' && e.item.text === '想一想'));
  assert.ok(events.some(e => e.type === 'item.completed' && e.item?.type === 'mcp_tool_call' && e.item.tool === 'save_doc'));
  assert.ok(events.some(e => e.type === 'turn.completed' && e.usage?.reasoning_output_tokens === 3));
  fs.rmSync(dir, {recursive:true, force:true});
});

test('出错交回：额度不够之类的报错写进 failed，不卡住；模型不在清单里直接报', async () => {
  const dir = tmp('err');
  const r = await run({brain:{binary:fakeAgy(dir, {promptError:'weekly quota exceeded'}), model:'gemini-4-neon-xhigh'}, instructions:'x', prompt:'y', runDir:dir, timeoutMs:30_000, servers:[]});
  assert.match(r.failed, /weekly quota exceeded/u);
  const dir2 = tmp('err2');
  const r2 = await run({brain:{binary:fakeAgy(dir2), model:'gemini-9-nope'}, instructions:'x', prompt:'y', runDir:dir2, timeoutMs:30_000, servers:[]});
  assert.match(r2.failed, /没有模型 gemini-9-nope/u);
  fs.rmSync(dir, {recursive:true, force:true}); fs.rmSync(dir2, {recursive:true, force:true});
});

test('工具代理：超时（单测里 1 秒）先回“还在跑”，wait_job 取到原结果；每次交回的结果记进日志', async () => {
  const dir = tmp('proxy'), server = path.join(dir, 'slow.mjs'), log = path.join(dir, 'mcp-results.jsonl');
  fs.writeFileSync(server, `import readline from 'node:readline';
const send = m => process.stdout.write(JSON.stringify(m) + '\\n');
readline.createInterface({input:process.stdin}).on('line', line => { const r = JSON.parse(line);
  if (r.method === 'tools/list') return send({jsonrpc:'2.0', id:r.id, result:{tools:[{name:'slow', inputSchema:{type:'object'}}]}});
  if (r.method === 'tools/call') return setTimeout(() => send({jsonrpc:'2.0', id:r.id, result:{content:[{type:'text', text:'结果' + r.params.arguments.ms}, {type:'image', mimeType:'image/png', data:Buffer.from('png').toString('base64')}]}}), r.params.arguments.ms);
  send({jsonrpc:'2.0', id:r.id, result:{}}); });`);
  const p = spawn(process.execPath, [path.join(ROOT, 'brains/agy-mcp-proxy.mjs'), process.execPath, server], {env:{...process.env, AGY_PROXY_LIMIT_SEC:'1', AGY_PROXY_SERVER:'slowsvc', AGY_PROXY_LOG:log, AGY_PROXY_DIR:dir}});
  const waiters = new Map(); let buf = '';
  p.stdout.on('data', d => { buf += d; const lines = buf.split('\n'); buf = lines.pop(); for (const l of lines) { const m = JSON.parse(l); waiters.get(m.id)?.(m); } });
  const ask = (id, method, params) => new Promise(resolve => { waiters.set(id, resolve); p.stdin.write(JSON.stringify({jsonrpc:'2.0', id, method, params}) + '\n'); });
  assert.deepEqual((await ask(1, 'tools/list', {})).result.tools.map(t => t.name), ['slow', 'wait_job']);
  assert.equal((await ask(2, 'tools/call', {name:'slow', arguments:{ms:200}})).result.content[0].text, '结果200');
  const info = JSON.parse((await ask(3, 'tools/call', {name:'slow', arguments:{ms:1800}})).result.content[0].text);
  assert.equal(info.状态, '还在跑');
  assert.equal((await ask(4, 'tools/call', {name:'wait_job', arguments:{job_id:info.job_id}})).result.content[0].text, '结果1800');
  assert.equal((await ask(5, 'tools/call', {name:'wait_job', arguments:{job_id:info.job_id}})).result.isError, true, '取走以后任务号作废');
  const rows = fs.readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(rows.map(r => r.tool), ['slow', 'slow', 'wait_job', 'wait_job']);
  assert.equal(rows[0].server, 'slowsvc'); assert.equal(rows[0].content[1].type, 'image'); assert.ok(fs.existsSync(path.join(dir, rows[0].content[1].file)), '图存成文件');
  p.kill(); fs.rmSync(dir, {recursive:true, force:true});
});

test('结构化交付：回复里没有 JSON 就在同一会话再要一次，第二次给了就收；缺必填字段也算不合格', async () => {
  const dir = tmp('schema');
  const r = await run({brain:{binary:fakeAgy(dir, {jsonOnSecond:true}), model:'gemini-4-neon-high'}, instructions:'x', prompt:'y', schema:{type:'object', required:['delivered']}, runDir:dir, timeoutMs:30_000,
    servers:[tinyServer(dir)]});
  assert.equal(r.failed, null); assert.deepEqual(r.result, {delivered:true});
  assert.equal(seenOf(dir).filter(m => m.method === 'session/prompt').length, 3, '自检一轮 + 正式一轮 + 再要一次');
  assert.deepEqual(missingRequired({a:1}, {required:['a', 'b']}), ['b']);
  fs.rmSync(dir, {recursive:true, force:true});
});

test('字母念法：单独的英文字母转读音，缩写不转；转了的句子成对给字幕', () => {
  assert.equal(spokenForm('x大于零时，求k的最大值，AI 不转'), '艾克斯大于零时，求开的最大值，AI 不转');
  assert.deepEqual(displayPairsFor(['先看题。x大于零时，求k的最大值。', '没有字母。']), [{spoken:'艾克斯大于零时，求开的最大值。', display:'x大于零时，求k的最大值。'}]);
});

test('导演不自己存脚本：脚本交给写手时，导演存脚本被拒，写手能存', async () => {
  const dir = tmp('sw'), c = neutralCase({tag:'agy-sw'});
  fs.mkdirSync(path.join(dir, 'state'), {recursive:true});
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', product:c.productId, caseId:c.caseId, steps:[0, 1], review:false}}));  // 不给目标秒数：这条只测谁能存，字数关口见 v2934-step1
  const callTool = agent => new Promise(resolve => {
    const p = spawn(process.execPath, [path.join(ROOT, 'tools/shots.mjs')], {env:c.env(dir, {AGENT_NAME:agent, AGENT_CALLS_FILE:'/dev/null'})});
    let buf = ''; p.stdout.on('data', d => { buf += d; const l = buf.split('\n').find(x => x.includes('"id":2')); if (l) { p.kill(); resolve(JSON.parse(l)); } });
    p.stdin.write(JSON.stringify({jsonrpc:'2.0', id:1, method:'initialize', params:{}}) + '\n');
    p.stdin.write(JSON.stringify({jsonrpc:'2.0', id:2, method:'tools/call', params:{name:'set_script', arguments:{paragraphs:['第一段。', '第二段。'], facts:[[], []]}}}) + '\n');
  });
  try {
    const byDirector = await callTool('导演');
    assert.equal(byDirector.result.isError, true); assert.match(byDirector.result.content[0].text, /导演不自己存脚本/u);
    const byWriter = await callTool('script-writer#01');
    assert.ok(!byWriter.result.isError, JSON.stringify(byWriter.result));
  } finally { fs.rmSync(dir, {recursive:true, force:true}); c.cleanup(); }
});

test('开工自检（代码）：工具定义总量超过 agy 上限，不起会话，直接当环境错误交回', async () => {
  const dir = tmp('budget'), many = Array.from({length:260}, (_, i) => ({name:`t${i}`, description:'这是一个用来把工具表撑大的测试工具，说明写得长一点'.repeat(2), inputSchema:{type:'object', properties:{x:{type:'string'}}}}));
  const r = await run({brain:{binary:fakeAgy(dir), model:'gemini-4-neon-high'}, instructions:'x', prompt:'y', runDir:dir, timeoutMs:30_000, servers:[tinyServer(dir, many)]});
  assert.match(r.failed, /^环境错误：这次挂的工具定义合计约 \d+/u);
  assert.ok(!fs.existsSync(path.join(dir, 'seen.jsonl')), '没起 agy');
  fs.rmSync(dir, {recursive:true, force:true});
});

test('开工自检（模型）：模型列的清单少了工具，追问确认看不见，就当环境错误停下；追问说看得见就照常跑', async () => {
  const dir = tmp('selfcheck');
  const r = await run({brain:{binary:fakeAgy(dir, {visible:['mcp_workspace_wait_job'], confirm:{mcp_workspace_save_doc:false}}), model:'gemini-4-neon-high'}, instructions:'x', prompt:'y', runDir:dir, timeoutMs:30_000, servers:[tinyServer(dir)]});
  assert.match(r.failed, /环境错误：模型看不到这些工具（1 个）：mcp_workspace_save_doc/u);
  const dir2 = tmp('selfcheck2');
  const r2 = await run({brain:{binary:fakeAgy(dir2, {visible:['mcp_workspace_wait_job'], confirm:{mcp_workspace_save_doc:true}}), model:'gemini-4-neon-high'}, instructions:'x', prompt:'y', runDir:dir2, timeoutMs:30_000, servers:[tinyServer(dir2)]});
  assert.equal(r2.failed, null);
  fs.rmSync(dir, {recursive:true, force:true}); fs.rmSync(dir2, {recursive:true, force:true});
});

test('代理瘦身：大工具只留一句话说明和参数结构，tool_help 交回完整定义；小工具不动', async () => {
  const dir = tmp('compact'), big = {name:'set_big', description:'放一镜的包装。后面是很长的说明'.repeat(60), inputSchema:{type:'object', properties:{texts:{type:'array', description:'大字列表'.repeat(40), items:{type:'object', properties:{text:{type:'string', description:'字'}}}}}, required:['texts']}};
  const srv = tinyServer(dir, [big, {name:'small', description:'小', inputSchema:{type:'object'}}]);
  const p = spawn(process.execPath, [path.join(ROOT, 'brains/agy-mcp-proxy.mjs'), srv.command, ...srv.args], {env:{...process.env, AGY_PROXY_SERVER:'workspace'}});
  const waiters = new Map(); let buf = '';
  p.stdout.on('data', d => { buf += d; const lines = buf.split('\n'); buf = lines.pop(); for (const l of lines) { const m = JSON.parse(l); waiters.get(m.id)?.(m); } });
  const ask = (id, method, params) => new Promise(resolve => { waiters.set(id, resolve); p.stdin.write(JSON.stringify({jsonrpc:'2.0', id, method, params}) + '\n'); });
  const tools = (await ask(1, 'tools/list', {})).result.tools;
  assert.deepEqual(tools.map(t => t.name), ['set_big', 'small', 'tool_help', 'wait_job']);
  assert.match(tools[0].description, /^放一镜的包装。（完整说明和每个参数怎么填：先调 tool_help，name 填 set_big）$/u);
  assert.equal(tools[0].inputSchema.properties.texts.description, undefined); assert.deepEqual(tools[0].inputSchema.required, ['texts']);
  assert.equal(tools[1].description, '小');
  const help = await ask(2, 'tools/call', {name:'tool_help', arguments:{name:'set_big'}});
  assert.deepEqual(JSON.parse(help.result.content[0].text), big);
  p.kill(); fs.rmSync(dir, {recursive:true, force:true});
});

test('合成前包装关口：跑到第 4 步、分镜方案里有大字却没放包装也没写原因，check_ready 拒绝合成', async () => {
  const dir = tmp('gate'), c = neutralCase({tag:'agy-gate'});
  fs.mkdirSync(path.join(dir, 'state', 'docs'), {recursive:true});
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', caseId:c.caseId, steps:[4, 4]}}));
  fs.writeFileSync(path.join(dir, 'state', 'shots.json'), JSON.stringify({fps:30, shots:[{id:'shot_001', paragraph:1, text:'先看这道题', startFrame:0, endFrame:60, frames:60, seconds:2}]}));
  fs.writeFileSync(path.join(dir, 'state', 'docs', 'storyboard.json'), JSON.stringify({version:1, shots:{shot_001:{shotId:'shot_001', caseShot:'s001', plan:{effect:'x', device:'x', weight:'shared', elements:[{kind:'视频', layer:'底', content:'教室', role:'建立语境'}, {kind:'大字', layer:'叠层', content:'先看题', at:'先看', role:'点题'}], why:'x'}}}}));
  const reply = await new Promise(resolve => {
    const p = spawn(process.execPath, [path.join(ROOT, 'tools/compose.mjs')], {env:c.env(dir, {AGENT_NAME:'导演', AGENT_CALLS_FILE:'/dev/null'})});
    let buf = ''; p.stdout.on('data', d => { buf += d; const l = buf.split('\n').find(x => x.includes('"id":2')); if (l) { p.kill(); resolve(JSON.parse(l)); } });
    p.stdin.write(JSON.stringify({jsonrpc:'2.0', id:2, method:'tools/call', params:{name:'check_ready', arguments:{}}}) + '\n');
  });
  fs.rmSync(dir, {recursive:true, force:true}); c.cleanup();
  const out = JSON.parse(reply.result.content[0].text);
  assert.equal(out.能合成, false); assert.ok(out.问题.some(x => /包装担的大字、表情包没落实/u.test(x)), JSON.stringify(out.问题));
});

// v2.9.25：完整工具定义放得下（不超过上限的 FULL_SHARE）就整套不瘦身，模型直接看完整用法、不用调 tool_help；放不下照旧瘦身
test('工具清单：完整定义放得下就不瘦身、代理也不瘦身；放不下照旧瘦身加 tool_help', async () => {
  const {toolInventory, acpServers} = await import('../brains/antigravity.mjs');
  const dir = tmp('full'), big = {name:'set_big', description:'放一镜的包装。后面是很长的说明'.repeat(60), inputSchema:{type:'object'}};
  const small = toolInventory([tinyServer(dir, [big, {name:'small', description:'小工具', inputSchema:{type:'object'}}])], {preferFull:true});
  assert.equal(small.compact, false); assert.ok(!small.names.includes('mcp_workspace_tool_help')); assert.ok(small.total === small.fullTotal);
  assert.equal(toolInventory([tinyServer(dir, [big])]).compact, true, '不给 preferFull 照旧瘦身（别的入口不受影响）');
  const many = Array.from({length:230}, (_, i) => ({name:`t${i}`, description:'这是一个用来把工具表撑大的测试工具，说明写得长一点'.repeat(2), inputSchema:{type:'object'}}));
  const huge = toolInventory([tinyServer(dir, many)], {preferFull:true});
  assert.equal(huge.compact, true); assert.ok(huge.fullTotal > 16000 * 0.75);
  const envOf = (o) => Object.fromEntries(acpServers([tinyServer(dir)], dir, o)[0].env.map(e => [e.name, e.value]));
  assert.equal(envOf({compact:false}).AGY_COMPACT_ABOVE, '1000000000'); assert.equal(envOf().AGY_COMPACT_ABOVE, undefined);
  fs.rmSync(dir, {recursive:true, force:true});
});
