// 单测：分镜对照的统计（v2.7 修）。
// 1. 核心项“这段主要用的画面”只在新格式分镜（有 mapping）里算，和案例主要题材不一致才列；
// 2. 一段还一镜都没写（比如几个画师同时存、被盖掉了）不报错，列出还没写的镜头；
// 3. 几个分镜画师同时存分镜，各自那几镜都留得住（不互相覆盖）。
// 中性假数据：题材叫类型甲乙，存分镜用 tests/fixtures/neutral-case.mjs 搭的假案例，不读登记的真实案例。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {designStats, pictureStats, paragraphStats} from '../tools/lib/picture.mjs';
import {neutralCase, neutralShot} from './fixtures/neutral-case.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const caseShots = [
  {id:'s001', seconds:3, visualSystem:'类型甲', picture:'书堆压人', mediumHint:'生成'},
  {id:'s002', seconds:3, visualSystem:'类型甲', picture:'走廊', mediumHint:'生成'},
  {id:'s003', seconds:2, visualSystem:'类型乙', picture:'老师讲话', mediumHint:'真实'},
];
const row = (genre, scene) => ({mapping:{case:{genre:'类型甲'}, ours:{genre, scene}, why:'测试'}});

test('主要题材和案例一样：没有核心项', () => {
  const ours = [{id:'shot_001', seconds:3, row:row('类型甲', '书山')}, {id:'shot_002', seconds:2, row:row('类型乙', '讲台')}];
  assert.deepEqual(designStats(ours, caseShots).core, []);
});
test('主要题材和案例不一样：列一条核心项', () => {
  const ours = [{id:'shot_001', seconds:4, row:row('手写板书', '黑板')}, {id:'shot_002', seconds:2, row:row('类型甲', '书山')}];
  const core = designStats(ours, caseShots).core;
  assert.equal(core.length, 1);
  assert.match(core[0], /案例主要是「类型甲」.*本片主要是「手写板书」/u);
});
test('这段一镜都没写：不报错，用新格式统计，列出没写的镜头', () => {
  const rows = [{id:'shot_037', seconds:3, row:undefined}, {id:'shot_038', seconds:2, row:undefined}];
  const s = paragraphStats(rows, caseShots);
  assert.deepEqual(s.missing, ['shot_037', 'shot_038']);
  assert.deepEqual(s.core, []);
  assert.ok('各题材时长占比' in s.本片, '走的是新格式统计');
});
test('写了一部分：统计只算写了的，没写的单列', () => {
  const s = paragraphStats([{id:'shot_001', seconds:3, row:row('手写板书', '黑板')}, {id:'shot_002', seconds:2, row:undefined}], caseShots);
  assert.deepEqual(s.missing, ['shot_002']);
  assert.equal(s.本片.各题材时长占比.手写板书, 1);
  assert.equal(s.core.length, 1);
});
test('旧格式分镜（写画面素材、没有 mapping）：照旧统计，不报错', () => {
  const old = {materials:[{type:'video', source:'seedance', content:'书山压人'}]};
  const s = paragraphStats([{id:'shot_001', seconds:3, row:old}], caseShots);
  assert.ok('各类时长占比' in s.本片);
  assert.deepEqual(s.core, []);
  assert.doesNotThrow(() => pictureStats([], caseShots));
});

// ---- 同时存分镜 ----
function save(c, dir, agent, shots) {
  const args = JSON.stringify({shots:shots.map(id => ({shotId:id, text:`${id} 口播`, audienceGets:'测试', caseShot:'s001',
    mapping:{case:{genre:'类型甲', scene:'书堆', action:'压下来', technique:'书山压人', device:'比喻'},
      ours:{genre:'类型甲', scene:'书堆', action:'压下来', technique:'书山压人', device:'比喻', composition:'低机位', firstLook:'书山压住学生'}, why:'测试'}})), note:agent});
  return new Promise(resolve => {
    const child = spawn(process.execPath, ['scripts/mcp-call.mjs', 'tools/workspace.mjs', 'save_storyboard', args], {cwd:ROOT, env:c.env(dir)});
    let out = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { out += d; });
    child.on('close', code => resolve({code, out}));
  });
}

test('六个画师同时存分镜：每个人存的那几镜都在', async () => {
  const c = neutralCase({tag:'sb-lock', shots:[neutralShot('s001', 'p01', 0, 3, '类型甲'), neutralShot('s002', 'p01', 3, 6, '类型甲'), neutralShot('s003', 'p02', 6, 8, '类型乙')]});
  const dir = c.dir, st = path.join(dir, 'state');
  fs.mkdirSync(st, {recursive:true});
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', caseId:c.caseId}}));
  try {
  const groups = Array.from({length:6}, (_, g) => [1, 2, 3].map(k => `shot_${String(g * 3 + k).padStart(3, '0')}`));
  fs.writeFileSync(path.join(st, 'shots.json'), JSON.stringify({fps:30, shots:groups.flat().map((id, i) => ({id, paragraph:Math.floor(i / 3) + 1, text:`${id} 口播`, startFrame:i * 60, endFrame:(i + 1) * 60, seconds:2}))}));
  const results = await Promise.all(groups.map((ids, g) => save(c, dir, `画师${g + 1}`, ids)));
  for (const r of results) assert.equal(r.code, 0, r.out);
  const sb = JSON.parse(fs.readFileSync(path.join(st, 'docs', 'storyboard.json'), 'utf8'));
  assert.deepEqual(Object.keys(sb.shots).sort(), groups.flat().sort(), '有画师存的镜头被别人盖掉了');
  assert.equal(sb.version, 6);
  assert.ok(!fs.existsSync(path.join(st, '.storyboard.lock')), '锁要释放');
  } finally { c.cleanup(); }
});
