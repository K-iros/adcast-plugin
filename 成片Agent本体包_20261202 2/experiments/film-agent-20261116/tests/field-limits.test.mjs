// 单测（v2.9.25）：分镜里给下游看方向的几项有字数上限，代码数、超了存不进；元素的 content（生成要用）不限。用中性的假数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import {FIELD_LIMITS, fieldLimitProblems, limitNote} from '../tools/lib/field-limits.mjs';

const el = (over = {}) => ({kind:'图片', layer:'底', genre:'实拍', content:'一张桌子上放着一本打开的书，旁边有一杯水'.repeat(6), position:'居中，主体占三分之二', role:'交代场景', ...over});
const row = (over = {}, plan = {}) => ({shotId:'shot_001', text:'这是一句口播', audienceGets:'知道这是在哪', caseShot:'s001', plan:{effect:'一眼看到场景', device:'代入', weight:'visual', why:'先交代场景', elements:[el()], ...plan}, ...over});

test('短的都过；元素的 content 再长也不拦', () => {
  assert.deepEqual(fieldLimitProblems(row()), []);
});
test('超长的逐项报出来：哪一项、几个字、上限多少', () => {
  const p = fieldLimitProblems(row({audienceGets:'字'.repeat(FIELD_LIMITS.audienceGets.max + 5)}, {effect:'效'.repeat(FIELD_LIMITS.effect.max + 1), elements:[el({role:'作'.repeat(FIELD_LIMITS.role.max + 3)})]}));
  assert.equal(p.length, 3);
  assert.match(p[0], new RegExp(`audienceGets） ${FIELD_LIMITS.audienceGets.max + 5} 字，上限 ${FIELD_LIMITS.audienceGets.max} 字`, 'u'));
  assert.ok(p.some(x => /plan\.effect/u.test(x))); assert.ok(p.some(x => /^第 1 个元素：元素作用/u.test(x)));
});
test('字数按去掉空白数，标点也算；说明里写清上限', () => {
  assert.deepEqual(fieldLimitProblems(row({audienceGets:`${'字'.repeat(FIELD_LIMITS.audienceGets.max)}   `})), []);
  assert.match(limitNote('effect'), new RegExp(`不超过 ${FIELD_LIMITS.effect.max} 字`, 'u'));
});
