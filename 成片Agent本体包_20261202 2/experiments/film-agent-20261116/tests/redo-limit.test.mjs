// 单测：重做次数上限（tools/lib/redo.mjs，生成工具提交前用同一个函数分配名额）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {filmRedosUsed, allocateRedos} from '../tools/lib/redo.mjs';

const h = n => Array.from({length:n}, (_, i) => ({file:`g${i}.mp4`}));

test('每镜成功生成次数减一加起来是全片已重做次数', () => {
  assert.equal(filmRedosUsed([h(1), h(3), h(0), h(2)]), 3);
});

test('全片重做到 10 次以后再重做被拒，第一次生成不受影响', () => {
  const historyOf = {shot_001:h(3), shot_002:h(3), shot_003:h(3), shot_004:h(3), shot_005:h(3), shot_006:h(1)}; // 已重做 10 次
  assert.equal(filmRedosUsed(Object.values(historyOf)), 10);
  const out = allocateRedos([{shot_id:'shot_006'}, {shot_id:'shot_007'}], historyOf, 10);
  assert.match(out[0]._filmRedoRefused, /上限 10 次/u);
  assert.match(out[0]._filmRedoRefused, /保留现有那版、换素材/u);
  assert.doesNotMatch(out[0]._filmRedoRefused, /代码渲染/u); // v2.7 起代码渲染下线
  assert.equal(out[1]._filmRedoRefused, undefined); // shot_007 没生成过，是第一次生成
});

test('还剩名额时，同一批里按顺序占，超出的拒', () => {
  const historyOf = {a:h(2), b:h(2), c:h(1), d:h(1)}; // 已重做 2 次，上限 3 → 还剩 1
  const out = allocateRedos([{shot_id:'c'}, {shot_id:'d'}], historyOf, 3);
  assert.equal(out[0]._filmRedoRefused, undefined);
  assert.ok(out[1]._filmRedoRefused);
});
