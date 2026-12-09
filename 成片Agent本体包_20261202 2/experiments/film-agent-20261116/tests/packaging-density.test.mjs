// 单测：包装密度和一镜多处大字的提示（v2.9.3，tools/lib/packaging-density.mjs）。只算只提示，不拦；音效默认不出声。
import test from 'node:test';
import assert from 'node:assert/strict';
import {wantsSound, shotHasSound, shotHasSticker, runsOf, filmDensity, sharedRun, duplicateHints, ourCounts, denser, frequencyVsCase} from '../tools/lib/packaging-density.mjs';

const text = (id, sound) => ({id, type:'text', text:'字', soundEffectId:sound ? 'sfx.a' : null});
const sticker = id => ({id, type:'sticker', stickerId:'st'});
const pk = (els, stickerSound = []) => ({resolved:{elements:els, stickerSound}});

test('音效默认不出声：只有明确给 true 才响', () => {
  assert.equal(wantsSound(undefined), false); assert.equal(wantsSound(false), false); assert.equal(wantsSound('true'), false); assert.equal(wantsSound(true), true);
});

test('有音效的镜头：带音效的大字或要了入场音效的贴纸都算；贴纸没要声音不算', () => {
  assert.equal(shotHasSound(pk([text('t1', true)])), true);
  assert.equal(shotHasSound(pk([text('t1', false), sticker('e1')], ['e1'])), true, '贴纸自带的入场音效也算音效');
  assert.equal(shotHasSound(pk([text('t1', false), sticker('e1')], [])), false);
  assert.equal(shotHasSound(null), false);
  assert.equal(shotHasSticker(pk([sticker('e1')])), true); assert.equal(shotHasSticker(pk([text('t1', true)])), false);
});

test('全片密度：建议按全片镜头数现算 1/3；超过的、连着 3 镜以上都有贴纸的标出来，只提示', () => {
  const ids = Array.from({length:12}, (_, i) => `s${i + 1}`);
  const has = {s1:pk([sticker('e')], ['e']), s2:pk([sticker('e')]), s3:pk([sticker('e')]), s4:pk([text('t', true)]), s6:pk([text('t', true)]), s9:pk([sticker('e')]), s10:pk([sticker('e')])};
  const d = filmDensity(ids, id => has[id]);
  assert.equal(d.有音效的镜头, '3/12（建议不超过 4）'); assert.equal(d.有贴纸的镜头, '5/12（建议不超过 4）');
  assert.deepEqual(d.连着有贴纸, ['s1–s3（连着 3 镜）'], '两镜连着不算扎堆');
  assert.ok(d.提示.some(x => /有贴纸的镜头 5 镜，超过建议的 4 镜/u.test(x)) && d.提示.some(x => /贴纸扎堆/u.test(x)));
  assert.match(d.说明, /不是硬上限/u);
  assert.equal(filmDensity(Array.from({length:90}, (_, i) => `x${i}`), () => null).counts.cap, 30);
  assert.equal(filmDensity(['a', 'b'], () => null).提示, undefined, '都没超就不给提示');
  assert.deepEqual(runsOf(['a', 'b', 'c', 'd', 'e'], id => id !== 'c', 2), [['a', 'b'], ['d', 'e']]);
});

test('同镜两处大字字面重合：有连续两个以上的字相同就提示可能意思重复；只重一个字、标点不算', () => {
  assert.equal(sharedRun('一大批人被出局', '出局了'), '出局');
  assert.equal(sharedRun('预习', '复习'), null, '只有一个字相同不算');
  assert.equal(sharedRun('对，错', '对 吗'), null, '标点和空格不算字'); assert.equal(sharedRun('出，局', '出局'), '出局');
  assert.equal(sharedRun('三步走', '第三步'), '三步');
  const hints = duplicateHints(['一大批人被出局', '出局了', '换个方法']);
  assert.equal(hints.length, 1); assert.match(hints[0], /「一大批人被出局」和「出局了」有相同的字「出局」，可能意思重复，确认一下/u);
  assert.deepEqual(duplicateHints(['直播', '回放']), []);
});

