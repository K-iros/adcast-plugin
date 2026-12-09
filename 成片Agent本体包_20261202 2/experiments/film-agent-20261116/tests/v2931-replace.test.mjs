// 单测（v2.9.31 同位接替）：一层写 replaces，念到 at 时在同一位置换上来、被接替的那层同时消失；
// 重叠按在屏时间算（一个消失了另一个才出现不算重叠）；报重叠时先提示“轮换用接替”；分镜元素的 replaces 结构检查。全用中性假数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {layerElements, resolveReplaces, phraseIndex} from '../tools/lib/studio-check.mjs';
import {compositionProblems} from '../tools/lib/composition.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const TEXT = '先看第一张图，再看第二张图，最后看第三张图';
const chars = Array.from(TEXT).map((character, i) => ({character, startFrame:i * 4}));
const total = chars.length * 4 + 10;
const box = {x:350, y:150, w:300, h:400};

test('replaces 找被接替的层：“上一层”跳过换底、按名字找前面的、一层只能被接替一次、要写 at', () => {
  const problems = [];
  const t = resolveReplaces([
    {name:'图一', placement:'画中画'},
    {name:'底二', placement:'换底', at:'第二'},
    {name:'图二', replaces:'上一层', at:'第二张'},
    {name:'图三', replaces:'图二', at:'第三张'},
  ], problems);
  assert.deepEqual(t, [null, null, 0, 2]);
  assert.deepEqual(problems, []);
  const bad = [];
  resolveReplaces([{name:'图一', placement:'画中画'}, {name:'图二', replaces:'图一', at:'第二张'}, {name:'图三', replaces:'图一', at:'第三张'}, {name:'图四', replaces:'没有这层', at:'最后'}, {name:'图五', replaces:'上一层'}], bad);
  assert.equal(bad.length, 3, bad.join('\n'));
  assert.match(bad.join('\n'), /已经被别的层接替过/u);
  assert.match(bad.join('\n'), /找不到/u);
  assert.match(bad.join('\n'), /接替要写 at/u);
});

test('3050 元素：被接替的层在接替层出现那一帧结束，连着接替一张接一张，没被接替的留到镜尾', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-replace-')), 'a.png'); fs.writeFileSync(file, 'x');
  const els = layerElements('shot_001', [
    {name:'图一', file, box},
    {name:'图二', file, box, at:'第二张', replacesIndex:0},
    {name:'图三', file, box, at:'第三张', replacesIndex:1},
    {name:'角落', file, box:{x:700, y:100, w:200, h:200}, at:'最后'},
  ], {totalFrames:total, characters:chars}).map(o => o.element);
  const at = phrase => chars[phraseIndex(chars, phrase).index].startFrame;
  assert.deepEqual(els.map(e => [e.startFrame, e.endFrame]), [[0, at('第二张')], [at('第二张'), at('第三张')], [at('第三张'), total], [at('最后'), total]]);
});

