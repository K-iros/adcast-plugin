// 单测（v2.8 叠层画面）：口播里找字定出现时间、叠层变成 3050 图片元素、存叠层时用 3050 同一套检查（压字幕带、两层重叠拒，正常的存下）。
// 存叠层用 tests/fixtures/neutral-case.mjs 搭的中性假案例，不读登记的真实案例。
import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {phraseIndex, layerElements} from '../tools/lib/studio-check.mjs';
import {neutralCase} from './fixtures/neutral-case.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const chars = Array.from('看这些真实成绩，九成都提了二十分').map((character, i) => ({character, startFrame:i * 3}));

test('口播里找字：只出现一次才算，标点不管', () => {
  assert.deepEqual(phraseIndex(chars, '真实成绩'), {index:3, count:1});
  assert.equal(phraseIndex(chars, '成绩，九成').index, 5);
  assert.equal(phraseIndex(chars, '成').count, 2);
  assert.equal(phraseIndex(chars, '没有的字').index, -1);
});
test('叠层变成 3050 图片元素：念到那几个字时出现、留到镜尾、在字下面', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-layer-')), file = path.join(tmp, 'a.png'); fs.writeFileSync(file, 'x');
  const [o] = layerElements('shot_001', [{name:'成绩截图', file, box:{x:600, y:100, w:300, h:400}, at:'真实成绩', fit:'contain', frame:'media-frame.white-shadow.v1'}], {totalFrames:60, characters:chars});
  assert.equal(o.element.type, 'image');
  assert.equal(o.element.startFrame, 9);
  assert.equal(o.element.endFrame, 60);
  assert.equal(o.element.mediaFrameStyleId, 'media-frame.white-shadow.v1');
  assert.ok(o.element.z < 10);
  assert.equal(o.kind, 'image');
  fs.rmSync(tmp, {recursive:true, force:true});
});

const fx = neutralCase({tag:'v28-layers'});
after(() => fx.cleanup());
function setLayers(layers) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-layers-')), st = path.join(dir, 'state'), img = path.join(dir, 'score.png');
  fs.mkdirSync(path.join(st, 'images'), {recursive:true}); fs.mkdirSync(path.join(st, 'alignment'), {recursive:true});
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=white:s=600x800', '-frames:v', '1', img]);
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', caseId:fx.caseId}}));
  fs.writeFileSync(path.join(st, 'shots.json'), JSON.stringify({fps:30, shots:[{id:'shot_001', paragraph:1, text:'看这些真实成绩，九成都提了二十分', startFrame:0, endFrame:60, frames:60, seconds:2}]}));
  fs.writeFileSync(path.join(st, 'alignment', 'shot_001.json'), JSON.stringify({totalFrames:60, characters:chars}));
  fs.writeFileSync(path.join(st, 'images', 'img-test.json'), JSON.stringify({id:'img-test', file:img}));
  const main = path.join(dir, 'main.png'); spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x334455:s=1920x1080', '-frames:v', '1', main]);
  fs.mkdirSync(path.join(st, 'visuals'), {recursive:true}); fs.writeFileSync(path.join(st, 'visuals', 'shot_001.json'), JSON.stringify({shotId:'shot_001', kind:'image', file:main, zoom:true}));
  const r = spawnSync(process.execPath, ['scripts/mcp-call.mjs', 'tools/footage.mjs', 'set_layers', JSON.stringify({shot_id:'shot_001', why:'人物在讲，旁边要有成绩截图', layers})], {cwd:ROOT, encoding:'utf8', timeout:60_000, env:fx.env(dir)});
  return {dir, st, out:r.stdout + r.stderr};
}
const layer = extra => ({name:'成绩截图', element:'右边弹出的成绩截图', image_id:'img-test', placement:'画中画', box:{x:600, y:100, w:300, h:400}, at:'真实成绩', ...extra});

test('存叠层：压到底部字幕带、两层重叠、口播里找不到字，都不存并写明原因', () => {
  let r = setLayers([layer({box:{x:600, y:600, w:300, h:380}})]);
  assert.match(r.out, /叠层没存（3050 编译时会拒）/u); assert.match(r.out, /字幕带/u);
  assert.ok(!fs.existsSync(path.join(r.st, 'layers', 'shot_001.json')));
  fs.rmSync(r.dir, {recursive:true, force:true});
  r = setLayers([layer({}), layer({name:'第二张', box:{x:700, y:200, w:250, h:300}})]);
  assert.match(r.out, /框重叠/u);
  fs.rmSync(r.dir, {recursive:true, force:true});
  r = setLayers([layer({at:'没有的字'})]);
  assert.match(r.out, /at「没有的字」在这一镜口播里找不到/u);
  fs.rmSync(r.dir, {recursive:true, force:true});
});
test('存叠层：框没问题就存下，返回叠好后的预览', () => {
  const r = setLayers([layer({})]);
  assert.match(r.out, /叠了 1 层画面/u, r.out);
  assert.match(r.out, /\[图片 image\/jpeg/u);
  const saved = JSON.parse(fs.readFileSync(path.join(r.st, 'layers', 'shot_001.json'), 'utf8'));
  assert.equal(saved.layers[0].source.kind, 'image_gen');
  assert.equal(saved.layers[0].frame, 'media-frame.white-shadow.v1', '画中画默认白边投影');
  fs.rmSync(r.dir, {recursive:true, force:true});
});
