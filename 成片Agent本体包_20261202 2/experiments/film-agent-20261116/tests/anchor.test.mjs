// 单测：大字出现时间的锚点（tools/lib/anchor.mjs，包装工具用同一个函数）。
import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveAnchor, cardinal, readingChars} from '../tools/lib/anchor.mjs';

const spoken = '题型再怎么变，底层都有模型，去年带出三十二位清北生。';
test('数字读法', () => {
  assert.equal(cardinal(32), '三十二'); assert.equal(cardinal(14000), '一万四千'); assert.equal(cardinal(108), '一百零八'); assert.equal(cardinal(10), '十');
  assert.ok(readingChars('32位清北生').has('三'));
});
test('原文大字：从大字第一个字出现', () => {
  const r = resolveAnchor({spoken, display:'清北生', phrase:'三十二位清北生', syncChar:'清'});
  assert.equal(Array.from(spoken)[r.index], '清'); assert.equal(r.original, true);
});
test('原文大字锚在句首被拒', () => {
  assert.throws(() => resolveAnchor({spoken, display:'清北生', phrase:'去年带出', syncChar:'去'}), /sync_char|第一个字/u);
});
test('改写大字：从开始念这件事的字出现；锚在句首被拒', () => {
  const r = resolveAnchor({spoken, display:'底层模型', phrase:'底层都有模型', syncChar:'底'});
  assert.equal(Array.from(spoken)[r.index], '底'); assert.equal(r.original, false);
  assert.throws(() => resolveAnchor({spoken, display:'底层模型', phrase:'题型再怎么变', syncChar:'题'}), /锚错了地方/u);
});
test('数字大字：32位清北生从“三”出现', () => {
  const r = resolveAnchor({spoken, display:'32位清北生', phrase:'三十二位', syncChar:'三'});
  assert.equal(Array.from(spoken)[r.index], '三');
  assert.throws(() => resolveAnchor({spoken, display:'32位清北生', phrase:'去年带出', syncChar:'去'}), /锚错了地方/u);
});
test('同一句里两处大字各自锚', () => {
  const a = resolveAnchor({spoken, display:'底层模型', phrase:'底层都有', syncChar:'底'}), b = resolveAnchor({spoken, display:'清北生', phrase:'位清北生', syncChar:'清'});
  assert.ok(b.index > a.index);
});
test('段落不唯一、不存在被拒', () => {
  assert.throws(() => resolveAnchor({spoken:'模型模型', display:'模型', phrase:'模型', syncChar:'模'}), /出现了 2 次/u);
  assert.throws(() => resolveAnchor({spoken, display:'模型', phrase:'没有这句', syncChar:'没'}), /不在这一镜口播里/u);
});
test('符号念法靠配音时的显示 / 念法对照', () => {
  const sp = '设艾弗艾克斯等于二', pairs = [{spoken:'设艾弗艾克斯等于二', display:'设f(x)=2'}];
  const r = resolveAnchor({spoken:sp, display:'f(x)', phrase:'艾弗艾克斯', syncChar:'艾', pairs});
  assert.equal(Array.from(sp)[r.index], '艾');
});
