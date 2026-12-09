// 单测（v2.9.52 根治“模型写坏调用”）：
// 1. 伪造一条 Malformed 事件：代码马上打断这一轮（session/cancel），在同一会话里补一句“刚才那次调用格式坏了、没存上、工具没坏、分成小块重新调用”，导演不会空着交付；
//    同一个工具连错 3 次，改法再切小。
// 2. 交付以后编排器可以在同一会话里接着追问（交付关口没过的清单），最多 2 次。
// 3. 分块存能拼齐，拼齐后的检查和整份存一样；全片方向也能分几次存；切镜可以按段分块交。大参数工具按大小分块（超过约 3000 字才拆），短参数一次交、不被要求拆。
// 中性假数据，假的 agy，不调模型、不花钱。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {run} from '../brains/antigravity.mjs';
import {neutralCase, ROOT} from './fixtures/neutral-case.mjs';

const MAL = name => `⚠ agent executor error: generating and executing: A response attempt was discarded because it contained an improperly formatted function call: Malformed function call: call:default_api:${name}{outline:{film:{a: 甲}}}`;

/** 按剧本走的假 agy：plan[i] 是第 i+1 次主提示怎么回。
 *  {wait:true, text}：先说 text（里面有被丢的调用），然后不收工，等 session/cancel 才以 cancelled 结束；
 *  {text}：说完就收工；{json}：交一段 JSON。每次主提示收到的话记在 prompts.jsonl，收到的 cancel 记在 cancels.jsonl。 */
function scriptedAgy(dir, plan) {
  const file = path.join(dir, 'fake-agy.mjs');
  fs.writeFileSync(file, `#!/usr/bin/env node
import fs from 'node:fs';
import readline from 'node:readline';
const plan = ${JSON.stringify(plan)}, P = ${JSON.stringify(path.join(dir, 'prompts.jsonl'))}, C = ${JSON.stringify(path.join(dir, 'cancels.jsonl'))};
const send = m => process.stdout.write(JSON.stringify(m) + '\\n');
const chunk = text => send({jsonrpc:'2.0', method:'session/update', params:{sessionId:'s-1', update:{sessionUpdate:'agent_message_chunk', content:{type:'text', text}}}});
const end = (id, stopReason = 'end_turn') => send({jsonrpc:'2.0', id, result:{stopReason, usage:{inputTokens:1, outputTokens:1}}});
let main = 0, waiting = null;
readline.createInterface({input:process.stdin}).on('line', line => { const m = JSON.parse(line);
  if (m.method === 'initialize') return send({jsonrpc:'2.0', id:m.id, result:{protocolVersion:1}});
  if (m.method === 'session/new') return send({jsonrpc:'2.0', id:m.id, result:{sessionId:'s-1', models:{availableModels:[{modelId:'gemini-4-neon-high'}]}}});
  if (m.method === 'session/set_model') return send({jsonrpc:'2.0', id:m.id, result:{}});
  if (m.method === 'session/cancel') { fs.appendFileSync(C, JSON.stringify({at:Date.now()}) + '\\n'); if (waiting != null) { const id = waiting; waiting = null; end(id, 'cancelled'); } return; }
  if (m.method !== 'session/prompt') return;
  const ask = m.params.prompt[0].text;
  if (ask.startsWith('开工前先核对工具')) { chunk('[]'); return end(m.id); }
  const step = plan[main] || plan.at(-1); main += 1;
  fs.appendFileSync(P, JSON.stringify({main, ask, at:Date.now()}) + '\\n');
  if (step.wait) { chunk(step.text); waiting = m.id; return; }
  chunk(step.json ? '\\u0060\\u0060\\u0060json\\n' + JSON.stringify(step.json) + '\\n\\u0060\\u0060\\u0060' : step.text); end(m.id);
});`);
  fs.chmodSync(file, 0o755);
  return file;
}
const readLines = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const SCHEMA = {type:'object', required:['ok']};

test('伪造一条 Malformed：代码马上打断这一轮、同一会话里补提示，不等它收工；导演改好以后才收交付', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-mal-'));
  try {
    const r = await run({brain:{binary:scriptedAgy(dir, [{wait:true, text:`先存总纲\n${MAL('mcp_workspace_save_outline')}`}, {json:{ok:true, 说:'分块存好了'}}]), model:'gemini-4-neon-high'},
      instructions:'你是导演', prompt:'存总纲', schema:SCHEMA, runDir:dir, timeoutMs:30_000, servers:[]});
    assert.equal(r.failed, null, String(r.failed));
    assert.deepEqual(r.result, {ok:true, 说:'分块存好了'});
    const prompts = readLines(path.join(dir, 'prompts.jsonl')), cancels = readLines(path.join(dir, 'cancels.jsonl'));
    assert.equal(cancels.length, 1, '一看到就发了 cancel，打断这一轮');
    assert.ok(cancels[0].at - prompts[0].at < 3000, '几秒内就打断');
    assert.equal(prompts.length, 2);
    assert.match(prompts[1].ask, /^刚才那次调用格式坏了，没存上，工具没坏[\s\S]*请把内容分成小块重新调用[\s\S]*mcp_workspace_save_outline：总纲分块存/u);
    assert.match(prompts[1].ask, /不要因为调不通就直接交付/u);
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
});

