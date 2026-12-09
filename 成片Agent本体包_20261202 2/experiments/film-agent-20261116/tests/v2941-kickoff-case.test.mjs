// 单测（v2.9.41 开工材料按 11/23 案例拆解产物使用审计补）：脚本写手开工带案例每段的作用、写法、句式；分镜画师开工带案例的画面类型（叫法、样子、用在哪、
// 时长占比按代码量）和案例的切镜（总纲的切镜 + 案例卡的切镜规律）；脚本 skill 不再写一句写手做不到的“开工先读 case_transcript”。
// 中性假数据，假大脑把收到的任务原样交回（不调模型、不花钱）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {caseTranscriptText, caseVisualsText} from '../tools/lib/kickoff-case.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const write = (file, value) => { fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };
const CASE = {title:'测试案例', duration:6, spokenCharsPerSecond:5,
  shots:[{id:'s001', paragraph:'p01', start:0, end:2, seconds:2, asr:'第一句。', visualSystem:'类型甲'}, {id:'s002', paragraph:'p01', start:2, end:3, seconds:1, asr:'第二句。', visualSystem:'类型乙'},
    {id:'s003', paragraph:'p02', start:3, end:6, seconds:3, asr:'第三句。', visualSystem:'类型甲'}],
  composition:[{name:'类型甲', whatItLooksLike:'甲的样子', usedFor:'讲道理', sharePercent:99}, {name:'类型乙', whatItLooksLike:'乙的样子', usedFor:'给证据', sharePercent:1}],
  caseCard:{rhythm:{cutRule:'跟着短句硬切', fastSlow:'证据处放慢'}, paragraphs:[{id:'p01', role:'开场', howWritten:'先下结论再给证据', sentencePatterns:['【人群】最快的办法是【做法】', '你以为【误解】？其实【真相】']}, {id:'p02', role:'收口'}]}};
const FILM = {pictureOutline:{strategy:'策略甲', cutRule:'硬切，平均每个画面两秒'}};

test('写手：每段带作用、写法、句式，再给口播；没有拆解的段只给口播', () => {
  const t = caseTranscriptText(CASE);
  assert.match(t, /【p01】作用：开场\n写法：先下结论再给证据\n句式：1\. 【人群】最快的办法是【做法】 2\. 你以为【误解】？其实【真相】\n口播：第一句。第二句。/u);
  assert.match(t, /【p02】作用：收口\n口播：第三句。/u);
  assert.match(t, /学的是推进方式，不是要填的模板/u);
});

test('分镜画师：画面类型带叫法、样子、用在哪和代码量的占比（不用拆解估的数）；切镜带总纲的切镜和案例卡的切镜规律', () => {
  const t = caseVisualsText({caseValue:CASE, share:{类型甲:0.83, 类型乙:0.17}, film:FILM});
  assert.match(t, /- 类型甲（全片时长约 83%）：甲的样子；用在：讲道理/u);
  assert.match(t, /- 类型乙（全片时长约 17%）：乙的样子；用在：给证据/u);
  assert.ok(!t.includes('99%'));
  assert.match(t, /- 切镜：硬切，平均每个画面两秒\n- 切镜规律（案例卡）：怎么切：跟着短句硬切；快慢：证据处放慢/u);
  assert.match(caseVisualsText({caseValue:{...CASE, composition:[]}, film:{}}), /（案例没有画面类型说明）[\s\S]*切镜规律（案例卡）/u);
});

