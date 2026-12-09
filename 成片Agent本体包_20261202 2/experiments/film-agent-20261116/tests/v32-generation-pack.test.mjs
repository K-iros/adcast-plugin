// 单测（v3.2 生成链路包，纯函数和本机处理）：剪开头的参考图帧、生成秒数按模型、私有外观、生图提示词不写死载体。
// 假视频、假参考图都用 ffmpeg 现做；中性假数据，不调模型、不花钱。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {planSkip, trimLeadingRef, grayFrames, grayImage, correlation, TRIM} from '../tools/lib/ref-trim.mjs';
import {secondsRange} from '../tools/lib/video-model.mjs';
import {resolveAppearance, productReferencesOf, appearanceBrief, appearanceMarkdown, refusalText} from '../tools/lib/appearance.mjs';
import {imagePrompt, videoPrompt, OWN_APPEARANCE_NOTE} from '../tools/lib/image-gen.mjs';
import {styleRefCandidates} from '../tools/lib/style-ref.mjs';

const ff = args => { const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args]); assert.equal(r.status, 0, String(r.stderr)); };
const frameCount = file => Number(spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', file], {encoding:'utf8'}).stdout.trim());
const tmpDir = tag => fs.mkdtempSync(path.join(os.tmpdir(), `film-agent-v32-${tag}-`));
/** 假参考图：有起伏的测试图。 */
export const makeRef = (file, src = 'testsrc=s=640x360') => { ff(['-f', 'lavfi', '-i', src, '-frames:v', '1', file]); return file; };
/** 假生成视频：开头 refFrames 帧就是参考图，后面是反色的参考图（和参考图完全不像），30 帧/秒。 */
export function makeVideo(file, ref, refFrames, totalFrames) {
  ff(['-loop', '1', '-i', ref, '-filter_complex', `[0]scale=1280:720,setsar=1,fps=30,split[a][b];[a]trim=end_frame=${refFrames},setpts=PTS-STARTPTS[x];[b]negate,trim=end_frame=${totalFrames - refFrames},setpts=PTS-STARTPTS[y];[x][y]concat=n=2:v=1[v]`,
    '-map', '[v]', '-frames:v', String(totalFrames), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '30', file]);
  return file;
}

test('定跳几帧：带参考图固定跳 10 帧，后面还像接着跳，最多 1 秒；剩下的不能比镜头短；不带参考图不跳', () => {
  const like = n => Array.from({length:40}, (_, i) => (i < n ? 0.99 : 0.1));
  assert.deepEqual(planSkip({similarity:like(3), fps:30, frames:150, shotFrames:120, withRef:true}), {skip:10, fixed:10, extra:0, limitedBy:null}, '前几帧像、10 帧以内就不像了：照样固定跳 10 帧');
  assert.deepEqual(planSkip({similarity:like(16), fps:30, frames:150, shotFrames:120, withRef:true}), {skip:16, fixed:10, extra:6, limitedBy:null}, '第 10 帧往后还像就接着跳');
  assert.deepEqual(planSkip({similarity:like(40), fps:30, frames:150, shotFrames:60, withRef:true}), {skip:30, fixed:10, extra:20, limitedBy:'最多跳 1 秒'}, '整段都像：跳满 1 秒为止，不单独判断');
  assert.deepEqual(planSkip({similarity:like(16), fps:30, frames:125, shotFrames:120, withRef:true}), {skip:5, fixed:5, extra:0, limitedBy:'剩下的不能比镜头短'}, '视频只比镜头长 5 帧：最多跳 5 帧');
  assert.deepEqual(planSkip({similarity:[null, null], fps:30, frames:150, shotFrames:120, withRef:true}), {skip:10, fixed:10, extra:0, limitedBy:null}, '比不出像不像（纯色）：只固定跳');
  assert.deepEqual(planSkip({similarity:like(40), fps:30, frames:150, shotFrames:120, withRef:false}), {skip:0, fixed:0, extra:0, limitedBy:null}, '不带参考图默认不跳');
  assert.equal(planSkip({fps:30, frames:150, shotFrames:120, withRef:false, noRefFixedFrames:10}).skip, 10, '开关打开时不带参考图也固定跳');
  assert.equal(TRIM.noRefFixedFrames, 0, '默认不带参考图不剪');
});

test('剪开头：开头 14 帧是参考图 → 跳 14 帧（固定 10 + 还像的 4），原片留成 .orig.mp4，剪好的写回原文件名', () => {
  const dir = tmpDir('trim'), ref = makeRef(path.join(dir, 'ref.png')), file = makeVideo(path.join(dir, 'gen.mp4'), ref, 14, 150);
  const r = trimLeadingRef({file, withRef:true, compareRefs:[ref], shotSeconds:4});
  assert.deepEqual({frames:r.frames, fixed:r.fixed, extra:r.similarExtra, limitedBy:r.limitedBy ?? null}, {frames:14, fixed:10, extra:4, limitedBy:null}, JSON.stringify(r));
  assert.equal(r.original, path.join(dir, 'gen.orig.mp4'));
  assert.ok(fs.existsSync(r.original)); assert.equal(frameCount(r.original), 150, '原片不动');
  assert.equal(frameCount(file), 136, '剪好的少了 14 帧');
  assert.ok(correlation(grayFrames(file, 1)[0], grayImage(ref)) < 0, '剪好的第一帧已经不是参考图');
  assert.ok(frameCount(file) / 30 >= 4, '剩下的不比镜头短');
  fs.rmSync(dir, {recursive:true, force:true});
});

test('剪开头：剩下的不能比镜头短（不够就少跳）；不带参考图不剪；只带人物参考或外观素材（不拿来比）时只固定跳 10 帧', () => {
  const dir = tmpDir('trim2'), ref = makeRef(path.join(dir, 'ref.png'));
  const short = makeVideo(path.join(dir, 'short.mp4'), ref, 14, 150);
  const a = trimLeadingRef({file:short, withRef:true, compareRefs:[ref], shotSeconds:4.9});
  assert.deepEqual([a.frames, a.limitedBy], [3, '剩下的不能比镜头短']); assert.equal(frameCount(short), 147);
  const none = makeVideo(path.join(dir, 'none.mp4'), ref, 14, 150), before = fs.statSync(none).size;
  const b = trimLeadingRef({file:none, withRef:false, compareRefs:[], shotSeconds:2});
  assert.deepEqual([b.frames, b.original], [0, null]); assert.equal(fs.statSync(none).size, before); assert.ok(!fs.existsSync(path.join(dir, 'none.orig.mp4')));
  const other = makeVideo(path.join(dir, 'other.mp4'), ref, 14, 150);
  const c = trimLeadingRef({file:other, withRef:true, compareRefs:[], shotSeconds:2});
  assert.deepEqual([c.frames, c.fixed, c.similarExtra], [10, 10, 0], '人物参考、外观素材本来就要出现在画面里，不拿来往后比');
  // 11/26：参考图读不出来（坏文件）也照固定的 10 帧剪，只是不往后比
  const broken = path.join(dir, 'broken.png'); fs.writeFileSync(broken, 'not an image');
  const odd = makeVideo(path.join(dir, 'odd.mp4'), ref, 14, 150);
  const d = trimLeadingRef({file:odd, withRef:true, compareRefs:[broken], shotSeconds:2});
  assert.deepEqual([d.frames, d.similarExtra], [10, 0]); assert.match(d.compareNote, /参考图读不出来，只固定跳/u); assert.equal(frameCount(odd), 140);
  fs.rmSync(dir, {recursive:true, force:true});
});

test('生成秒数按当前生成模型试 3050 生成库（seedanceTiming 第三个参数 {model}），按模型分开缓存', async () => {
  const seen = [];
  const lib = {seedanceTiming:(input, d, {model = null} = {}) => { seen.push(model); const [min, max] = model === 'model-long' ? [2, 30] : [4, 15]; if (!(Number.isInteger(d) && d >= min && d <= max)) throw new Error('DURATION'); return {duration:d}; }};
  assert.deepEqual(await secondsRange(lib, {model:'model-long'}), {min:2, max:30});
  assert.deepEqual(await secondsRange(lib, {model:'model-short'}), {min:4, max:15});
  assert.ok(seen.includes('model-long') && seen.includes('model-short'), '把模型传给了 3050 生成库');
  const calls = seen.length;
  assert.deepEqual(await secondsRange(lib, {model:'model-long'}), {min:2, max:30}); assert.equal(seen.length, calls, '同一模型第二次用缓存');
});

test('私有外观：按编号取参考图（sha256、文件名照 3050 要的字段）；编号不存在、文件不在的写清楚，拒绝话术给出能换的画面', () => {
  const dir = tmpDir('appearance'), png = makeRef(path.join(dir, 'item.png'), 'testsrc=s=800x600');
  const p = {name:'测试产品', appearance:[{id:'A1', what:'测试产品的包装', file:png, note:'测试图'}, {id:'A2', what:'测试门店', file:path.join(dir, 'missing.png')}]};
  const ok = resolveAppearance(['A1', 'A1'], p);
  assert.deepEqual(ok.problems, []); assert.equal(ok.refs.length, 1, '同一编号只带一次');
  assert.deepEqual(resolveAppearance('A1', p).refs.map(r => r.id), ['A1'], '11/26：写成字符串也认，不报错');
  assert.deepEqual(resolveAppearance('A1，A2', p).problems.length, 1, '逗号隔开的几个编号也认（A2 文件不在照样写清楚）');
  const pr = productReferencesOf(ok.refs);
  assert.equal(pr.required, true); assert.match(pr.reason, /A1/u);
  assert.deepEqual(Object.keys(pr.images[0]).sort(), ['absolutePath', 'fileName', 'id', 'sha256']);
  assert.equal(pr.images[0].sha256, spawnSync('shasum', ['-a', '256', png], {encoding:'utf8'}).stdout.split(' ')[0]);
  assert.deepEqual(productReferencesOf([]), {required:false}, '没点名就和以前一样不带商品参考图');
  const bad = resolveAppearance(['A2', 'A9'], p);
  assert.equal(bad.refs.length, 0); assert.equal(bad.problems.length, 2);
  assert.match(bad.problems.join(' '), /A2.*找不到/u); assert.match(bad.problems.join(' '), /没有外观素材 A9/u);
  const text = refusalText(bad.problems);
  for (const way of ['不出现', '效果示意', '大字或数据卡', '客户素材']) assert.ok(text.includes(way), `拒绝时写清可以换什么：${way}`);
  assert.match(text, /没提交、没花钱/u);
  // 清单：有参考图的列编号和是什么，没有的写明没有
  const brief = appearanceBrief(p);
  assert.deepEqual(brief.有参考图的.map(x => x.编号), ['A1']); assert.deepEqual(brief.登记了但没有参考图的.map(x => x.编号), ['A2']);
  assert.match(appearanceBrief({name:'测试产品'}).有参考图的, /^没有/u, '没登记就写明没有');
  assert.match(appearanceMarkdown({name:'测试产品'}), /有参考图的：没有/u);
  assert.match(appearanceMarkdown(p), /- A1：测试产品的包装/u);
  fs.rmSync(dir, {recursive:true, force:true});
});

test('生图提示词：字的载体由调用方写，不写死；带外观参考图时写清顺序、包装上原有的字照参考图保留，原创要求后面接一句“自己的产品照参考图画”', () => {
  const plain = imagePrompt({prompt:'测试画面', exactText:['测试字'], lead:'原创要求'});
  assert.doesNotMatch(plain, /纸、本子、黑板|黑板|屏幕）/u, '不写死载体');
  assert.match(plain, /字是画面里某个实物上的一部分，清楚可读/u);
  assert.doesNotMatch(plain, new RegExp(OWN_APPEARANCE_NOTE), '不带外观参考图时不加那一句');
  const carried = imagePrompt({prompt:'测试画面', exactText:['测试字'], textCarrier:'一块测试展板'});
  assert.match(carried, /字写在一块测试展板上，是它的一部分/u);
  const withItem = imagePrompt({prompt:'测试画面', lead:'原创要求', appearance:[{id:'A1', what:'测试产品'}], ref:{file:'/x/style.jpg', colorWords:'明亮'}});
  assert.match(withItem, /原创要求\n附的外观参考图是本片自己的产品/u, '接在原创要求后面');
  assert.match(withItem, /附了 2 张图，按顺序：第 1 张是外观参考（A1：测试产品）.*第 2 张是画风参考/u);
  assert.match(withItem, /画面里不出现可读的文字和数字。外观参考图里那件东西本身带的字和标识照参考图保留/u);
  // 生成视频的提示词：不带外观参考图一字不变
  assert.equal(videoPrompt({prompt:'测试画面', rules:['规矩'], lead:'原创要求'}), '原创要求\n测试画面\n规矩。');
  assert.equal(videoPrompt({prompt:'测试画面', rules:['规矩'], lead:'原创要求', ownAppearance:true}), `原创要求\n${OWN_APPEARANCE_NOTE}\n测试画面\n规矩。`);
});

test('参考图候选：引的那一镜题材相同排第一，后面接同题材的别的镜头（核出冲突或不宜当参考时按顺序换）', () => {
  const caseShots = [{id:'s001', visualSystem:'类型甲', paragraph:'p01'}, {id:'s002', visualSystem:'类型乙', paragraph:'p01'}, {id:'s003', visualSystem:'类型甲', paragraph:'p02'}, {id:'s004', visualSystem:'类型甲', paragraph:'p01'}];
  assert.deepEqual(styleRefCandidates({ourGenre:'类型甲', requested:'s001', caseShots, paragraphIds:['p01']}).map(c => c.caseShotId), ['s001', 's004', 's003']);
  assert.deepEqual(styleRefCandidates({ourGenre:'类型乙', requested:'s001', caseShots, paragraphIds:['p01']}).map(c => c.caseShotId), ['s002']);
  assert.deepEqual(styleRefCandidates({ourGenre:null, requested:'s002', caseShots}).map(c => c.caseShotId), ['s002'], '没写题材只用引的那一镜');
});

// 2026-11-26：剪到“离开参考图的过渡结束”（硬切、叠化都算）。曲线是 1330、1306 真实万相原片的（和参考图、和第 0 帧、和上一帧的相关）。
const REAL = {"1306_shot_029@层": {"sr": [0.673, 0.664, 0.654, 0.655, 0.654, 0.624, 0.604, 0.582, 0.569, 0.556, 0.527, 0.499, 0.464, 0.117, 0.101, 0.089, 0.062, 0.049, 0.021, 0.021, -0.005, -0.003, -0.017, -0.033, -0.033, -0.088, -0.101, -0.101, -0.106, -0.107, -0.097, -0.09, -0.094, -0.093], "s0": [1, 0.994, 0.978, 0.978, 0.978, 0.91, 0.868, 0.83, 0.812, 0.794, 0.758, 0.721, 0.681, 0.171, 0.159, 0.149, 0.114, 0.086, 0.049, 0.049, -0.04, -0.037, -0.084, -0.126, -0.126, -0.171, -0.173, -0.174, -0.168, -0.131, -0.12, -0.105, -0.075, -0.074], "adj": [null, 0.994, 0.993, 1, 1, 0.962, 0.988, 0.988, 0.996, 0.996, 0.982, 0.984, 0.982, 0.135, 0.976, 0.973, 0.931, 0.928, 0.913, 1, 0.776, 1, 0.929, 0.914, 1, 0.772, 0.944, 1, 0.939, 0.812, 0.969, 0.969, 0.868, 1]}, "1330_shot_043": {"sr": [0.986, 0.986, 0.986, 0.986, 0.986, 0.985, 0.985, 0.987, 0.987, 0.987, 0.986, 0.895, 0.123, 0.12, 0.119, 0.12, 0.118, 0.118, 0.116, 0.119, 0.12, 0.119, 0.119, 0.122, 0.129, 0.132, 0.133, 0.135, 0.138, 0.147, 0.148, 0.147, 0.148, 0.15], "s0": [1, 1, 1, 1, 0.999, 0.999, 0.998, 0.996, 0.996, 0.996, 0.995, 0.904, 0.123, 0.12, 0.118, 0.119, 0.117, 0.118, 0.116, 0.117, 0.119, 0.117, 0.117, 0.119, 0.123, 0.125, 0.127, 0.127, 0.129, 0.135, 0.135, 0.134, 0.135, 0.136], "adj": [null, 1, 1, 1, 1, 1, 1, 0.998, 1, 1, 1, 0.907, 0.524, 0.999, 0.999, 0.998, 0.996, 0.998, 0.998, 1, 1, 0.999, 0.998, 0.998, 0.997, 0.998, 1, 0.999, 0.998, 0.989, 0.999, 0.999, 1, 0.996]}, "1330_shot_039": {"sr": [0.982, 0.981, 0.981, 0.98, 0.979, 0.969, 0.958, 0.939, 0.939, 0.939, 0.875, 0.839, 0.802, 0.776, 0.774, 0.772, 0.779, 0.781, 0.778, 0.775, 0.772, 0.765, 0.755, 0.739, 0.723, 0.706, 0.705, 0.691, 0.673, 0.642, 0.637, 0.632, 0.631, 0.619], "s0": [1, 0.999, 0.999, 0.998, 0.997, 0.983, 0.97, 0.949, 0.949, 0.949, 0.888, 0.852, 0.813, 0.784, 0.78, 0.774, 0.773, 0.766, 0.756, 0.751, 0.745, 0.737, 0.724, 0.706, 0.688, 0.669, 0.668, 0.653, 0.634, 0.601, 0.596, 0.59, 0.589, 0.577], "adj": [null, 0.999, 1, 1, 1, 0.994, 0.997, 0.994, 1, 1, 0.967, 0.987, 0.986, 0.986, 0.995, 0.994, 0.979, 0.977, 0.984, 0.997, 0.998, 0.994, 0.995, 0.996, 0.997, 0.997, 1, 0.998, 0.997, 0.991, 1, 1, 1, 0.999]}};
const curve = c => ({similarity:c.sr, firstLike:c.s0, adjacent:c.adj});
test('剪帧：参考图被万相改动后硬切、改动后叠化、短叠化，都剪到过渡结束', async () => {
  const {planSkip} = await import('../tools/lib/ref-trim.mjs');
  const base = {fps:30, frames:150, shotFrames:60, withRef:true};
  assert.equal(planSkip({...base, ...curve(REAL['1330_shot_043'])}).skip, 12, '1330 shot_043：第 11 帧是改过的参考图，第 12 帧硬切（线上剪到 11，闪了一帧）');
  assert.equal(planSkip({...base, ...curve(REAL['1306_shot_029@层'])}).skip, 13, '1306 shot_029 叠层：和参考图只有 0.67，但和第 0 帧一直像，第 13 帧硬切');
  assert.equal(planSkip({...base, ...curve(REAL['1330_shot_039'])}).skip, 14, '1330 shot_039：参考图淡出 4 帧');
});
test('剪帧：长叠化要真是两张图混合才剪；推镜这类正常动作不剪', async () => {
  const {planSkip, blendResidual} = await import('../tools/lib/ref-trim.mjs');
  const N = 576, rnd = seed => Array.from({length:N}, (_, i) => (Math.sin(i * 12.9898 + seed * 78.233) * 43758.5453 % 1 + 1) % 1 * 255);
  const A = rnd(1), B = rnd(2), corr = (a, b) => { const ma = a.reduce((x, y) => x + y) / N, mb = b.reduce((x, y) => x + y) / N; let ab = 0, aa = 0, bb = 0; for (let i = 0; i < N; i++) { ab += (a[i] - ma) * (b[i] - mb); aa += (a[i] - ma) ** 2; bb += (b[i] - mb) ** 2; } return ab / Math.sqrt(aa * bb); };
  const build = frames => ({grays:frames, similarity:frames.map(f => corr(f, A)), firstLike:frames.map(f => corr(f, frames[0])), adjacent:frames.map((f, i) => i ? corr(f, frames[i - 1]) : null)});
  // 叠化：0–11 帧是参考图 A，12–23 帧从 A 均匀混到 B，之后是 B
  const fade = Array.from({length:46}, (_, k) => { const t = Math.min(1, Math.max(0, (k - 11) / 12)); return A.map((a, i) => a * (1 - t) + B[i] * t); });
  const f = build(fade);
  assert.ok(blendResidual(fade, 12, 23) < 0.05, '均匀混合残差接近 0');
  const sf = planSkip({fps:30, frames:150, shotFrames:60, withRef:true, ...f});
  assert.ok(sf.skip >= 22 && sf.skip <= 24, `剪到叠化结束，实际 ${sf.skip}`);
  // 正常动作：参考图停 11 帧后，画面一帧帧平移（不是混合）
  const shift = Array.from({length:46}, (_, k) => { const s = Math.max(0, k - 11) * 3; return A.map((_, i) => A[(i + s) % N]); });
  const ss = planSkip({fps:30, frames:150, shotFrames:60, withRef:true, ...build(shift)}).skip;
  assert.ok(ss >= 11 && ss <= 12, `离开参考图就停（边界最多多剪 1 帧），不把正常动作当叠化剪；实际 ${ss}`);
});
test('剪帧：第 0 帧不像参考图只固定跳；整秒都像参考图剪满 1 秒；老调用不给第 0 帧曲线时照旧', async () => {
  const {planSkip} = await import('../tools/lib/ref-trim.mjs');
  const base = {fps:30, frames:150, shotFrames:60, withRef:true};
  assert.equal(planSkip({...base, similarity:Array(46).fill(0.3), firstLike:Array(46).fill(0.99), adjacent:Array(46).fill(0.99)}).skip, 10);
  const all = planSkip({...base, similarity:Array(46).fill(0.95), firstLike:Array(46).fill(0.97), adjacent:Array(46).fill(0.99)});
  assert.deepEqual([all.skip, all.limitedBy], [30, '最多跳 1 秒']);
  assert.equal(planSkip({...base, similarity:[...Array(16).fill(0.95), ...Array(30).fill(0.5)]}).skip, 16, '没有第 0 帧曲线：和参考图 ≥0.9 接着跳（老做法）');
  assert.equal(planSkip({...base, frames:72, ...curve(REAL['1330_shot_043'])}).skip, 12);
  assert.equal(planSkip({...base, frames:70, ...curve(REAL['1330_shot_043'])}).skip, 10, '剩下的不能比镜头短');
});
test('剪帧：确认是叠化的可以剪到 1.3 秒（参考图停得久、叠化拖过 1 秒），余量不够照余量剪；不是叠化的仍最多 1 秒', async () => {
  const {planSkip} = await import('../tools/lib/ref-trim.mjs');
  const N = 576, rnd = seed => Array.from({length:N}, (_, i) => (Math.sin(i * 12.9898 + seed * 78.233) * 43758.5453 % 1 + 1) % 1 * 255);
  const A = rnd(3), B = rnd(4), corr = (a, b) => { const ma = a.reduce((x, y) => x + y) / N, mb = b.reduce((x, y) => x + y) / N; let ab = 0, aa = 0, bb = 0; for (let i = 0; i < N; i++) { ab += (a[i] - ma) * (b[i] - mb); aa += (a[i] - ma) ** 2; bb += (b[i] - mb) ** 2; } return ab / Math.sqrt(aa * bb); };
  const build = frames => ({grays:frames, similarity:frames.map(f => corr(f, A)), firstLike:frames.map(f => corr(f, frames[0])), adjacent:frames.map((f, i) => i ? corr(f, frames[i - 1]) : null)});
  // 043-A 那样：0–17 帧是参考图，18–35 帧均匀叠化到正文
  const fade = Array.from({length:60}, (_, k) => { const t = Math.min(1, Math.max(0, (k - 17) / 18)); return A.map((a, i) => a * (1 - t) + B[i] * t); });
  const long = planSkip({fps:30, frames:150, shotFrames:60, withRef:true, ...build(fade)});
  assert.ok(long.skip > 30 && long.skip <= 39, `剪过 1 秒、不超过 1.3 秒；实际 ${long.skip}`);
  const tight = planSkip({fps:30, frames:93, shotFrames:60, withRef:true, ...build(fade)});
  assert.deepEqual([tight.skip, tight.limitedBy], [33, '剩下的不能比镜头短'], '余量只有 33 帧：照余量剪，不多申请');
  // 不是叠化（参考图停 20 帧后一帧帧平移）：最多 1 秒
  const shift = Array.from({length:60}, (_, k) => { const s = Math.max(0, k - 20) * 3; return A.map((_, i) => A[(i + s) % N]); });
  assert.ok(planSkip({fps:30, frames:150, shotFrames:60, withRef:true, ...build(shift)}).skip <= 30);
});
test('剪帧（2026-11-30 复核）：老办法当下限——先从黑淡入、中间闪一帧都不会比老办法剪得少；只和第 0 帧像、和参考图不像的慢推不剪满', async () => {
  const {planSkip, legacyEnd} = await import('../tools/lib/ref-trim.mjs');
  const base = {fps:30, frames:150, shotFrames:60, withRef:true}, N = 46;
  // 开头 3 帧从黑淡入（和参考图不像），第 3–20 帧是参考图，第 21 帧硬切
  const a = {similarity:Array.from({length:N}, (_, k) => k < 3 ? 0.2 + 0.2 * k : k <= 20 ? 0.98 : 0.1), firstLike:Array.from({length:N}, (_, k) => k < 3 ? (k ? 0.5 : 1) : k <= 20 ? 0.3 : 0.05),
    adjacent:Array.from({length:N}, (_, k) => k === 0 ? null : k === 21 ? 0.2 : k < 4 ? 0.7 : 0.99)};
  assert.equal(planSkip({...base, ...a}).skip, 21, '从黑淡入：剪到参考图结束');
  // 第 0–3 帧参考图，第 4 帧闪一帧，第 5–18 帧又是参考图，第 19 帧硬切
  const sr = Array.from({length:N}, (_, k) => k === 4 ? 0.3 : k <= 18 ? 0.98 : 0.1);
  assert.equal(planSkip({...base, similarity:sr, firstLike:sr, adjacent:Array.from({length:N}, (_, k) => k === 0 ? null : [4, 5, 19].includes(k) ? 0.3 : 0.99)}).skip, 19, '中间闪一帧：剪到参考图结束');
  // 第 0 帧和参考图只有 0.65（构图相近的正常内容），之后慢推，和第 0 帧一直 ≥0.9：不剪满 1 秒
  const push = planSkip({...base, similarity:Array.from({length:N}, (_, k) => 0.65 - k * 0.002), firstLike:Array.from({length:N}, (_, k) => 1 - k * 0.002), adjacent:Array.from({length:N}, (_, k) => k ? 0.999 : null)});
  assert.equal(push.skip, 10, '正常慢推只固定跳');
  // 下限的定义：固定帧之后和参考图 ≥0.9 接着剪
  assert.deepEqual(legacyEnd([...Array(16).fill(0.95), ...Array(30).fill(0.5)], 30), {end:16, stuck:false});
});
test('剪帧（2026-11-30 复核）：参考图停过 1 秒才开始叠化的，确认是叠化就剪到叠化结束（最多 1.3 秒）；停过 1 秒后硬切仍按一直像剪 1 秒', async () => {
  const {planSkip} = await import('../tools/lib/ref-trim.mjs');
  const N = 576, rnd = seed => Array.from({length:N}, (_, i) => (Math.sin(i * 12.9898 + seed * 78.233) * 43758.5453 % 1 + 1) % 1 * 255);
  const A = rnd(5), B = rnd(6), corr = (a, b) => { const ma = a.reduce((x, y) => x + y) / N, mb = b.reduce((x, y) => x + y) / N; let ab = 0, aa = 0, bb = 0; for (let i = 0; i < N; i++) { ab += (a[i] - ma) * (b[i] - mb); aa += (a[i] - ma) ** 2; bb += (b[i] - mb) ** 2; } return ab / Math.sqrt(aa * bb); };
  const build = frames => ({grays:frames, similarity:frames.map(f => corr(f, A)), firstLike:frames.map(f => corr(f, frames[0])), adjacent:frames.map((f, i) => i ? corr(f, frames[i - 1]) : null)});
  const fade = (s, e) => Array.from({length:60}, (_, k) => { const t = Math.min(1, Math.max(0, (k - s) / (e - s))); return A.map((a, i) => a * (1 - t) + B[i] * t); });
  const late = planSkip({fps:30, frames:150, shotFrames:60, withRef:true, ...build(fade(25, 37))});
  assert.ok(late.skip > 30 && late.skip <= 39, `停到第 25 帧、叠化到第 37 帧：剪过 1 秒，实际 ${late.skip}`);
  const capped = planSkip({fps:30, frames:150, shotFrames:60, withRef:true, ...build(fade(25, 40))});
  assert.deepEqual([capped.skip, capped.limitedBy], [39, '最多跳 1.3 秒'], '叠化拖过 1.3 秒：剪满 1.3 秒');
  // 参考图停到第 33 帧后硬切：不是叠化，仍按一直像剪 1 秒（和以前一样）
  const hard = Array.from({length:60}, (_, k) => (k < 33 ? A : B));
  assert.deepEqual([planSkip({fps:30, frames:150, shotFrames:60, withRef:true, ...build(hard)}).skip], [30]);
});
