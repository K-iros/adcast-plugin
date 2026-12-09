// 单测（v2.8 镜头合成方案）：共用字段定义的结构检查和计数、分镜新格式、实际搭了什么和方案的落实（含包装没放写原因、第 4 步交付关口）、一镜里换底的接画面、纯色底和换底工具、主画面和叠层视频分开算次数。
// 工具整条走用 tests/fixtures/neutral-case.mjs 搭的中性假案例，不读登记的真实案例；案例骨架、大字拆行用中性假文字。
import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {compositionProblems, countElements, compositionStats, compositionFlags} from '../tools/lib/composition.mjs';
import {rowProblems, textPhraseIndex, genreOf, samePersonAs} from '../tools/lib/storyboard.mjs';
import {allocateRedos} from '../tools/lib/redo.mjs';
import {normalizeClip, concatClips, probe} from '../tools/lib/media.mjs';
import {neutralCase} from './fixtures/neutral-case.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const text = '先看这道题，平方项不会小于零，最小值就露出来了';
const el = (kind, layer, extra = {}) => ({kind, layer, content:`${kind}的内容`, position:'中间', role:'作用', ...(layer === '底' ? {genre:'暗色概念'} : {}), ...extra});
const plan = elements => ({effect:'第一眼看到题，就懂要求最小值', device:'证据', weight:'shared', elements, why:'照案例那一镜'});
const ours = p => compositionProblems(p, {side:'ours', shot:{text}, phraseIndex:textPhraseIndex});