test('开工真的带上：分镜画师有画面类型和切镜，脚本写手有每段写法和句式（假大脑原样交回收到的任务）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-kickoff-case-')), caseId = `c-neutral-${process.pid}-${Math.random().toString(36).slice(2, 7)}`;
  write(path.join(dir, 'case', 'case.json'), CASE); write(path.join(dir, 'blueprint.json'), {film:FILM, paragraphs:[]});
  const env = JSON.parse(fs.readFileSync(path.join(ROOT, 'environment.json'), 'utf8'));
  env.brain = {...env.brain, adapter:'tests/fixtures/echo-brain.mjs'}; env.defaultBrain = 'codex';
  for (const a of Object.values(env.subagents)) if (a && typeof a === 'object') delete a.brain;
  env.cases = {[caseId]:{dir:path.join(dir, 'case'), blueprint:path.join(dir, 'blueprint.json')}};
  const envFile = path.join(ROOT, `.env-kickoff-case-test-${process.pid}.json`); fs.writeFileSync(envFile, JSON.stringify(env)); // 角色说明按装配表所在目录找
  const film = path.join(dir, 'film'); write(path.join(film, 'task.json'), {task:{playbook:'case-0to1', caseId, steps:[1, 2], review:false, paid:false, targetSeconds:6}});
  write(path.join(film, 'state', 'docs', 'outline.json'), {version:1, film:{}, paragraphs:[{no:1, role:'开场', mainIdea:'主旨', caseParagraphs:['p01']}]});
  const child = spawn(process.execPath, [path.join(ROOT, 'tools/subagents.mjs')], {cwd:ROOT, stdio:['pipe', 'pipe', 'inherit'],
    env:{...process.env, AGENT_ENV_FILE:envFile, AGENT_RUN_DIR:film, AGENT_FILM_DIR:film, AGENT_TASK_TYPE:'case-0to1', AGENT_NAME:'导演', AGENT_CALLS_FILE:'/dev/null'}});
  const waiters = new Map(); let buf = '', id = 0;
  child.stdout.on('data', d => { buf += d; const lines = buf.split('\n'); buf = lines.pop(); for (const l of lines) { try { const m = JSON.parse(l); waiters.get(m.id)?.(m); } catch {} } });
  const call = (name, args) => new Promise(resolve => { const i = ++id; waiters.set(i, m => resolve((m.result?.content || []).map(c => c.text).join('\n'))); child.stdin.write(JSON.stringify({jsonrpc:'2.0', id:i, method:'tools/call', params:{name, arguments:args}}) + '\n'); });
  try {
    const board = await call('run_subagent', {name:'storyboard-artist', reason:'按段写分镜', task:'写第 1 段', paragraph:1});
    assert.match(board, /## 案例的画面类型和切镜/u, board);
    assert.match(board, /- 类型甲（全片时长约 83%）：甲的样子/u, '占比是代码按每镜秒数量的');
    assert.match(board, /切镜规律（案例卡）：怎么切：跟着短句硬切/u);
    const writer = await call('run_subagent', {name:'script-writer', reason:'写脚本', task:'写全片'});
    assert.match(writer, /【p01】作用：开场\n写法：先下结论再给证据\n句式：1\./u, writer);
    assert.doesNotMatch(writer, /## 案例的画面类型和切镜/u, '写手不带画面类型');
  } finally { child.kill(); fs.rmSync(envFile, {force:true}); fs.rmSync(dir, {recursive:true, force:true}); fs.rmSync(path.join(ROOT, 'case-library', caseId), {recursive:true, force:true}); }
});

test('装配表和说明：分镜画师开 caseVisuals；脚本 skill 写清写手的案例材料在开工材料里', () => {
  const env = JSON.parse(fs.readFileSync(path.join(ROOT, 'environment.json'), 'utf8'));
  assert.equal(env.subagents['storyboard-artist'].autoContext.caseVisuals, true);
  const skill = fs.readFileSync(path.join(ROOT, 'skills/case-0to1/script.md'), 'utf8');
  assert.match(skill, /脚本交给写手写时，案例口播全文和每段的写法、句式由代码放进写手的开工材料（写手不开 case 工具）/u);
  assert.doesNotMatch(skill, /^开工先读 `case\.case_transcript`/mu);
  assert.match(fs.readFileSync(path.join(ROOT, 'roles/subagents/script-writer.md'), 'utf8'), /开工材料里带了案例每段的写法和句式/u);
});

test('v2.9.43：分镜画师的画面类型说明从 caseCard.visualTypes 取，有就不看 composition', () => {
  const t = caseVisualsText({caseValue:{...CASE, caseCard:{...CASE.caseCard, visualTypes:[{name:'类型甲', whatItLooksLike:'甲的新样子', usedFor:'新用在'}]}}, share:{类型甲:0.83}, film:FILM});
  assert.match(t, /- 类型甲（全片时长约 83%）：甲的新样子；用在：新用在/u);
  assert.doesNotMatch(t, /甲的样子|类型乙/u);
});

test('v2.9.44：每类画面带上代表镜头号，再说一句用 case_frames 按镜头号看截图；没有代表镜头就不说', () => {
  const vt = [{name:'类型甲', whatItLooksLike:'甲的样子', usedFor:'讲道理', referenceShots:['s001', {id:'s003'}]}, {name:'类型乙', whatItLooksLike:'乙的样子', usedFor:'给证据', referenceShots:[]}];
  const t = caseVisualsText({caseValue:{...CASE, caseCard:{...CASE.caseCard, visualTypes:vt}}, share:{类型甲:0.83, 类型乙:0.17}, film:FILM});
  assert.match(t, /- 类型甲（全片时长约 83%）：甲的样子；用在：讲道理；代表镜头：s001、s003\n/u);
  assert.match(t, /- 类型乙（全片时长约 17%）：乙的样子；用在：给证据\n/u, '没有代表镜头的不写');
  assert.match(t, /想看某类画面长什么样，用 case\.read（what=frames） 按这些代表镜头号取截图/u);
  assert.doesNotMatch(caseVisualsText({caseValue:CASE, film:FILM}), /case_frames/u, '旧案例没有代表镜头就不加这句');
});