function setLayers(layers) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-replace-')), st = path.join(dir, 'state');
  fs.mkdirSync(path.join(st, 'images'), {recursive:true}); fs.mkdirSync(path.join(st, 'alignment'), {recursive:true}); fs.mkdirSync(path.join(st, 'visuals'), {recursive:true});
  for (const [id, color] of [['img-a', 'white'], ['img-b', 'gray'], ['img-c', 'yellow']]) {
    const img = path.join(dir, `${id}.png`); spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=${color}:s=600x800`, '-frames:v', '1', img]);
    fs.writeFileSync(path.join(st, 'images', `${id}.json`), JSON.stringify({id, file:img}));
  }
  const main = path.join(dir, 'main.png'); spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=black:s=1920x1080', '-frames:v', '1', main]);
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({task:{playbook:'case-0to1'}}));
  fs.writeFileSync(path.join(st, 'shots.json'), JSON.stringify({fps:30, shots:[{id:'shot_001', paragraph:1, text:TEXT, startFrame:0, endFrame:total, frames:total, seconds:total / 30}]}));
  fs.writeFileSync(path.join(st, 'alignment', 'shot_001.json'), JSON.stringify({totalFrames:total, characters:chars}));
  fs.writeFileSync(path.join(st, 'visuals', 'shot_001.json'), JSON.stringify({shotId:'shot_001', kind:'image', file:main, zoom:false}));
  const r = spawnSync(process.execPath, ['scripts/mcp-call.mjs', 'tools/footage.mjs', 'set_layers', JSON.stringify({shot_id:'shot_001', why:'三张图同一位置轮换', layers})], {cwd:ROOT, encoding:'utf8', timeout:60_000, env:{...process.env, AGENT_RUN_DIR:dir, AGENT_FILM_DIR:dir}});
  return {dir, st, out:r.stdout + r.stderr};
}

test('存叠层：三张图同一位置、不写接替，3050 检查拒，提示先说“轮换用接替”', () => {
  const r = setLayers([
    {name:'图一', element:'第一张图', image_id:'img-a', placement:'画中画', box},
    {name:'图二', element:'第二张图', image_id:'img-b', placement:'画中画', box, at:'第二张'},
  ]);
  assert.match(r.out, /叠层没存（3050 编译时会拒）/u, r.out);
  assert.match(r.out, /要一张接一张轮换，后一层写 replaces 接替前一层/u);
  assert.ok(!fs.existsSync(path.join(r.st, 'layers', 'shot_001.json')));
  fs.rmSync(r.dir, {recursive:true, force:true});
});

test('存叠层：写了接替就过 3050 同一套检查，框和摆法沿用被接替的，存下接替关系', () => {
  const r = setLayers([
    {name:'图一', element:'第一张图', image_id:'img-a', placement:'画中画', box},
    {name:'图二', element:'第二张图', image_id:'img-b', replaces:'上一层', at:'第二张'},
    {name:'图三', element:'第三张图', image_id:'img-c', replaces:'图二', at:'第三张'},
  ]);
  assert.match(r.out, /叠了 3 层画面/u, r.out);
  assert.match(r.out, /接替/u);
  const saved = JSON.parse(fs.readFileSync(path.join(r.st, 'layers', 'shot_001.json'), 'utf8')).layers;
  assert.deepEqual(saved.map(l => [l.placement, l.box?.x, l.replaces || null, l.replacesIndex ?? null]), [['画中画', 350, null, null], ['画中画', 350, '图一', 0], ['画中画', 350, '图二', 1]]);
  fs.rmSync(r.dir, {recursive:true, force:true});
});

test('存叠层：接替的 at 不能早于被接替那层出现', () => {
  const r = setLayers([
    {name:'图一', element:'第一张图', image_id:'img-a', placement:'画中画', box, at:'第三张'},
    {name:'图二', element:'第二张图', image_id:'img-b', replaces:'上一层', at:'第二张'},
  ]);
  assert.match(r.out, /接替的 at 要在被接替的「图一」出现之后/u, r.out);
  fs.rmSync(r.dir, {recursive:true, force:true});
});

test('分镜元素 replaces：只给叠层的视频、图片，要写 at，前面要有一个叠层画面', () => {
  const base = {kind:'纯色底', layer:'底', genre:'纯色', content:'黑底', position:'全屏', role:'托住画面'};
  const pic = extra => ({kind:'图片', layer:'叠层', content:'一张图', position:'正中', role:'讲这一句', ...extra});
  const comp = elements => ({effect:'一张接一张', device:'比喻', weight:'visual', why:'轮换', elements});
  const shot = {text:TEXT}, phraseIndex = (text, p) => ({index:text.indexOf(p), count:text.split(p).length - 1});
  assert.deepEqual(compositionProblems(comp([base, pic({}), pic({replaces:true, at:'第二张'})]), {shot, phraseIndex}), []);
  assert.match(compositionProblems(comp([base, pic({replaces:true, at:'第二张'})]), {shot, phraseIndex}).join(), /前面要有一个叠层画面/u);
  assert.match(compositionProblems(comp([base, pic({}), pic({replaces:true})]), {shot, phraseIndex}).join(), /依次接替要写 at/u);
  assert.match(compositionProblems(comp([base, pic({}), {kind:'大字', layer:'叠层', content:'字', position:'上', role:'点题', replaces:true, at:'第二张'}]), {shot, phraseIndex}).join(), /只给叠层的视频、图片/u);
});

test('同时在屏、左右对比的两张图照存左右：不提示、不改成接替，框照旧不能重叠', () => {
  const r = setLayers([
    {name:'对比左', element:'左边一张', image_id:'img-a', placement:'左右', box:{x:60, y:150, w:400, h:500}},
    {name:'对比右', element:'右边一张', image_id:'img-b', placement:'左右', box:{x:540, y:150, w:400, h:500}},
  ]);
  assert.match(r.out, /叠了 2 层画面/u, r.out);
  assert.doesNotMatch(r.out, /接替/u);
  const saved = JSON.parse(fs.readFileSync(path.join(r.st, 'layers', 'shot_001.json'), 'utf8')).layers;
  assert.deepEqual(saved.map(l => [l.placement, l.replaces ?? null]), [['左右', null], ['左右', null]]);
  fs.rmSync(r.dir, {recursive:true, force:true});
  const overlap = setLayers([
    {name:'对比左', element:'左边一张', image_id:'img-a', placement:'左右', box:{x:60, y:150, w:500, h:500}},
    {name:'对比右', element:'右边一张', image_id:'img-b', placement:'左右', box:{x:400, y:150, w:500, h:500}},
  ]);
  assert.match(overlap.out, /框重叠/u, '同时在屏的两层框重叠照旧拒');
  fs.rmSync(overlap.dir, {recursive:true, force:true});
});

test('案例骨架：同时在屏的起稿照旧同时在屏，前一张消失下一张才出现的才标接替', async () => {
  const {skeletonOf} = await import('../tools/lib/composition.mjs');
  const base = {kind:'纯色底', layer:'底', content:'底', from:0, to:3};
  const pic = (content, from, to) => ({kind:'图片', layer:'叠层', content, position:'正中', role:'讲这一句', box:{x:300, y:150, w:400, h:500}, from, to});
  const together = skeletonOf({effect:'对比', device:'反差', weight:'visual', elements:[base, pic('左', 0, 3), pic('右', 0.5, 3)]});
  assert.equal(together.起稿.filter(e => e.replaces).length, 0);
  assert.match(together.先后, /和上一张同时在屏/u);
  const swap = skeletonOf({effect:'轮换', device:'比喻', weight:'visual', elements:[base, pic('一', 0, 1), pic('二', 1, 2), pic('三', 2, 3)]});
  assert.equal(swap.起稿.filter(e => e.replaces).length, 2);
  assert.match(swap.先后, /接替上一张/u);
});
