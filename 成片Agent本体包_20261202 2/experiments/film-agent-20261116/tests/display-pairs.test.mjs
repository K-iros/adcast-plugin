// 单测：字幕显示字替换（tools/lib/studio-film.mjs applyDisplayPairs）。一片几处要换时，前面换了字数会变，后面的位置要按换过的算。
import test from 'node:test';
import assert from 'node:assert/strict';
import {applyDisplayPairs, displaySegments} from '../tools/lib/studio-film.mjs';

const shot = (shotId, text, from) => ({shotId, asrText:text, characterAlignment:{asrText:text, characters:Array.from(text).map((c, i) => ({index:i, character:c, startFrame:from + i * 3, endFrame:from + i * 3 + 3, startSeconds:(from + i * 3) / 30, endSeconds:(from + i * 3 + 3) / 30}))}});
function film(texts) {
  let at = 0; const contentShots = texts.map((t, i) => { const s = shot(`shot_${i + 1}`, t, at); at += Array.from(t).length * 3; return s; });
  const all = contentShots.flatMap(c => c.characterAlignment.characters).map((c, i) => ({...c, index:i}));
  return {fullAsr:texts.join(''), contentShots, characterAlignment:{asrText:texts.join(''), characters:all}};
}

test('连续三镜各换一处，前一处字数变了，后面的不错位', () => {
  const m = film(['带了十年毕业班，', '二零二四年带出三十二位清北生。', '一万四千名学生平均提分二十分。', '整理出一百零八招数学模型。']);
  const r = applyDisplayPairs(m, [
    {spoken:'二零二四年带出三十二位清北生。', display:'2024年带出32位清北生。'},
    {spoken:'一万四千名学生平均提分二十分。', display:'14000名学生平均提分20分。'},
    {spoken:'整理出一百零八招数学模型。', display:'整理出108招数学模型。'}]);
  assert.deepEqual(m.contentShots.map(c => c.asrText), ['带了十年毕业班，', '2024年带出32位清北生。', '14000名学生平均提分20分。', '整理出108招数学模型。']);
  assert.equal(r.skipped.length, 0);
  assert.ok(r.applied.every(a => a.核对 === '字幕里是显示的那句'));
  assert.equal(m.characterAlignment.characters.map(c => c.character).join(''), m.contentShots.map(c => c.asrText).join(''));
  assert.equal(m.fullAsr, m.contentShots.map(c => c.asrText).join(''));
});
test('换的字时间落在原来那段里，前后的字不动', () => {
  const m = film(['一万四千名学生。']);
  const before = m.contentShots[0].characterAlignment.characters;
  applyDisplayPairs(m, [{spoken:'一万四千名学生。', display:'14000名学生。'}]);
  const after = m.contentShots[0].characterAlignment.characters;
  assert.equal(after[0].startFrame, before[0].startFrame);
  assert.ok(after[4].endFrame <= before[3].endFrame);
  assert.deepEqual(after.slice(5).map(c => [c.character, c.startFrame]), before.slice(4).map(c => [c.character, c.startFrame]));
});
test('v3.1.2 跨两镜的句子照样换：每个数字落在哪一镜就换哪一镜，两镜拼起来是整句显示的字', () => {
  const m = film(['开场一句，', '甲队二零二四年来了三十二位客人，', '一万四千张票卖了二十天。', '收尾。']);
  const r = applyDisplayPairs(m, [{spoken:'甲队二零二四年来了三十二位客人，一万四千张票卖了二十天。', display:'甲队2024年来了32位客人，14000张票卖了20天。'}]);
  assert.deepEqual(m.contentShots.map(c => c.asrText), ['开场一句，', '甲队2024年来了32位客人，', '14000张票卖了20天。', '收尾。']);
  assert.deepEqual(r.skipped, []);
  assert.deepEqual(r.applied.map(a => [a.from, a.to, a.shot]), [['二零二四', '2024', 'shot_2'], ['三十二', '32', 'shot_2'], ['一万四千', '14000', 'shot_3'], ['二十', '20', 'shot_3']]);
  assert.ok(r.applied.every(a => a.核对 === '字幕里是显示的那句'));
  assert.equal(m.characterAlignment.characters.map(c => c.character).join(''), m.contentShots.map(c => c.asrText).join(''));
  assert.equal(m.fullAsr, m.contentShots.map(c => c.asrText).join(''));
  // 每镜的时间不变：首字起点、末字终点和换之前一样，没换的字原样
  const fresh = film(['开场一句，', '甲队二零二四年来了三十二位客人，', '一万四千张票卖了二十天。', '收尾。']);
  m.contentShots.forEach((c, i) => {
    const a = c.characterAlignment.characters, b = fresh.contentShots[i].characterAlignment.characters;
    assert.equal(a[0].startFrame, b[0].startFrame); assert.equal(a.at(-1).endFrame, b.at(-1).endFrame);
    assert.ok(a.every((x, k) => k === 0 || x.startFrame >= a[k - 1].startFrame), '时间不倒退');
  });
  assert.deepEqual(m.contentShots[2].characterAlignment.characters.slice(5).map(c => c.character).join(''), '张票卖了20天。');
});
test('v3.1.2 一个数字本身被切在两镜中间：显示的字按两边念的字数比例分开，整句拼起来照样对', () => {
  const m = film(['来了二零二', '四年的客人。']);
  const r = applyDisplayPairs(m, [{spoken:'来了二零二四年的客人。', display:'来了2024年的客人。'}]);
  assert.deepEqual(m.contentShots.map(c => c.asrText), ['来了202', '4年的客人。']);
  assert.deepEqual(r.applied.map(a => a.shot), ['shot_1+shot_2']);
  assert.equal(r.applied[0].核对, '字幕里是显示的那句');
});
test('逐字对不上（这一镜的逐字和稿子不一样）就不换，记在跳过里', () => {
  const m = film(['一万四千名学生。']);
  m.contentShots[0].characterAlignment.characters[1].character = '方';
  const r = applyDisplayPairs(m, [{spoken:'一万四千名学生。', display:'14000名学生。'}]);
  assert.deepEqual(r.skipped, ['一万四千名学生。']);
});
test('displaySegments：只多不少的一段连上前一个相同的字换', () => {
  assert.deepEqual(displaySegments(Array.from('二十分'), Array.from('20分')), [{s0:0, s1:2, d0:0, d1:2}]);
  assert.deepEqual(displaySegments(Array.from('提分二十'), Array.from('提分20%')), [{s0:2, s1:4, d0:2, d1:5}]);
  assert.deepEqual(displaySegments(Array.from('甲乙'), Array.from('甲乙丙')), [{s0:1, s1:2, d0:1, d1:3}]);
});
