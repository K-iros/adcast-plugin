// 单测（v2.9.51，11/24 测试片第 0 步存总纲连续 3 次 Malformed function call）：
// 1. save_outline 可以分块存：part=film / part=paragraphs，按段号拼草稿，齐了整份检查、存成新版本；已有总纲时只交改的那块；整份给照旧可以。
// 2. agy 丢掉格式不对的工具调用时，大脑在同一会话里说清哪个工具没调上、怎么改，不收那次交付（假的 agy，不调模型）。
// 3. 交付关口没过起补救会话时，带上上一个会话做过的、存下的、被丢掉的那次调用原文。中性假数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {neutralCase, ROOT} from './fixtures/neutral-case.mjs';
import {malformedNames, unresolvedMalformed, malformedAdvice} from '../brains/agy-malformed.mjs';
import {carryOver, droppedCalls, lastSessionDir} from '../runtime/carry-over.mjs';
import {run} from '../brains/antigravity.mjs';

function calls(env, list) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, 'tools/workspace.mjs')], {cwd:ROOT, env, stdio:['pipe', 'pipe', 'inherit']});
    let buf = '', i = 0; const out = [];
    const next = () => { if (i >= list.length) { child.kill(); resolve(out); return; } const [name, args] = list[i]; i += 1; child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:i + 1, method:'tools/call', params:{name, arguments:args}})}\n`); };
    child.stdout.on('data', d => { buf += d; const ls = buf.split('\n'); buf = ls.pop();
      for (const l of ls) { const m = JSON.parse(l); if (m.id === 1) next(); else { out.push((m.result?.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n')); next(); } } });
    child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:1, method:'initialize', params:{protocolVersion:'2025-06-18'}})}\n`);
  });
}
const SCRIPT = {structure:'1 开场 → 2 讲法 → 3 收口', persuasionAndEmotion:'先抓再讲再收', narration:'过来人对学生说', hookCloseRhythm:'开头反常识，结尾催行动'};
const film = (groups = [{paragraphs:[1, 2, 3], pictures:'梗图讲道理'}]) => ({creativeStrategy:'测试打法', script:SCRIPT,
  pictureAndStoryboard:{strategy:'梗图为主', structure:groups, mix:'类型甲 七成、类型乙 三成', cutRule:'按意群硬切，平均每个画面两秒', style:'粗粝'}, packaging:'克制', music:'轻配乐', truthRules:['不编数字']});
const para = (no, extra = {}) => ({no, role:`作用${no}`, mainIdea:`主旨${no}`, caseParagraphs:['p01'], facts:[], visualMix:[{genre:'类型甲', share:1}], compositionDirection:'图片底为主', script:'学案例推进', visuals:'梗图', packaging:'克制', ...extra});