test('同一个工具连错 3 次，改法再切小；都错满了也不会空着收交付以外的东西（第 4 轮交付才收）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-mal3-'));
  try {
    const bad = {wait:true, text:MAL('mcp_workspace_save_storyboard')};
    const r = await run({brain:{binary:scriptedAgy(dir, [bad, bad, bad, {json:{ok:true}}]), model:'gemini-4-neon-high'}, instructions:'x', prompt:'存分镜', schema:SCHEMA, runDir:dir, timeoutMs:30_000, servers:[]});
    assert.equal(r.failed, null, String(r.failed));
    const prompts = readLines(path.join(dir, 'prompts.jsonl'));
    assert.equal(prompts.length, 4);
    assert.match(prompts[1].ask, /mcp_workspace_save_storyboard：一次少交几镜：每次 2–3 镜/u);
    assert.match(prompts[2].ask, /每次 2–3 镜/u);
    assert.match(prompts[3].ask, /mcp_workspace_save_storyboard：再切小：每次只存 1 镜/u, '连错第 3 次，改法再切小');
    assert.match(fs.readFileSync(path.join(dir, 'events.jsonl'), 'utf8'), /连错 3 次以上，改法再切小/u);
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
});

test('交付后在同一会话里追问：交付关口没过就把清单发回去，过了才收；最多追问 2 次', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-follow-'));
  try {
    let asked = 0;
    const r = await run({brain:{binary:scriptedAgy(dir, [{json:{ok:false}}, {json:{ok:true}}]), model:'gemini-4-neon-high'}, instructions:'x', prompt:'做第 0 步', schema:SCHEMA, runDir:dir, timeoutMs:30_000, servers:[],
      followUp:async value => { asked += 1; return value.ok ? null : '# 交付前检查没过\n- 第 0 步：还没有总纲'; }});
    assert.deepEqual(r.result, {ok:true});
    const prompts = readLines(path.join(dir, 'prompts.jsonl'));
    assert.equal(prompts.length, 2); assert.match(prompts[1].ask, /第 0 步：还没有总纲/u); assert.equal(asked, 2);
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-follow2-'));
  try {
    const r = await run({brain:{binary:scriptedAgy(dir2, [{json:{ok:false}}]), model:'gemini-4-neon-high'}, instructions:'x', prompt:'y', schema:SCHEMA, runDir:dir2, timeoutMs:30_000, servers:[], followUp:async () => '还没过'});
    assert.deepEqual(r.result, {ok:false}, '追问满 2 次就照收，交回编排器的关口（另起补救会话）');
    assert.equal(readLines(path.join(dir2, 'prompts.jsonl')).length, 3);
  } finally { fs.rmSync(dir2, {recursive:true, force:true}); }
});

function calls(file, env, list) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, file)], {cwd:ROOT, env, stdio:['pipe', 'pipe', 'inherit']});
    let buf = '', i = 0; const out = [];
    const next = () => { if (i >= list.length) { child.kill(); resolve(out); return; } const [name, args] = list[i]; i += 1; child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:i + 1, method:'tools/call', params:{name, arguments:args}})}\n`); };
    child.stdout.on('data', d => { buf += d; const ls = buf.split('\n'); buf = ls.pop();
      for (const l of ls) { const m = JSON.parse(l); if (m.id === 1) next(); else { out.push((m.result?.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n')); next(); } } });
    child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:1, method:'initialize', params:{protocolVersion:'2025-06-18'}})}\n`);
  });
}
const SCRIPT = {structure:'1 开场 → 2 讲法', persuasionAndEmotion:'先抓再讲', narration:'过来人', hookCloseRhythm:'开头反常识'};
const PICTURE = groups => ({strategy:'梗图为主', structure:groups, mix:'类型甲 七成', cutRule:'硬切，平均两秒', style:'粗粝'});
const para = (no, extra = {}) => ({no, role:`作用${no}`, mainIdea:`主旨${no}`, caseParagraphs:['p01'], facts:[], visualMix:[{genre:'类型甲', share:1}], compositionDirection:'图片底为主', script:'学推进', visuals:'梗图', packaging:'克制', ...extra});
const problemsOf = text => text.split('\n').filter(l => l.startsWith('- ')).sort();

