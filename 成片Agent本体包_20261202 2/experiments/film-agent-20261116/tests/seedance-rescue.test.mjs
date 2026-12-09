// 单测：Seedance 被拒分类和改写核对（tools/lib/seedance-rescue.mjs）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyRefusal, checkRewrite, downloadWithRetry} from '../tools/lib/seedance-rescue.mjs';

test('分类：含真人、版权、限流、其他', () => {
  assert.deepEqual(classifyRefusal("SEEDANCE_API_400:InputImageSensitiveContentDetected.PrivacyInformation:The request failed because the input image 'content[2]' may contain real person."), {kind:'real-person', contentIndex:2});
  assert.equal(classifyRefusal('The request failed because the output video may be related to copyright restrictions.').kind, 'copyright');
  assert.equal(classifyRefusal('SEEDANCE_API_429:TooManyRequests').kind, 'rate-limit');
  assert.equal(classifyRefusal('SEEDANCE_API_400:InvalidParameter'), null);
});
const before = '冷暗书桌前，一个高中男生低头看着练习纸皱眉，台灯侧光，写实摄影风格，中景';
const design = '冷暗书桌，男生低头看练习纸，皱眉';
test('改写核对：合格的通过', () => {
  assert.deepEqual(checkRewrite({before, after:'冷暗书桌前，一个高中男生低头看着练习纸皱眉，台灯侧光，纪实摄影质感，中景', design}), []);
});
test('改写核对：去掉人物、换媒介、原样、丢要点都拦', () => {
  assert.ok(checkRewrite({before, after:'冷暗书桌上放着练习纸，台灯侧光，写实摄影风格，中景', design}).some(p => /人物/u.test(p)));
  assert.ok(checkRewrite({before, after:'冷暗书桌前，一个高中男生低头看着练习纸皱眉，台灯侧光，卡通插画风格，中景', design}).some(p => /媒介/u.test(p)));
  assert.ok(checkRewrite({before, after:before, design}).some(p => /没有任何改动/u.test(p)));
  assert.ok(checkRewrite({before, after:'明亮操场上，一个高中男生在跑步，写实摄影风格，远景', design}).some(p => /要点/u.test(p)));
});

test('下载：第一次断网、重查任务拿到新地址后下好', async () => {
  const tried = [], waits = [];
  const r = await downloadWithRetry({url:'u1', delays:[5, 15, 30], sleep:async ms => { waits.push(ms); }, requery:async () => 'u2',
    download:async url => { tried.push(url); if (tried.length === 1) throw new Error('fetch failed'); }});
  assert.deepEqual(r, {ok:true, attempts:2});
  assert.deepEqual(tried, ['u1', 'u2']);
  assert.deepEqual(waits, [5]);
});
test('下载：几次都失败返回 ok:false，重查出错时用原地址', async () => {
  const tried = [];
  const r = await downloadWithRetry({url:'u1', delays:[1, 1], sleep:async () => {}, requery:async () => { throw new Error('查不到'); },
    download:async url => { tried.push(url); throw new Error('fetch failed'); }});
  assert.equal(r.ok, false);
  assert.equal(r.attempts, 3);
  assert.deepEqual(tried, ['u1', 'u1', 'u1']);
});