test('合成方案：结构对就过（视频底 + 叠图片 + 大字 + 表情包，后面再换一次底）', () => {
  assert.deepEqual(ours(plan([el('视频', '底'), el('图片', '叠层', {at:'平方项'}), el('大字', '叠层'), el('表情包', '叠层', {sound:true}), el('图片', '底', {at:'最小值'})])), []);
});
test('合成方案：没有底、大字当底、底没写题材、后面的底没写 at、at 找不到、weight 不对，都报', () => {
  assert.ok(ours(plan([el('大字', '叠层')])).some(x => /没有底/u.test(x)));
  assert.ok(ours(plan([el('视频', '底'), {...el('大字', '叠层'), layer:'底'}])).some(x => /大字、表情包只能是叠层/u.test(x)));
  assert.ok(ours(plan([{...el('视频', '底'), genre:''}])).some(x => /底要写 genre/u.test(x)));
  assert.ok(ours(plan([el('视频', '底'), el('图片', '底')])).some(x => /后面的底要写 at/u.test(x)));
  assert.ok(ours(plan([el('视频', '底'), el('图片', '叠层', {at:'没有这几个字'})])).some(x => /找不到/u.test(x)));
  assert.ok(ours({...plan([el('视频', '底')]), weight:'画面'}).some(x => /weight/u.test(x)));
  assert.ok(ours(plan([el('视频', '底', {at:'平方项'})])).some(x => /第一个底要一开始就在/u.test(x)));
});
test('案例拆解：框要在 0–1000、出现时间要在镜头里', () => {
  const shot = {start:10, end:12};
  const bad = compositionProblems({effect:'x', device:'比喻', weight:'visual', elements:[{...el('视频', '底'), from:10, to:12}, {...el('图片', '叠层'), box:{x:900, y:0, w:200, h:100}, from:13}]}, {side:'case', shot});
  assert.ok(bad.some(x => /框要在 0–1000/u.test(x)) && bad.some(x => /出现时间要在镜头/u.test(x)));
});
test('计数和统计：底的种类、每镜几层画面、换底、表情包、意思靠包装，只标明显偏离', () => {
  const a = plan([el('视频', '底'), el('图片', '叠层'), el('大字', '叠层'), el('图片', '底', {at:'最小值'})]);
  assert.deepEqual(countElements(a), {base:'视频', pictures:3, baseChanges:1, texts:1, stickers:0, weight:'shared', genre:'暗色概念'});
  const color = {...plan([el('纯色底', '底'), el('表情包', '叠层'), el('大字', '叠层')]), weight:'packaging'};
  const s1 = compositionStats([{comp:a}, {comp:color}]), s2 = compositionStats([{comp:a}, {comp:a}]);
  assert.equal(s1.底.纯色底, 1); assert.equal(s1.有表情包的镜头, 1); assert.equal(s1.意思靠包装的镜头, 1); assert.equal(s1.一镜里换底的镜头, 1);
  assert.ok(compositionFlags(s1, s2).some(x => /底是纯色底的镜头/u.test(x)));
  assert.deepEqual(compositionFlags(s2, s2), []);
});
test('分镜新格式：链 + 合成方案；那一招和案例拆解不一样要写原因；题材、同一个人从元素里读', () => {
  const row = {shotId:'shot_002', text, audienceGets:'最小值怎么来', caseShot:'s001', plan:plan([el('视频', '底', {content:'同 shot_001 的人物侧脸看着题'})])};
  assert.deepEqual(rowProblems(row, {caseShots:new Set(['s001']), order:new Map([['shot_001', 0], ['shot_002', 1]])}), []);
  assert.ok(rowProblems(row, {caseShots:new Set(['s001']), caseDevices:new Map([['s001', '比喻']])}).some(x => /deviceWhy/u.test(x)));
  assert.deepEqual(rowProblems({...row, plan:{...row.plan, deviceWhy:'本片手里只有真实素材'}}, {caseShots:new Set(['s001']), caseDevices:new Map([['s001', '比喻']])}), []);
  assert.ok(rowProblems({shotId:'shot_002', text, audienceGets:'x', caseShot:'s001'}, {}).some(x => /合成方案/u.test(x)), '既没有 plan 也没有旧的 mapping：按新格式要 plan');
  assert.equal(genreOf(row), '暗色概念');
  assert.equal(samePersonAs(row), 'shot_001');
});
test('主画面和叠层视频的生成次数分开算', () => {
  const out = allocateRedos([{shot_id:'shot_001', slot:'shot_001@layer'}, {shot_id:'shot_001', slot:'shot_001'}], {shot_001:[{}]}, 0);
  assert.ok(!out[0]._filmRedoRefused, '叠层视频第一次生成不算重做');
  assert.ok(out[1]._filmRedoRefused, '主画面已经生成过，再生成算重做，名额是 0 就拒');
});
test('一镜里换底：几段画面整理好后首尾接成一段，总帧数不变', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-concat-')), a = path.join(dir, 'a.png'), b = path.join(dir, 'b.png');
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=640x360', '-frames:v', '1', a]);
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=360x640', '-frames:v', '1', b]);
  const p1 = normalizeClip({source:a, out:path.join(dir, 'p1.mp4'), frames:20}), p2 = normalizeClip({source:b, out:path.join(dir, 'p2.mp4'), frames:25, fit:'contain'});
  const out = concatClips([p1, p2], path.join(dir, 'out.mp4'));
  assert.ok(Math.abs(probe(out).duration - 45 / 30) < 0.05, `接完应是 45 帧，实际 ${probe(out).duration} 秒`);
  fs.rmSync(dir, {recursive:true, force:true});
});

// ---- 工具整条走一遍：纯色底、换底、落实情况、第 4 步交付关口 ----
const chars = Array.from(text.replace(/[，。]/gu, '')).map((character, i) => ({character, startFrame:i * 3}));
const fx = neutralCase({tag:'v28-comp'});
after(() => fx.cleanup());
function runDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-comp-')), st = path.join(dir, 'state');
  for (const d of ['images', 'alignment', 'docs', 'packaging']) fs.mkdirSync(path.join(st, d), {recursive:true});
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', caseId:fx.caseId}}));
  fs.writeFileSync(path.join(st, 'shots.json'), JSON.stringify({fps:30, shots:[{id:'shot_001', paragraph:1, text, startFrame:0, endFrame:66, frames:66, seconds:2.2}]}));
  fs.writeFileSync(path.join(st, 'alignment', 'shot_001.json'), JSON.stringify({totalFrames:66, characters:chars}));
  const img = path.join(dir, 'paper.png');
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=white:s=800x600', '-frames:v', '1', img]);
  fs.writeFileSync(path.join(st, 'images', 'img-paper.json'), JSON.stringify({id:'img-paper', file:img}));
  fs.writeFileSync(path.join(st, 'docs', 'storyboard.json'), JSON.stringify({version:1, shots:{shot_001:{shotId:'shot_001', text, audienceGets:'x', caseShot:'s001',
    plan:plan([el('纯色底', '底'), el('图片', '底', {at:'最小值'}), el('大字', '叠层'), el('表情包', '叠层')])}}}));
  return {dir, st};
}
const call = (dir, file, tool, args) => { const r = spawnSync(process.execPath, ['scripts/mcp-call.mjs', file, tool, JSON.stringify(args)], {cwd:ROOT, encoding:'utf8', timeout:60_000, env:fx.env(dir)}); return r.stdout + r.stderr; };

