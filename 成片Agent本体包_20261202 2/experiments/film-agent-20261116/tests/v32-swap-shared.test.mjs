// 2026-11-30 复核第 5、6 条：换底起点只在 from-base.mjs 的 swapStarts 算一次（合成、叠层窗口、存叠层提示、合成过程、落实统计共用）；
// 句尾太短、合成时不换的换底，落实统计里不算底，单独列出原因。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v32-swap-shared-'));
process.env.AGENT_RUN_DIR = dir; process.env.AGENT_FILM_DIR = dir;
const {swapStarts, layerWindows, MIN_SWAP_FRAMES} = await import('../tools/lib/from-base.mjs');
const {baseSegments, phraseIndex} = await import('../tools/lib/studio-check.mjs');
const {actualAssembly} = await import('../tools/lib/assembly.mjs');

const chars = Array.from('甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉').map((character, i) => ({character, startFrame:i * 3}));
const al = {totalFrames:60, characters:chars};
const png = path.join(dir, 'a.png'); fs.writeFileSync(png, 'x');
const swap = (name, at) => ({name, element:name, file:png, fill:true, placement:'换底', at});
const card = (name, at) => ({name, element:name, file:png, box:{x:100, y:100, w:300, h:300}, at, placement:'画中画'});

test('swapStarts：真换的按起点先后排，最后一次离镜尾不到 15 帧的放进 dropped；at 对不上、落在第 0 帧的不算', () => {
  const layers = [swap('二', '申'), card('卡', '乙'), swap('一', '戊'), swap('对不上', '某某'), swap('开头', '甲')];
  const {kept, dropped} = swapStarts(layers, chars, 60, phraseIndex);
  assert.deepEqual(kept.map(x => [x.from, x.layer.name, x.index]), [[12, '一', 2]]);
  assert.deepEqual(dropped.map(x => [x.from, x.layer.name, x.index]), [[54, '二', 0]]);
  assert.equal(60 - dropped[0].from < MIN_SWAP_FRAMES, true);
});

test('合成的换底（baseSegments）和叠层窗口用的是同一份起点', () => {
  const layers = [card('卡', '乙'), swap('一', '戊'), swap('二', '申')];
  assert.deepEqual(baseSegments(layers, al).map(x => x.from), swapStarts(layers, chars, 60, phraseIndex).kept.map(x => x.from));
  assert.equal(layerWindows(layers, chars, 60, phraseIndex)[0].endFrame, 12, '卡片在真换的那次换底时退场，不看句尾不换的那次');
});

test('落实统计：句尾不换的换底不算底，列在“没换的换底”里写原因；没对齐配音时照写的算', () => {
  const state = (f, v) => { fs.mkdirSync(path.dirname(path.join(dir, 'state', f)), {recursive:true}); fs.writeFileSync(path.join(dir, 'state', f), JSON.stringify(v)); };
  state('visuals/shot_001.json', {kind:'image', file:png});
  state('layers/shot_001.json', {layers:[card('卡', '乙'), swap('中间换', '戊'), swap('句尾换', '酉')]});
  const before = actualAssembly('shot_001');
  assert.equal(before.底.length, 3, '还没对齐配音：照写的算（主画面 + 两次换底）');
  state('alignment/shot_001.json', al);
  const a = actualAssembly('shot_001');
  assert.deepEqual(a.底.map(b => b.元素 || 'main'), ['main', '中间换']);
  assert.equal(a.没换的换底.length, 1);
  assert.match(a.没换的换底[0].原因, /离镜尾 3 帧，不到 15 帧，合成时不换/u);
});
