// 单测（v2.9.23）：第 4 步只看包装预览、不单独渲染（用户 11/23 定）——交付关口第 4 步按“最后一次存包装之后有对照自评”查，不再要求先渲染；
// 第 5 步还是按最后一次合成查。不调模型、不渲染。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-delivery-')), st = path.join(dir, 'state');
fs.mkdirSync(st, {recursive:true});
fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', steps:[4, 5]}}));
process.env.AGENT_RUN_DIR = dir; process.env.AGENT_FILM_DIR = dir;
const {deliveryGaps, lastProductAt} = await import('../tools/lib/delivery.mjs');
const at = m => `2026-11-23T10:${String(m).padStart(2, '0')}:00.000Z`;
const put = (file, rows) => fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');

test('第 4 步：存了包装、之后用 compare_packaging 对照并记了自评就过，不用先渲染；之后又改了包装要再对照一轮', () => {
  put(path.join(st, 'packaging.jsonl'), [{at:at(1), shotId:'shot_001'}]);
  put(path.join(dir, 'calls.jsonl'), [{at:at(2), server:'compare', tool:'compare_packaging'}]);
  put(path.join(st, 'self-reviews.jsonl'), [{at:at(3), step:4, round:1, gaps:[]}]);
  assert.equal(lastProductAt(4), at(1));
  assert.deepEqual(deliveryGaps([4]), [], '没有成片也能交第 4 步');
  put(path.join(st, 'packaging.jsonl'), [{at:at(1), shotId:'shot_001'}, {at:at(4), shotId:'shot_002'}]);
  const g = deliveryGaps([4]);
  assert.equal(g.length, 1); assert.match(g[0], /^第 4 步：最后一版包装（10:04:00）之后没有用 compare\.compare_packaging 对照过/u);
});

test('第 4 步还没存过包装、第 5 步还没合成：分别说清；合成后第 5 步按最后一次合成查', () => {
  fs.rmSync(path.join(st, 'packaging.jsonl'));
  assert.match(deliveryGaps([4])[0], /^第 4 步：还没有存过包装/u);
  assert.match(deliveryGaps([5])[0], /^第 5 步：还没有合成出成片/u);
  fs.writeFileSync(path.join(st, 'film.json'), JSON.stringify({versions:[{version:'v1', at:at(5)}]}));
  put(path.join(dir, 'calls.jsonl'), [{at:at(6), server:'compare', tool:'compare_film'}]);
  put(path.join(st, 'self-reviews.jsonl'), [{at:at(7), step:5, round:1, gaps:[], outlineCheck:'对得上'}]);
  assert.deepEqual(deliveryGaps([5]), []);
});

// v2.9.27：任务里有第 3 步和第 5 步时，第 3 步收尾的全片画面自查和盲测合到第 5 步合成之后一次做
test('第 3、5 步都在：第 3 步不单独查；第 5 步合成后要有成片对照、全片画面对照、盲测，再记自评', () => {
  const run2 = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-delivery-35-'));
  // 用同一个模块（读的是第一个测试目录），换成在第一个目录里造数据
  fs.mkdirSync(st, {recursive:true});
  put(path.join(st, 'visuals.jsonl'), [{at:at(10), shotId:'shot_001'}]);
  fs.writeFileSync(path.join(st, 'film.json'), JSON.stringify({versions:[{version:'v1', at:at(20)}]}));
  put(path.join(dir, 'calls.jsonl'), [{at:at(21), server:'compare', tool:'compare_film'}]);
  put(path.join(st, 'self-reviews.jsonl'), [{at:at(22), step:5, round:1, gaps:[]}]);
  const g = deliveryGaps([3, 5]);
  assert.ok(!g.some(x => /^第 3 步/u.test(x)), '第 3 步不单独查');
  assert.ok(g.some(x => /第 5 步：最后一次合成（10:20:00）之后没有做全片画面对照/u.test(x)));
  assert.ok(g.some(x => /没有用 look\.look（source=blind）/u.test(x)));
  put(path.join(dir, 'calls.jsonl'), [{at:at(21), server:'compare', tool:'compare_film'}, {at:at(23), server:'compare', tool:'compare_visuals'}, {at:at(24), server:'look', tool:'blind_check'}]);
  assert.match(deliveryGaps([3, 5]).join('；'), /做了，但之后没有用 workspace\.record（kind=review）/u);
  put(path.join(st, 'self-reviews.jsonl'), [{at:at(25), step:5, round:1, gaps:[]}]);
  assert.deepEqual(deliveryGaps([3, 5]), []);
  // 任务只到第 3 步：照旧在第 3 步查
  assert.ok(deliveryGaps([3]).some(x => /^第 3 步/u.test(x)));
  fs.rmSync(run2, {recursive:true, force:true});
});

test.after(() => fs.rmSync(dir, {recursive:true, force:true}));
