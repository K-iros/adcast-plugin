// 单测（v2.9.38 分镜过关即交生成）：分镜画师写了 origin=生成 和提示词的视频，这一镜存分镜过了关口就记进待交清单，
// 导演会话的生成工具服务定时取出来照 generate_videos 同一条路交（假的 Seedance，不连网络、不花钱），collect_videos 看得到谁交的、什么提示词。
// 覆盖：过关即交；真实来源要求的不交；超预算不交；提示词超长不交（存分镜时标出来）；任务不到第 3 步不交；同一个元素只自动交一次。中性假数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const write = (file, value) => { fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };
const lines = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);

function setup({steps = [0, 5], budget = 20} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-auto-')), st = path.join(dir, 'state');
  write(path.join(dir, 'case', 'case.json'), {title:'测试案例', duration:10, shots:[{id:'s001', paragraph:'p01', visualSystem:'案例题材', start:0, end:2, seconds:2, asr:'测试'}], caseCard:{paragraphs:[]}});
  write(path.join(dir, 'product.json'), {name:'测试产品', product:'测试', facts:[{id:'F1', text:'一共三节'}], rules:[]});
  const env = JSON.parse(fs.readFileSync(path.join(ROOT, 'environment.json'), 'utf8'));
  env.cases = {'c-test':{dir:path.join(dir, 'case')}}; env.products = {'p-test':{file:path.join(dir, 'product.json')}};
  write(path.join(dir, 'environment.json'), env);
  write(path.join(dir, 'task.json'), {task:{playbook:'case-0to1', caseId:'c-test', product:'p-test', steps, paid:true, budget:{seedanceYuan:budget}}});
  write(path.join(st, 'shots.json'), {fps:30, shots:[1, 2, 3].map(i => ({id:`shot_00${i}`, paragraph:1, text:`第${i}句测试口播`, startFrame:(i - 1) * 60, endFrame:i * 60, frames:60, seconds:2}))});
  const video = path.join(dir, 'clip.mp4'); spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=320x180:d=1', '-r', '30', video]);
  return {dir, st, env:{...process.env, AGENT_ENV_FILE:path.join(dir, 'environment.json'), AGENT_RUN_DIR:dir, AGENT_FILM_DIR:dir,
    AGENT_SEEDANCE_MOCK:path.join(ROOT, 'tests/fixtures/seedance-mock.mjs'), AGENT_SEEDANCE_MOCK_VIDEO:video, AGENT_SEEDANCE_MOCK_LOG:path.join(dir, 'mock-submits.jsonl')}};
}
const row = (shotId, element, extra = {}) => ({shotId, text:`第${shotId.slice(-1)}句测试口播`, audienceGets:'看懂这一句', caseShot:'s001',
  plan:{effect:'一眼看懂', device:'比喻', weight:'visual', why:'照案例', elements:[{kind:'视频', layer:'底', genre:'测试题材', content:'一个人在桌前写字', position:'全屏', role:'讲这一句', ...element}]}, ...extra});
const PROMPT = '暖光书桌前，一只手握笔在纸上快速写字，俯拍近景，手绘质感';

/** 起一个工具服务，按顺序调几个工具；pauseMs 是两次调用之间等多久（给定时取待交清单留时间）。 */
function calls(file, env, list, pauseMs = 0) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, file)], {cwd:ROOT, env, stdio:['pipe', 'pipe', 'inherit']});
    let buf = '', i = 0; const out = [];
    const next = () => { if (i >= list.length) { child.kill(); resolve(out); return; } const [name, args] = list[i]; i += 1; child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:i + 1, method:'tools/call', params:{name, arguments:args}})}\n`); };
    child.stdout.on('data', d => { buf += d; const ls = buf.split('\n'); buf = ls.pop();
      for (const l of ls) { const m = JSON.parse(l); if (m.id === 1) next(); else { out.push((m.result?.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n')); setTimeout(next, pauseMs); } } });
    child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:1, method:'initialize', params:{protocolVersion:'2025-06-18'}})}\n`);
  });
}
const saveAs = (env, rows) => calls('tools/workspace.mjs', {...env, AGENT_NAME:'storyboard-artist#02'}, [['save_storyboard', {shots:rows}]]).then(o => o[0]);

