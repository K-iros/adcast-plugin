// 单测（v2.9.39 大字停留底线）：全片一个底线（装配表 limits.keyTextMinSeconds，默认 0.5 秒），不分案例、不分字数；
// 不够的代码自己补：往后补；往后补会出镜就往前挪、停到镜尾；整镜都不够长就去掉这处字。中性例子。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {fixKeyTextDwell, keyTextMinSeconds} from '../tools/lib/key-text-dwell.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const text = (id, display, start, end) => ({id, display, start, end});

test('底线读装配表，一个数，不分字数', () => {
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'environment.json'), 'utf8')).limits.keyTextMinSeconds, 0.5);
  assert.equal(keyTextMinSeconds(), 0.5);
});

test('0.3 秒的字往后补到 0.5 秒', () => {
  const texts = [text('text_001', '三个字', 30, 39)];
  const notes = fixKeyTextDwell(texts, 90, {fps:30, minSeconds:0.5});
  assert.deepEqual([texts[0].start, texts[0].end], [30, 45]);
  assert.match(notes[0], /只停 0\.30 秒，不到 0\.5 秒：结束往后补到第 45 帧/u);
});

test('在镜尾、往后补会出镜的，改往前挪、停到镜尾', () => {
  const texts = [text('text_001', '一句很长很长的话', 80, 90)];
  const notes = fixKeyTextDwell(texts, 90, {fps:30, minSeconds:0.5});
  assert.deepEqual([texts[0].start, texts[0].end], [75, 90]);
  assert.match(notes[0], /往后补会超出这一镜，开始往前挪到第 75 帧、停到镜尾/u);
});

test('整镜只有 0.4 秒放不下，去掉这处字；够长的不动', () => {
  const texts = [text('text_001', '短', 0, 12)];
  const notes = fixKeyTextDwell(texts, 12, {fps:30, minSeconds:0.5});
  assert.equal(texts.length, 0);
  assert.match(notes[0], /这一镜只有 0\.40 秒，放不下，去掉这处字/u);
  const ok = [text('text_001', '够长', 0, 30), text('text_002', '也够', 30, 60)];
  assert.deepEqual(fixKeyTextDwell(ok, 60, {fps:30, minSeconds:0.5}), []);
  assert.deepEqual(ok.map(t => [t.start, t.end]), [[0, 30], [30, 60]]);
});

test('存包装不再按案例分档拦：packaging.mjs 不读 dwellFloors、不再因停得短拒存', () => {
  const code = fs.readFileSync(path.join(ROOT, 'tools/packaging.mjs'), 'utf8');
  assert.doesNotMatch(code, /dwellFloor/u);
  assert.doesNotMatch(code, /大字停得太短，没存/u);
  assert.match(code, /fixKeyTextDwell\(texts, total/u);
});
