// 2026-11-26 换底规则（美妆片 1330 的 shot_029、shot_090：句尾换底提前预告下一镜，本镜的画中画卡片还压在新底上，只露 6–13 帧就切走）：
// 换底那一刻之前的画面叠层一起退场（keep_after_swap 的留下）；句尾才换、新底停不到 0.5 秒（15 帧）的不换；大字贴纸不动。合成的元素窗口和 from_base 的窗口同一套。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {baseSegments, layerElements, phraseIndex} from '../tools/lib/studio-check.mjs';
import {layerWindows, MIN_SWAP_FRAMES} from '../tools/lib/from-base.mjs';

// 每字 3 帧：“甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉”共 20 字 60 帧
const chars = Array.from('甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉').map((character, i) => ({character, startFrame:i * 3}));
const al = {totalFrames:60, characters:chars};
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'v32-swap-')), file = path.join(tmp, 'a.png'); fs.writeFileSync(file, 'x');
const card = (name, at, extra = {}) => ({name, file, box:{x:100, y:100, w:300, h:300}, at, placement:'画中画', ...extra});
const swap = (name, at) => ({name, file, fill:true, placement:'换底', at});

test('句尾才换、新底停不到 15 帧的不换；够长的、镜头中间的照换', () => {
  assert.equal(MIN_SWAP_FRAMES, 15);
  assert.deepEqual(baseSegments([swap('中间', '庚')], al).map(x => x.from), [18], '第 18 帧换，停 42 帧');
  assert.deepEqual(baseSegments([swap('句尾', '酉')], al).map(x => x.from), [], '第 57 帧才换、只停 3 帧：不换');
  assert.deepEqual(baseSegments([swap('刚好', '癸')], {...al, totalFrames:42}).map(x => x.from), [27], '停 15 帧：照换');
  assert.deepEqual(baseSegments([swap('一', '戊'), swap('二', '申')], al).map(x => x.from), [12], '两次换底，最后一次太短只去掉它');
});

test('换底那一刻，之前的画面叠层一起退场；keep_after_swap 的留下；换底之后出现的照常留到镜尾', () => {
  const layers = [card('卡片', '乙'), card('留着', '丙', {keepAfterSwap:true}), swap('新底', '庚'), card('新卡', '壬')];
  const els = layerElements('shot_001', layers, al), by = n => els.find(e => e.name === n).element;
  assert.deepEqual([by('卡片').startFrame, by('卡片').endFrame], [3, 18], '换底那一帧退场');
  assert.equal(by('留着').endFrame, 60);
  assert.deepEqual([by('新卡').startFrame, by('新卡').endFrame], [24, 60]);
  assert.equal(els.length, 3, '换底的层不是元素');
});

test('不换的短换底，叠层也不退场', () => {
  const els = layerElements('shot_001', [card('卡片', '乙'), swap('句尾', '酉')], al);
  assert.equal(els[0].element.endFrame, 60);
});

test('接替照旧：接替层出现时被接替的消失，也不晚于换底', () => {
  const layers = [card('一', '乙'), card('二', '丁', {replacesIndex:0}), swap('新底', '庚')];
  const els = layerElements('shot_001', layers, al);
  assert.deepEqual(els.map(e => [e.element.startFrame, e.element.endFrame]), [[3, 9], [9, 18]]);
});

test('from_base 的窗口和合成的元素窗口一样', () => {
  const layers = [card('卡片', '乙'), card('留着', '丙', {keepAfterSwap:true}), swap('新底', '庚'), card('新卡', '壬'), swap('句尾', '酉')];
  const wins = layerWindows(layers, chars, 60, phraseIndex), els = layerElements('shot_001', layers, al);
  for (const e of els) { const j = layers.findIndex(l => l.name === e.name); assert.deepEqual([wins[j].startFrame, wins[j].endFrame], [e.element.startFrame, e.element.endFrame], e.name); }
});