test('过关即交：写了生成的视频记进待交清单，生成工具服务取出来交，collect_videos 看得到谁交的、什么提示词；真实来源要求的、提示词超长的不交', async () => {
  const {dir, st, env} = setup();
  const saved = await saveAs(env, [row('shot_001', {origin:'生成', prompt:PROMPT}),
    row('shot_002', {origin:'生成', prompt:PROMPT}, {realSource:'必须用客户真实素材'}),
    row('shot_003', {origin:'生成', prompt:`${PROMPT}，${'细节'.repeat(60)}`})]);
  assert.match(saved, /已记下马上交[\s\S]*shot_001/u, saved);
  assert.match(saved, /shot_002[^\n]*真实来源要求，只能用客户素材/u);
  assert.match(saved, /shot_003[^\n]*生成提示词（elements\[\]\.prompt）\s*\d+ 字，上限 120 字/u);
  const reqs = lines(path.join(st, 'auto-generate.jsonl'));
  assert.deepEqual(reqs.map(r => [r.shotId, r.by, r.asLayer]), [['shot_001', 'storyboard-artist#02', false]]);
  // 再存一次同样的：同一个元素只自动交一次
  await saveAs(env, [row('shot_001', {origin:'生成', prompt:PROMPT})]);
  assert.equal(lines(path.join(st, 'auto-generate.jsonl')).length, 1);
  // 导演会话的生成工具服务：定时取出来交，collect_videos 收
  const got = (await calls('tools/generate.mjs', {...env, AGENT_NAME:'导演'}, [['estimate_generation', {shot_ids:['shot_001']}], ['collect_videos', {wait_seconds:60}]], 7000))[1];
  const submits = lines(path.join(dir, 'mock-submits.jsonl'));
  assert.equal(submits.length, 1, '只交了 shot_001');
  assert.match(submits[0].prompt, new RegExp(PROMPT.slice(0, 8), 'u'), '交的是画师写的提示词');
  assert.match(submits[0].prompt, /原创/u, '前面加了原创开头');
  assert.match(got, /"交的人": "storyboard-artist#02（分镜过关后代码自动交的）"/u, got);
  assert.match(got, /"提示词": "暖光书桌前/u);
  fs.rmSync(dir, {recursive:true, force:true});
});

test('超预算不交：账本上限照卡，假 Seedance 一次都没收到', async () => {
  const {dir, st, env} = setup({budget:1});
  await saveAs(env, [row('shot_001', {origin:'生成', prompt:PROMPT})]);
  assert.equal(lines(path.join(st, 'auto-generate.jsonl')).length, 1);
  const out = await calls('tools/generate.mjs', {...env, AGENT_NAME:'导演'}, [['estimate_generation', {shot_ids:['shot_001']}], ['collect_videos', {wait_seconds:30}]], 7000);
  assert.equal(lines(path.join(dir, 'mock-submits.jsonl')).length, 0);
  assert.match(out[1], /BUDGET_EXCEEDED|超预算/u, out[1]);
  fs.rmSync(dir, {recursive:true, force:true});
});

test('任务不做第 3 步不交；写了素材的不交', async () => {
  const {dir, st, env} = setup({steps:[0, 2]});
  const saved = await saveAs(env, [row('shot_001', {origin:'生成', prompt:PROMPT}), row('shot_002', {origin:'素材', clip:'clip-test'})]);
  assert.match(saved, /不做第 3 步/u, saved);
  assert.equal(lines(path.join(st, 'auto-generate.jsonl')).length, 0);
  fs.rmSync(dir, {recursive:true, force:true});
});
