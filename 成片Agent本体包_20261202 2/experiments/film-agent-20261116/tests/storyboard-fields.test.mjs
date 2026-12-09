// 单测：分镜映射 v2.7 的两项——让人看懂的那一招（device，两边对得上，不一样要写原因）、观众第一眼看到什么（firstLook）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {rowProblems} from '../tools/lib/storyboard.mjs';

const side = extra => ({genre:'暗色概念与氛围场景', scene:'书堆', action:'压下来', technique:'书山压人', ...extra});
const row = mapping => ({shotId:'shot_001', audienceGets:'压力大', caseShot:'s001', mapping:{why:'学压迫感', ...mapping}});

test('device 和 firstLook 齐了、两边一样：通过', () => {
  assert.deepEqual(rowProblems(row({case:side({device:'比喻'}), ours:side({device:'比喻', composition:'低机位', firstLook:'一座书山压住一个学生，一看就是压力'})})), []);
});
test('缺 firstLook、device 不在五种里：拒', () => {
  const p = rowProblems(row({case:side({device:'示范'}), ours:side({device:'比喻', composition:'低机位'})}));
  assert.ok(p.some(x => /firstLook/u.test(x)));
  assert.ok(p.some(x => /mapping\.case\.device/u.test(x)));
});
test('两边的那一招不一样：要写 deviceWhy', () => {
  const m = {case:side({device:'夸张'}), ours:side({device:'代入', composition:'低机位', firstLook:'学生抱头'})};
  assert.ok(rowProblems(row(m)).some(x => /deviceWhy/u.test(x)));
  assert.deepEqual(rowProblems(row({...m, deviceWhy:'本片没有夸张素材，用代入接住同样的情绪'})), []);
});
