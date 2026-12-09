// 单测（v2.8 画面）：参考图按题材选、生图（要求、读字比对、工具整条走一遍，用假的生图）、缓推不抖和模糊底、叠层画面、总纲题材组合。
// 生图整条走用 tests/fixtures/neutral-case.mjs 搭的中性假案例（带每镜一张灰图当参考截图），不读登记的真实案例。
import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {styleRefCandidates} from '../tools/lib/style-ref.mjs';
import {normalizeText, textCheck, imagePrompt} from '../tools/lib/image-gen.mjs';
import {normalizeClip, jitterOf} from '../tools/lib/media.mjs';
import {outlineProblems} from '../tools/lib/outline.mjs';
import {outlineMixCore, paragraphStats} from '../tools/lib/picture.mjs';
import {neutralCase, neutralShot} from './fixtures/neutral-case.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmpDir = tag => fs.mkdtempSync(path.join(os.tmpdir(), `film-agent-v28-${tag}-`));

// ---- 参考图按题材选 ----
const caseShots = [
  {id:'s001', paragraph:'p01', visualSystem:'暗色概念'}, {id:'s002', paragraph:'p01', visualSystem:'线稿漫画'}, {id:'s003', paragraph:'p01', visualSystem:'课堂实拍'},
  {id:'s004', paragraph:'p02', visualSystem:'线稿漫画'}, {id:'s005', paragraph:'p02', visualSystem:'课堂实拍'}, {id:'s006', paragraph:'p03', visualSystem:'截图证据'},
];
test('参考图：引的那一镜题材相同就用它', () => {
  assert.equal(styleRefCandidates({ourGenre:'线稿漫画', requested:'s002', caseShots, paragraphIds:['p01']})[0].caseShotId, 's002');
});
test('参考图：题材不同，先在案例对应段里找同题材、离引的那一镜最近的', () => {
  const c = styleRefCandidates({ourGenre:'课堂实拍', requested:'s001', caseShots, paragraphIds:['p01']});
  assert.equal(c[0].caseShotId, 's003');
  assert.match(c[0].why, /s001 是「暗色概念」，本镜是「课堂实拍」，换成案例对应段里题材相同的 s003/u);
  assert.equal(c[1].caseShotId, 's005', '对应段之后才轮到别的段');
});
test('参考图：对应段没有，到别的段找；案例没有这类画面就不附', () => {
  assert.equal(styleRefCandidates({ourGenre:'截图证据', requested:'s001', caseShots, paragraphIds:['p01']})[0].caseShotId, 's006');
  assert.deepEqual(styleRefCandidates({ourGenre:'手写板书', requested:'s001', caseShots, paragraphIds:['p01']}), []);
  assert.equal(styleRefCandidates({ourGenre:null, requested:'s001', caseShots})[0].caseShotId, 's001', '分镜没写题材就用引的那一镜');
});

// ---- 生图：要求和读字比对 ----
test('读字比对：上标、减号、空格写法不同算一样，错一个字不算', () => {
  assert.equal(normalizeText('x² − 4x + 3 = 0'), normalizeText('x^2-4x+3=0'));
  assert.equal(textCheck(['x²−4x+3=0', '答案：x=1 或 x=3'], [{required:'x²−4x+3=0', seen:'x^2-4x+3=0'}, {required:'答案：x=1 或 x=3', seen:'答案:x=1或x=3'}]).通过, true);
  const bad = textCheck(['x²−4x+3=0'], [{required:'x²−4x+3=0', seen:'x²−4x+8=0'}]);
  assert.equal(bad.通过, false);
  assert.equal(bad.逐条[0].读到, 'x²−4x+8=0');
});
test('生图要求：有准确文字写清一字不差、其余不出字；附参考图时写清只学画风', () => {
  const p = imagePrompt({prompt:'木桌上摊开的作业本', exactText:['x²−4x+3=0'], ref:{file:'/tmp/ref.jpg', colorWords:'偏暗、低饱和'}, rules:['人物不露正脸']});
  assert.match(p, /「x²−4x\+3=0」/u);
  assert.match(p, /除了这些字，画面里不出现别的可读文字和数字/u);
  assert.match(p, /人物不露正脸/u);
  assert.match(p, /画风参考.*不照搬/u);
  assert.match(imagePrompt({prompt:'走廊'}), /画面里不出现可读的文字和数字/u);
});