test('分块存：全片方向、几段、再几段，齐了才存成第 1 版；改版只交改的那块；坏的段当场退回；拼齐但整份没过草稿留着', async () => {
  const c = neutralCase({tag:'outline-chunks'}), run_ = path.join(c.dir, 'run');
  fs.mkdirSync(path.join(run_, 'state'), {recursive:true});
  fs.writeFileSync(path.join(run_, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', caseId:c.caseId, product:c.productId, steps:[0, 2]}}));
  try {
    const out = await calls(c.env(run_, {AGENT_NAME:'导演'}), [
      ['save_outline', {part:'film', film:film(), why:'初稿'}],
      ['read_outline', {}],
      ['save_outline', {part:'paragraphs', paragraphs:[para(1), para(2)], total_paragraphs:3, why:'初稿'}],
      ['save_outline', {part:'paragraphs', paragraphs:[para(3, {visualMix:[]})], why:'初稿'}],
      ['save_outline', {part:'paragraphs', paragraphs:[para(3)], why:'初稿'}],
      ['save_outline', {part:'paragraphs', paragraphs:[para(2, {mainIdea:'改过的主旨'})], why:'改第 2 段主旨'}],
      ['read_outline', {}],
      ['save_outline', {part:'film', film:film([{paragraphs:[1, 2], pictures:'只盖两段'}]), why:'改走法'}],
      ['save_outline', {outline:{film:film(), paragraphs:[para(1), para(2), para(3)]}, why:'整份给照旧能存'}],
      ['save_outline', {why:'什么都没给'}],
    ]);
    assert.match(out[0], /全片方向已存；分段一段都还没存/u, out[0]);
    assert.match(out[1], /还没有总纲.*总纲草稿：全片方向已存/u, out[1]);
    assert.match(out[2], /已有第 1、2 段，共 3 段，还差第 3 段/u, out[2]);
    assert.match(out[3], /这几段没存：[\s\S]*第 3 段没写画面题材组合/u, out[3]);
    assert.match(out[4], /总纲第 1 版（3 段）/u, out[4]);
    assert.ok(!fs.existsSync(path.join(run_, 'state', 'docs', 'outline-draft.json')), '存成版本后草稿清掉');
    assert.match(out[5], /总纲第 2 版（3 段）/u, '已有总纲时只交改的那一段就存成新版本');
    assert.match(out[6], /改过的主旨/u, out[6]); assert.match(out[6], /主旨1/u);
    assert.match(out[7], /总纲草稿拼齐了，但整份检查没过（草稿留着[\s\S]*按结构的画面走法/u, out[7]);
    assert.match(out[8], /总纲第 3 版（3 段）/u, out[8]);
    assert.ok(!fs.existsSync(path.join(run_, 'state', 'docs', 'outline-draft.json')), '整份存上后草稿也清掉');
    assert.match(out[9], /要么分块给（part="film"/u, out[9]);
  } finally { c.cleanup(); }
});

test('被 agy 丢掉的调用：认得出工具名；之后同一个工具调成功了算改好；改法里有分块存', () => {
  const text = '⚠ agent executor error: generating and executing: A response attempt was discarded because it contained an improperly formatted function call: Malformed function call: call:default_api:mcp_workspace_save_outline{outline:{film:{a: 甲}}}';
  assert.deepEqual(malformedNames(text), ['mcp_workspace_save_outline']);
  assert.deepEqual(unresolvedMalformed([{kind:'malformed', name:'mcp_workspace_save_outline'}, {kind:'malformed', name:'mcp_workspace_save_outline'}]), ['mcp_workspace_save_outline']);
  assert.deepEqual(unresolvedMalformed([{kind:'malformed', name:'mcp_a_b'}, {kind:'tool', name:'mcp_a_b', ok:true}]), [], '之后调成功了');
  assert.deepEqual(unresolvedMalformed([{kind:'tool', name:'mcp_a_b', ok:true}, {kind:'malformed', name:'mcp_a_b'}]), ['mcp_a_b'], '成功在前、丢掉在后的不算改好');
  assert.deepEqual(unresolvedMalformed([{kind:'malformed', name:'mcp_a_b'}, {kind:'tool', name:'mcp_a_b', ok:false}]), ['mcp_a_b'], '之后调了但失败');
  const advice = malformedAdvice(['mcp_workspace_save_outline', 'mcp_x_y']);
  assert.match(advice, /^刚才那次调用格式坏了，没存上，工具没坏[\s\S]*被 agy 整条丢掉了，工具没有执行[\s\S]*请把内容分成小块重新调用/u);
  assert.match(advice, /mcp_workspace_save_outline：总纲分块存：先 part="film"/u);
  assert.match(advice, /mcp_x_y：把参数拆小/u);
  assert.match(advice, /不要因为调不通就直接交付/u);
});

/** 最小的假 agy：第一轮回一条被丢掉的 save_outline 调用就交付；第二轮记下收到的话，回“改好存上了”。 */
function fakeAgy(dir) {
  const file = path.join(dir, 'fake-agy.mjs');
  fs.writeFileSync(file, `#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';
const seen = ${JSON.stringify(path.join(dir, 'prompts.jsonl'))};
const send = m => process.stdout.write(JSON.stringify(m) + '\\n');
const say = (id, text) => { send({jsonrpc:'2.0', method:'session/update', params:{sessionId:'s-1', update:{sessionUpdate:'agent_message_chunk', content:{type:'text', text}}}}); send({jsonrpc:'2.0', id, result:{stopReason:'end_turn', usage:{inputTokens:1, outputTokens:1}}}); };
let main = 0;
readline.createInterface({input:process.stdin}).on('line', line => { const m = JSON.parse(line);
  if (m.method === 'initialize') return send({jsonrpc:'2.0', id:m.id, result:{protocolVersion:1}});
  if (m.method === 'session/new') return send({jsonrpc:'2.0', id:m.id, result:{sessionId:'s-1', models:{availableModels:[{modelId:'gemini-4-neon-high'}]}}});
  if (m.method === 'session/set_model') return send({jsonrpc:'2.0', id:m.id, result:{}});
  if (m.method !== 'session/prompt') return;
  const ask = m.params.prompt[0].text;
  if (ask.startsWith('开工前先核对工具')) return say(m.id, '[]');
  main += 1; fs.appendFileSync(seen, JSON.stringify({main, ask}) + '\\n');
  if (main === 1) return say(m.id, '先存总纲\\n⚠ agent executor error: generating and executing: A response attempt was discarded because it contained an improperly formatted function call: Malformed function call: call:default_api:mcp_workspace_save_outline{outline:{film:{creativeStrategy: 甲}}}\\n\\n存不上，直接交付');
  return say(m.id, '改好存上了');
});`);
  fs.chmodSync(file, 0o755);
  return file;
}

test('大脑：一轮里有调用被 agy 丢掉、之后也没调成功，就在同一会话里说清哪个工具没调上、怎么改，不收那次交付', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-malformed-'));
  try {
    const r = await run({brain:{binary:fakeAgy(dir), model:'gemini-4-neon-high'}, instructions:'你是导演', prompt:'存总纲', runDir:dir, timeoutMs:30_000, servers:[]});
    assert.equal(r.failed, null, String(r.failed));
    assert.match(r.text, /改好存上了/u, '收的是改好以后那一轮的交付');
    const prompts = fs.readFileSync(path.join(dir, 'prompts.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(prompts.length, 2);
    assert.match(prompts[1].ask, /刚才那次调用格式坏了，没存上，工具没坏：你调 mcp_workspace_save_outline 时写出来的调用格式不对，被 agy 整条丢掉了/u);
    assert.match(prompts[1].ask, /part="film"/u);
    const events = fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8');
    assert.match(events, /工具调用格式坏了、被 agy 丢掉：mcp_workspace_save_outline（第 1 次补提示/u);
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
});

test('补救会话接着做：带上上一个会话交回的话、已经存下的（含总纲草稿）、调过的工具、被丢掉的那次调用原文', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-carry-')), st = path.join(dir, 'state');
  const write = (f, v) => { fs.mkdirSync(path.dirname(f), {recursive:true}); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v)); };
  try {
    write(path.join(dir, 'result.json'), {result:{summary:'查完了案例和素材，存总纲没存上'}});
    write(path.join(dir, 'acp-events.jsonl'), [
      {params:{update:{sessionUpdate:'agent_message_chunk', content:{type:'text', text:'⚠ agent executor error: … Malformed function call: call:default_api:mcp_workspace_save_outline{outline:{film:{creativeStrategy: 甲乙丙}}}'}}}},
      {params:{update:{sessionUpdate:'agent_message_chunk', content:{type:'text', text:'\n\n存不上'}}}}].map(x => JSON.stringify(x)).join('\n'));
    write(path.join(dir, 'calls.jsonl'), [{agent:'导演', server:'case', tool:'case_overview'}, {agent:'导演', server:'case', tool:'case_overview'}, {agent:'写手', server:'shots', tool:'set_script'}].map(x => JSON.stringify(x)).join('\n'));
    write(path.join(st, 'docs', 'outline-draft.json'), {film:{a:1}, paragraphs:{1:{no:1}, 2:{no:2}}, total:4});
    write(path.join(st, 'plan-numbers.json'), {paragraphs:[]});
    assert.equal(lastSessionDir(dir), dir, '还没有 session- 目录时上一个会话就是运行目录');
    fs.mkdirSync(path.join(dir, 'session-20261124-1335-补对照自评'));
    assert.equal(path.basename(lastSessionDir(dir)), 'session-20261124-1335-补对照自评');
    assert.deepEqual(droppedCalls(dir).map(d => [d.tool, d.raw]), [['mcp_workspace_save_outline', 'call:default_api:mcp_workspace_save_outline{outline:{film:{creativeStrategy: 甲乙丙}}}']]);
    const t = carryOver({runDir:dir, prevDir:dir});
    assert.match(t, /上一个会话最后交回的话：\n\n> 查完了案例和素材，存总纲没存上/u);
    assert.match(t, /总纲草稿：全片方向已存，分段已有第 1、2 段（共 4 段）/u);
    assert.match(t, /秒数和字数参照已经算过/u);
    assert.match(t, /case\.case_overview×2/u); assert.doesNotMatch(t, /set_script/u, '只数导演调的');
    assert.match(t, /查过的案例、产品、素材不用从头再查/u);
    assert.match(t, /上一个会话调 mcp_workspace_save_outline 时格式不对[\s\S]*creativeStrategy: 甲乙丙/u);
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
});

test('编排器：交付关口没过起补救会话时带上接着做的那一节；skill 写明总纲分块存', () => {
  const code = fs.readFileSync(path.join(ROOT, 'runtime/run.mjs'), 'utf8');
  assert.match(code, /carryOver\(\{runDir\}\)/u);
  assert.match(code, /\$\{carried\}\$\{gatePrompt\(gaps\)\}/u);
  assert.match(fs.readFileSync(path.join(ROOT, 'skills/case-0to1/SKILL.md'), 'utf8'), /总纲长（参数超过约 3000 字，一般都超）就分块存，先 part="film"/u);
});