test('和案例的频率对照：全片每分钟音效、贴纸和镜头占比，按段每 10 秒并排；明显比案例密的标出来（音效在前），只提示', () => {
  // 本片两段各 3 镜、每镜 10 秒：第 1 段每镜一处响的大字（3 处），第 2 段一张不响的贴纸
  const shots = [1, 2, 3, 4, 5, 6].map(i => ({id:`s${i}`, paragraph:i <= 3 ? 1 : 2, seconds:10}));
  const pks = {s1:pk([text('t', true)]), s2:pk([text('t', true)]), s3:pk([text('t', true), sticker('e')], ['e']), s5:pk([sticker('e')])};
  const facts = {全片:{秒:120, 镜头数:12, 每分钟贴纸:1, 有贴纸的镜头占比:0.1, 每分钟音效:0.5, 音效:{处数:1, 有音效的镜头占比:0.1}},
    段:{c1:{秒:60, 镜头数:6, 每10秒贴纸:0.2, 贴纸数:1, 音效:{处数:4, 每10秒:0.67}}, c2:{秒:60, 镜头数:6, 每10秒贴纸:0, 贴纸数:0, 音效:{处数:0, 每10秒:0}}}};
  const combine = (fx, ids) => fx.段[ids[0]] || null;
  const v = frequencyVsCase({shots, packagingOf:id => pks[id], paragraphs:[{no:1, caseParagraphs:['c1']}, {no:2, caseParagraphs:['c2']}], facts, combine});
  assert.deepEqual(Object.keys(v.全片), ['音效', '贴纸'], '音效排在前面');
  assert.equal(v.全片.音效.本片每分钟, 4, '4 处音效（含贴纸自带的那处）/ 60 秒');
  assert.equal(v.全片.音效.案例每分钟, 0.5); assert.equal(v.全片.音效.本片有音效的镜头占比, 0.5); assert.equal(v.全片.贴纸.本片每分钟, 2);
  assert.deepEqual(v.每段[0].每10秒音效, {本片:1.33, 案例:0.67});
  assert.ok(v.明显比案例密.some(x => /^全片音效/u.test(x)) && v.明显比案例密.some(x => /^第 1 段音效比案例密/u.test(x)));
  assert.ok(!v.明显比案例密.some(x => /第 2 段贴纸/u.test(x)), '案例这段没有、本片只有 1 张，不标');
  assert.match(v.整体建议, /有音效的镜头 3\/6、有贴纸的镜头 2\/6（整体建议各不超过 1\/3，即 2 镜）/u);
  const one = frequencyVsCase({shots, packagingOf:id => pks[id], paragraphs:[{no:1, caseParagraphs:['c1']}, {no:2, caseParagraphs:['c2']}], facts, combine, only:2});
  assert.deepEqual(one.每段.map(r => r.段), [2]);
  assert.equal(denser(1, 0), true); assert.equal(denser(0.6, 0.5), false, '多不到一半不算'); assert.equal(denser(1.2, 0.8), false, '多出一半但每 10 秒不到 0.5 处不算');
  assert.deepEqual(ourCounts([{id:'s3', seconds:10}], id => pks[id]), {shots:1, seconds:10, sounds:2, stickers:1, soundShots:1, stickerShots:1});
});

test('每段额度：按案例对应段频率算，全片合起来不超过 1/3 镜头（按比例压，宁少勿多），每段不超过这段镜头数', async () => {
  const {paragraphQuota} = await import('../tools/lib/packaging-density.mjs');
  const shots = Array.from({length:12}, (_, i) => ({id:`s${i}`, paragraph:i < 4 ? 1 : i < 8 ? 2 : 3, seconds:2}));
  const facts = {段:{a:{音效:{每10秒:6}, 每10秒贴纸:3}, b:{音效:{每10秒:1}, 每10秒贴纸:0}, c:{音效:{每10秒:2}, 每10秒贴纸:1}}};
  const q = paragraphQuota({shots, paragraphs:[{no:1, caseParagraphs:['a']}, {no:2, caseParagraphs:['b']}, {no:3, caseParagraphs:['c']}], facts, combine:(f, ids) => f.段[ids[0]]});
  assert.deepEqual(q.map(r => [r.段, r.音效额度, r.贴纸额度]), [[1, 3, 2], [2, 0, 0], [3, 1, 1]]);
  assert.ok(q.reduce((a, r) => a + r.音效额度, 0) <= 4, '音效合起来不超过 1/3（12 镜 → 4）');
  assert.deepEqual(q.map(r => r.镜头数), [4, 4, 4]);
});