test('分块存拼齐后的检查和整份存一样；全片方向也能分几次存（每次一两块）', async () => {
  const c = neutralCase({tag:'chunk-same'}), runA = path.join(c.dir, 'a'), runB = path.join(c.dir, 'b');
  for (const d of [runA, runB]) { fs.mkdirSync(path.join(d, 'state'), {recursive:true}); fs.writeFileSync(path.join(d, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', caseId:c.caseId, product:c.productId, steps:[0, 2]}})); }
  const badFilm = {creativeStrategy:'甲', script:SCRIPT, pictureAndStoryboard:PICTURE([{paragraphs:[1], pictures:'只盖第一段'}]), packaging:'克制', truthRules:['不编']};
  const paras = [para(1), para(2, {facts:['F9']})];
  try {
    const [whole] = await calls('tools/workspace.mjs', c.env(runA, {AGENT_NAME:'导演'}), [['save_outline', {outline:{film:badFilm, paragraphs:paras}, why:'初稿'}]]);
    const chunked = await calls('tools/workspace.mjs', c.env(runB, {AGENT_NAME:'导演'}), [
      ['save_outline', {part:'film', film:{creativeStrategy:'甲', script:SCRIPT}, why:'初稿'}],
      ['save_outline', {part:'film', film:{pictureAndStoryboard:badFilm.pictureAndStoryboard, packaging:'克制', truthRules:['不编']}, why:'初稿'}],
      ['save_outline', {part:'paragraphs', paragraphs:[paras[0]], total_paragraphs:2, why:'初稿'}],
      ['save_outline', {part:'paragraphs', paragraphs:[para(2)], why:'初稿'}],
    ]);
    assert.match(chunked[0], /全片方向已存一部分，还差「分镜与画面总纲」「包装总纲」「真实性底线」/u, chunked[0]);
    assert.match(chunked[1], /全片方向已存；分段一段都还没存/u, chunked[1]);
    assert.match(whole, /总纲没存/u);
    // 整份存查出的问题（走法没盖满 + 第 2 段事实不在资料里）：分块存时事实那条在交这段时就当场退回，拼齐后剩下的和整份存的同一条
    const [badPara] = await calls('tools/workspace.mjs', c.env(runB, {AGENT_NAME:'导演'}), [['save_outline', {part:'paragraphs', paragraphs:[paras[1]], why:'初稿'}]]);
    assert.match(badPara, /这几段没存：\n- 第 2 段的事实 F9 不在产品资料里/u);
    const wholeProblems = problemsOf(whole), chunkProblems = problemsOf(chunked[3]);
    assert.deepEqual(chunkProblems, wholeProblems.filter(p => !/事实 F9/u.test(p)), `整份：${wholeProblems.join(' | ')}\n分块：${chunkProblems.join(' | ')}`);
    assert.ok(chunkProblems.some(p => /按结构的画面走法/u.test(p)));
  } finally { c.cleanup(); }
});

test('切镜按段分块交：段没交齐只记草稿、说清还差哪段；交齐了才一起切，切成了草稿清掉', async () => {
  const c = neutralCase({tag:'cut-chunks'}), runDir = path.join(c.dir, 'run');
  fs.mkdirSync(path.join(runDir, 'state'), {recursive:true});
  fs.writeFileSync(path.join(runDir, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', caseId:c.caseId, product:c.productId, steps:[0, 2]}}));
  fs.writeFileSync(path.join(runDir, 'state', 'script.json'), JSON.stringify({version:1, paragraphs:['第一段的话。', '第二段的话。']}));
  try {
    const out = await calls('tools/shots.mjs', c.env(runDir, {AGENT_NAME:'导演'}), [
      ['cut_shots', {part:'paragraphs', shots:[{paragraph:1, text:'第一段的话。'}]}],
      ['cut_shots', {part:'paragraphs', shots:[{paragraph:2, text:'第二段的话。'}]}],
    ]);
    assert.match(out[0], /已交第 1 段的镜头，脚本共 2 段，还差第 2 段/u, out[0]);
    assert.doesNotMatch(out[1], /切镜草稿/u, '交齐了就往下切');
    assert.match(out[1], /"镜头数": 2/u, out[1]);
    assert.ok(!fs.existsSync(path.join(runDir, 'state', 'cut-draft.json')), '切成了草稿清掉');
  } finally { c.cleanup(); }
});

test('大参数工具的说明按大小分块：内容长（超过约 3000 字）才分几次交，短的一次交完；存分镜例外，画师照原来一段一次存、不套分块', () => {
  const desc = (file, name) => { const s = fs.readFileSync(path.join(ROOT, file), 'utf8'), i = s.indexOf(`{name:'${name}', description:`); assert.ok(i >= 0, `${file} ${name}`); return s.slice(i, i + 260); };
  for (const [file, name] of [['tools/footage.mjs', 'set_layers_batch'], ['tools/packaging.mjs', 'set_packaging_batch'],
    ['tools/images.mjs', 'generate_images'], ['tools/generate.mjs', 'generate_videos'], ['tools/subagents.mjs', 'start_subagents'], ['tools/subagents.mjs', 'run_subagents'], ['tools/shots.mjs', 'cut_shots'], ['tools/workspace.mjs', 'save_outline']]) {
    const d = desc(file, name);
    assert.match(d, /超过约 3000 字/u, name); assert.match(d, /短的(整条|整份)?一次/u, name); assert.doesNotMatch(d, /每次(只存|只查|派)? ?2–3/u, name);
  }
  for (const f of ['roles/subagents/packaging-artist.md', 'skills/case-0to1/packaging.md', 'skills/case-0to1/SKILL.md']) {
    const t = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.doesNotMatch(t, /每次 2–3 镜|一次交这一段|一次存好这段每一镜/u, f);
  }
  // 存分镜不套用分块（用户 11/24 定“不要改”）：画师照原来一段想完一次存，说明里不写分块，也不套“超过约 3000 字就分几次交”
  for (const name of ['save_storyboard', 'check_storyboard']) assert.doesNotMatch(desc('tools/workspace.mjs', name), /3000|2–3|分几次|分块/u, name);
  const artist = fs.readFileSync(path.join(ROOT, 'roles/subagents/storyboard-artist.md'), 'utf8');
  assert.match(artist, /一次存好这段每一镜/u); assert.doesNotMatch(artist, /3000|每想好 2–3 镜/u);
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'skills/case-0to1/storyboard.md'), 'utf8'), /3000|每想好 2–3 镜/u);
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'environment.json'), 'utf8')).subagents['storyboard-artist'].output, '用 workspace.save_storyboard 存这段每一镜；回复一段话：这段整体画面怎么设计、差距清单里还剩什么、哪里拿不准');
  assert.match(fs.readFileSync(path.join(ROOT, 'runtime/run.mjs'), 'utf8'), /followUp:gateFollowUp/u, '导演会话交付后在同一会话里查关口');
});