// ---- 生图工具整条走一遍（假的生图和读字） ----
// 假案例：s001 是暗色概念，s002、s003 是课堂实拍（分镜引 s001、本镜写课堂实拍时，参考图要换成同题材的）
const fx = neutralCase({tag:'v28-img', hdFrames:true, shots:[neutralShot('s001', 'p01', 0, 2, '暗色概念'), neutralShot('s002', 'p01', 2, 4, '课堂实拍'), neutralShot('s003', 'p02', 4, 6, '课堂实拍')]});
after(() => fx.cleanup());
function imagesRun(textMode, items, {storyboard = null} = {}) {
  const dir = tmpDir('img'), st = path.join(dir, 'state');
  fs.mkdirSync(path.join(st, 'docs'), {recursive:true});
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', caseId:fx.caseId}}));
  fs.writeFileSync(path.join(st, 'shots.json'), JSON.stringify({fps:30, shots:[{id:'shot_001', paragraph:1, text:'先看这道题', startFrame:0, endFrame:60, frames:60, seconds:2}]}));
  if (storyboard) fs.writeFileSync(path.join(st, 'docs', 'storyboard.json'), JSON.stringify(storyboard));
  // v2.9.24：交了先走、回头收——同一个工具进程里先 generate_images 再 collect_images
  const r = spawnSync(process.execPath, ['scripts/mcp-call.mjs', 'tools/images.mjs', 'generate_images', JSON.stringify({items}), '--then', 'collect_images', '{"wait_seconds":60}'], {cwd:ROOT, encoding:'utf8', timeout:120_000,
    env:fx.env(dir, {AGENT_IMAGE_MOCK:path.join(ROOT, 'tests/fixtures/image-mock.mjs'), AGENT_IMAGE_MOCK_TEXT:textMode})});
  const first = r.stdout.split('=== 接着调 collect_images ===')[0], second = r.stdout.split('=== 接着调 collect_images ===')[1] || '';
  const json = t => JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1));
  return {dir, st, r, submitted:json(first), got:{这批:json(second).这次收到, ...json(second)}};
}
const item = {shot_id:'shot_001', prompt:'木桌上摊开的作业本，俯拍', exact_text:['x²−4x+3=0'], why:'题目要一字不差'};
test('生图：字对上了，存成这一镜的画面（类型图片、缓推），记一笔张数和用时', () => {
  const {dir, st, r, got} = imagesRun('right', [item]);
  assert.equal(got.这批[0].结果, '成功', r.stdout + r.stderr);
  const v = JSON.parse(fs.readFileSync(path.join(st, 'visuals', 'shot_001.json'), 'utf8'));
  assert.equal(v.kind, 'image'); assert.equal(v.zoom, true); assert.ok(fs.existsSync(v.file));
  const log = fs.readFileSync(path.join(st, 'images.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(log.length, 1); assert.equal(log[0].ok, true); assert.ok(log[0].seconds >= 0);
  fs.rmSync(dir, {recursive:true, force:true});
});
test('生图：第一次字不对自动重生一次，第二次对上就用', () => {
  const {dir, got} = imagesRun('wrong-once', [item]);
  assert.equal(got.这批[0].结果, '成功');
  assert.deepEqual(got.这批[0].过程.map(a => a.结果), ['字对不上', '字对上了']);
  fs.rmSync(dir, {recursive:true, force:true});
});
test('生图：两次字都不对，交回给 Agent，这一镜画面不动', () => {
  const {dir, st, got} = imagesRun('wrong', [item]);
  assert.equal(got.这批[0].结果, '失败');
  assert.ok(!fs.existsSync(path.join(st, 'visuals', 'shot_001.json')));
  fs.rmSync(dir, {recursive:true, force:true});
});
test('生图：as_layer 只存成图片，不占主画面；参考图按分镜题材选并写进记录', () => {
  const sb = {version:1, shots:{shot_001:{shotId:'shot_001', caseShot:'s001', mapping:{ours:{genre:'课堂实拍'}}}}};
  const {dir, st, got} = imagesRun('right', [{...item, as_layer:true}], {storyboard:sb});
  assert.equal(got.这批[0].用在, '只存成图片（叠层用）');
  assert.ok(!fs.existsSync(path.join(st, 'visuals', 'shot_001.json')));
  const rec = JSON.parse(fs.readFileSync(path.join(st, 'images', `${got.这批[0].图片编号}.json`), 'utf8'));
  assert.ok(rec.caseShotId && rec.caseShotId !== 's001', `s001 不是课堂实拍，要换成同题材的：${rec.styleRefWhy}`);
  assert.equal(rec.caseShotId, 's002', '离引的那一镜最近的同题材镜头');
  fs.rmSync(dir, {recursive:true, force:true});
});

// ---- 缓推不抖、模糊底 ----
test('静态图缓推不抖；竖屏素材 contain 两边不是黑边', () => {
  const dir = tmpDir('media'), img = path.join(dir, 'tall.png');
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=s=720x1280', '-frames:v', '1', img]);
  const clip = normalizeClip({source:img, out:path.join(dir, 'zoom.mp4'), frames:60, fit:'contain', zoom:true});
  const [j] = jitterOf(clip);
  assert.equal(j.jitter, false, JSON.stringify(j));
  assert.ok(j.ratio > 1.4, `相邻帧和隔一帧的差应接近一倍关系（平滑推近），实际 ${j.ratio}`);
  const corner = spawnSync('ffmpeg', ['-v', 'error', '-i', clip, '-vf', 'select=eq(n\\,30),crop=200:1080:0:0,scale=1:1', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], {encoding:'buffer'}).stdout;
  assert.ok(corner.length === 1 && corner[0] > 20, `左边应是模糊底，不是黑边（亮度 ${corner[0]}）`);
  fs.rmSync(dir, {recursive:true, force:true});
});

// ---- 总纲题材组合 ----
const para = extra => ({no:1, role:'痛点放大', mainIdea:'x', caseParagraphs:['p01'], facts:[], compositionDirection:'视频底为主', script:'x', visuals:'x', packaging:'x', ...extra});
test('总纲：每段要写画面题材组合（占比加起来约等于 1）和合成方向', () => {
  const opts = {factIds:new Set(), caseParagraphIds:new Set(['p01'])};
  assert.ok(outlineProblems({film:{}, paragraphs:[para({visualMix:[{genre:'线稿漫画', share:1}], compositionDirection:''})]}, opts).some(p => /合成方向/u.test(p)));
  assert.ok(outlineProblems({film:{}, paragraphs:[para({})]}, opts).some(p => /visualMix/u.test(p)));
  assert.ok(outlineProblems({film:{}, paragraphs:[para({visualMix:[{genre:'线稿漫画', share:0.3}]})]}, opts).some(p => /约等于 1/u.test(p)));
  assert.deepEqual(outlineProblems({film:{}, paragraphs:[para({visualMix:[{genre:'线稿漫画', share:0.6}, {genre:'课堂实拍', share:0.4}]})]}, opts), []);
});
test('分镜对照：题材组合和总纲对不上列为核心项', () => {
  const mix = [{genre:'线稿漫画', share:0.6}, {genre:'课堂实拍', share:0.4}];
  assert.deepEqual(outlineMixCore({线稿漫画:0.55, 课堂实拍:0.45}, mix), []);
  const core = outlineMixCore({暗色概念:0.7, 课堂实拍:0.3}, mix);
  assert.equal(core.length, 1);
  assert.match(core[0], /总纲这段要「线稿漫画」约 60%，分镜只有 0%.*分镜用了总纲这段没写的「暗色概念」/u);
  const row = genre => ({mapping:{case:{genre:'线稿漫画'}, ours:{genre, scene:'x'}, why:'x'}});
  const s = paragraphStats([{id:'a', seconds:3, row:row('暗色概念')}, {id:'b', seconds:1, row:row('课堂实拍')}], [{id:'s1', seconds:3, visualSystem:'线稿漫画'}], null, mix);
  assert.ok(s.core.some(x => /总纲/u.test(x)) && s.core.some(x => /案例主要是/u.test(x)), JSON.stringify(s.core));
});

// v2.9.24：生图交了先走、回头收
test('生图交了马上返回（已交几张、编号），画完用 collect_images 收；上一个进程没画完的标成丢了交回', () => {
  const {dir, st, submitted, got} = imagesRun('right', [item]);
  assert.equal(submitted.已交, 1); assert.equal(submitted.编号.length, 1); assert.match(submitted.说明, /subagents\.wait/u);
  assert.equal(got.这批[0].结果, '成功');
  // 假装上一个进程交了一张还没画完就没了
  fs.writeFileSync(path.join(st, 'image-jobs.json'), JSON.stringify({'shot_001#9':{shotId:'shot_001', asLayer:false, status:'running', pid:999999, submittedAt:new Date().toISOString(), collected:false}}));
  const r = spawnSync(process.execPath, ['scripts/mcp-call.mjs', 'tools/images.mjs', 'collect_images', '{"wait_seconds":0}'], {cwd:ROOT, encoding:'utf8', timeout:60_000, env:fx.env(dir, {AGENT_IMAGE_MOCK:path.join(ROOT, 'tests/fixtures/image-mock.mjs')})});
  const back = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'), r.stdout.lastIndexOf('}') + 1));
  assert.equal(back.这次收到[0].结果, '丢了'); assert.match(back.这次收到[0].说明, /重交/u);
  fs.rmSync(dir, {recursive:true, force:true});
});

// v2.9.24：原创通用的要求放在生成提示词最前面（视频和图都是）
test('生成提示词：原创通用的要求在最前面，画面描述在中间，通用要求在后面；没配就不加', async () => {
  const {videoPrompt} = await import('../tools/lib/image-gen.mjs');
  const LEAD = '原创通用的形象：不描写现成作品里的角色。';
  const v = videoPrompt({prompt:'一只动物在桌前看书', rules:['不开口', '不出字'], lead:LEAD});
  assert.ok(v.startsWith(LEAD)); assert.ok(v.indexOf('一只动物') > v.indexOf(LEAD)); assert.ok(v.endsWith('不开口；不出字。'));
  assert.equal(videoPrompt({prompt:'一张桌子', rules:[]}), '一张桌子');
  const img = imagePrompt({prompt:'一只动物在桌前看书', lead:LEAD});
  const lines = img.split('\n'); assert.equal(lines[1], LEAD); assert.match(lines[2], /^画面：/u);
});