test('纯色底、换底，实际搭了什么和方案并排；包装没放又没写原因，第 4 步交付关口不过', () => {
  const {dir, st} = runDir();
  assert.match(call(dir, 'tools/footage.mjs', 'use_color', {shot_id:'shot_001', color:'#000000', why:'纯色底'}), /纯色 #000000/u);
  assert.equal(JSON.parse(fs.readFileSync(path.join(st, 'visuals', 'shot_001.json'), 'utf8')).kind, 'color');
  assert.match(call(dir, 'tools/footage.mjs', 'set_layers', {shot_id:'shot_001', layers:[{name:'题', element:'换底的图片', image_id:'img-paper', placement:'换底'}]}), /换底要写 at/u);
  assert.match(call(dir, 'tools/footage.mjs', 'set_layers', {shot_id:'shot_001', layers:[{name:'题', element:'换底的图片', image_id:'img-paper', placement:'换底', at:'最小值'}]}), /换底 1 次/u);
  const out = call(dir, 'tools/look.mjs', 'assembly_of', {});
  assert.match(out, /纯色底/u);
  assert.match(out, /包装·大字/u, '还没做包装：大字、表情包没落实');
  // 交付关口在子进程里查（env.mjs 载入时就定了运行目录）
  const open = () => JSON.parse(spawnSync(process.execPath, ['--input-type=module', '-e', "import {packagingOpen} from './tools/lib/delivery.mjs'; console.log(JSON.stringify(packagingOpen()));"], {cwd:ROOT, encoding:'utf8', env:fx.env(dir)}).stdout);
  assert.equal(open().length, 1);
  // 包装只放了大字，表情包写了原因：落实
  fs.writeFileSync(path.join(st, 'packaging', 'shot_001.json'), JSON.stringify({input:{skipped:[{kind:'表情包', element:'表情包的内容', why:'这句已经够强'}]}, resolved:{elements:[{id:'t1', type:'text', text:'最小值', startFrame:10, endFrame:60, box:{x:100, y:100, w:400, h:150}}], emotions:{}}}));
  assert.deepEqual(open(), []);
  fs.rmSync(dir, {recursive:true, force:true});
});

// ---- 第二轮：从案例骨架起稿 ----
import {skeletonOf, skeletonDiff, subjectOf} from '../tools/lib/composition.mjs';
import {splitStaggeredTexts} from '../tools/lib/case-composition.mjs';
const caseShot = {device:'代入', weight:'shared', elements:[
  {kind:'视频', layer:'底', genre:'粗颗粒纹理', content:'纹理', position:'铺满', role:'衬底', from:11},
  {kind:'大字', layer:'叠层', content:'条件', box:{x:141, y:152, w:732, h:366}, role:'点名', from:11},
  {kind:'表情包', layer:'叠层', content:'线稿小人', box:{x:364, y:200, w:290, h:659}, role:'指向学生', from:11}]};
test('案例骨架：表情包框够大就是主体；起稿照案例排好、内容空着', () => {
  assert.equal(subjectOf(caseShot), '表情包');
  const k = skeletonOf(caseShot);
  assert.equal(k.先后, '底·视频 → 叠·大字 → 叠·表情包');
  assert.equal(k.底几个, 1);
  assert.deepEqual(k.起稿.map(e => [e.kind, e.layer, e.content, Boolean(e.subject)]), [['视频', '底', '', false], ['大字', '叠层', '', false], ['表情包', '叠层', '', true]]);
});
test('和骨架比：一段视频把事全做了（丢了大字、表情包、主体变了）要写原因；照骨架写就不用', () => {
  const allVideo = plan([el('视频', '底')]);
  const diff = skeletonDiff(allVideo, caseShot);
  assert.ok(diff.some(x => /表情包/u.test(x)) && diff.some(x => /主体：案例是表情包，本片是底/u.test(x)), JSON.stringify(diff));
  const kept = plan([el('视频', '底'), el('大字', '叠层'), el('表情包', '叠层', {subject:true})]);
  assert.deepEqual(skeletonDiff(kept, caseShot), []);
  const row = p => ({shotId:'shot_001', text, audienceGets:'x', caseShot:'s012', plan:{...p, device:'代入'}});
  const comps = new Map([['s012', caseShot]]);
  assert.ok(rowProblems(row(allVideo), {caseShots:new Set(['s012']), caseComps:comps}).some(x => /skeletonWhy/u.test(x)));
  assert.deepEqual(rowProblems(row({...allVideo, skeletonWhy:'本片这句没有可点名的人物形象'}), {caseShots:new Set(['s012']), caseComps:comps}), []);
  assert.deepEqual(rowProblems(row(kept), {caseShots:new Set(['s012']), caseComps:comps}), []);
});
test('原片逐格读出的大字：先后出现的几行被并成一组时，后面单独记过的那行从组里去掉', () => {
  const out = splitStaggeredTexts([{text:'第一行 第二行', start:53.7, end:55.2}, {text:'第二行', start:54.2, end:55.2}, {text:'同时 出现', start:16.2, end:17.6}]);
  assert.equal(out[0].text, '第一行');
  assert.equal(out[1].text, '第二行');
  assert.equal(out[2].text, '同时 出现', '同时出现的多行照旧');
});
import {skeletonDirection} from '../tools/lib/composition.mjs';
test('改骨架的方向：大字比案例少算往少改；从上一镜延续过来的元素列在骨架里、标“延续自上一镜”，本片带不带都不算差别（v2.9.46）', () => {
  const c = {...caseShot, elements:[...caseShot.elements, {kind:'大字', layer:'叠层', content:'第二处', role:'x', from:11.4}, {kind:'大字', layer:'叠层', content:'上一镜的字', role:'x', from:11, carried:true}]};
  const fewer = plan([el('视频', '底'), el('大字', '叠层'), el('表情包', '叠层', {subject:true})]);
  assert.deepEqual(skeletonDiff(fewer, c), ['大字：案例 2 处（另有 1 处延续自上一镜），本片 1 处']);
  const sk = skeletonOf(c);
  assert.equal(sk.大字, 2, '个数只数这一镜新出的');
  assert.deepEqual(sk.延续自上一镜, ['大字「上一镜的字」']);
  assert.match(sk.先后, /叠·大字（延续自上一镜）/u);
  assert.ok(sk.起稿.some(e => e.延续自上一镜 && /延续自上一镜（本片可以接着带，也可以不带）/u.test(e.案例这一项)), '起稿里也列出来');
  assert.deepEqual(skeletonDiff(plan([el('视频', '底'), el('大字', '叠层'), el('大字', '叠层'), el('大字', '叠层'), el('表情包', '叠层', {subject:true})]), c), [], '接着带上延续的那处也不算差别');
  assert.deepEqual(skeletonDiff(plan([el('视频', '底'), el('大字', '叠层'), el('大字', '叠层'), el('大字', '叠层'), el('大字', '叠层'), el('表情包', '叠层', {subject:true})]), c), ['大字：案例 2 处（另有 1 处延续自上一镜），本片 4 处'], '比新出的加延续的还多才算');
  assert.equal(skeletonDirection(fewer, c), '往少改');
  const more = plan([el('视频', '底'), el('大字', '叠层'), el('大字', '叠层'), el('表情包', '叠层', {subject:true}), el('图片', '叠层')]);
  assert.equal(skeletonDirection(more, c), '往多改');
  assert.equal(skeletonDirection(plan([el('视频', '底'), el('大字', '叠层'), el('大字', '叠层'), el('表情包', '叠层', {subject:true})]), c), null, '照骨架写：没有方向');
});