test('短参数一次交、不被要求拆：短总纲整份一次存上，短的切镜整条一次切完；没出错时大脑不插话，一轮就收交付', async () => {
  const c = neutralCase({tag:'short-once'}), runDir = path.join(c.dir, 'run');
  fs.mkdirSync(path.join(runDir, 'state'), {recursive:true});
  fs.writeFileSync(path.join(runDir, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', caseId:c.caseId, product:c.productId, steps:[0, 2]}}));
  fs.writeFileSync(path.join(runDir, 'state', 'script.json'), JSON.stringify({version:1, paragraphs:['第一段的话。', '第二段的话。']}));
  const film = {creativeStrategy:'甲', script:SCRIPT, pictureAndStoryboard:PICTURE([{paragraphs:[1, 2], pictures:'梗图'}]), packaging:'克制', truthRules:['不编']};
  try {
    const args = {outline:{film, paragraphs:[para(1), para(2)]}, why:'初稿'};
    assert.ok(JSON.stringify(args).length < 3000, '短总纲');
    const [saved] = await calls('tools/workspace.mjs', c.env(runDir, {AGENT_NAME:'导演'}), [['save_outline', args]]);
    assert.match(saved, /总纲第 1 版（2 段）/u, saved);
    const [cut] = await calls('tools/shots.mjs', c.env(runDir, {AGENT_NAME:'导演'}), [['cut_shots', {shots:[{paragraph:1, text:'第一段的话。'}, {paragraph:2, text:'第二段的话。'}]}]]);
    assert.match(cut, /"镜头数": 2/u, cut);
  } finally { c.cleanup(); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-noerr-'));
  try {
    const r = await run({brain:{binary:scriptedAgy(dir, [{json:{ok:true}}]), model:'gemini-4-neon-high'}, instructions:'x', prompt:'y', schema:SCHEMA, runDir:dir, timeoutMs:30_000, servers:[]});
    assert.deepEqual(r.result, {ok:true});
    assert.equal(readLines(path.join(dir, 'prompts.jsonl')).length, 1, '没出错就不插话，平时不多一个来回');
    assert.equal(readLines(path.join(dir, 'cancels.jsonl')).length, 0);
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
});
