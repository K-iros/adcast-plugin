// 2026-11-26：一镜里换底时，几段画面编码参数不一样（静图缓推那段是全范围 yuvj420p，视频那段是 yuv420p）就重新编码一次再拼，
// 不再直接 -c copy 拼出“中途换编码参数”的文件——那种文件 3050 背景检查用 -stream_loop -1 取样时 ffmpeg 8.1 空转不退（教育片 1306 的 shot_019）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {normalizeClip, concatClips, probe, streamParams} from '../tools/lib/media.mjs';

const ff = (args, cwd) => assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', ...args], {cwd}).status, 0);
const frameKinds = file => new Set(spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v', '-show_entries', 'frame=pix_fmt,color_range', '-of', 'csv=p=0', file], {encoding:'utf8'}).stdout.trim().split('\n').map(l => l.replace(/,$/u, '')));
const loopSampleOk = (file, seconds) => spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-stream_loop', '-1', '-i', file, '-t', String(seconds), '-an', '-vf', 'setpts=PTS-STARTPTS,fps=2,scale=96:54,format=gray', '-f', 'rawvideo', '-'], {timeout:15_000}).error?.code !== 'ETIMEDOUT';

test('静图缓推 + 709 视频换底：整理后两段参数完全一致，直接拼（-c copy），全程一种格式，循环取样不卡', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v32-concat-'));
  try {
    ff(['-f', 'lavfi', '-i', 'testsrc=size=640x360', '-frames:v', '1', 'still.jpg'], dir);
    ff(['-f', 'lavfi', '-i', 'testsrc2=size=540x960:rate=30', '-t', '3', '-pix_fmt', 'yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-c:v', 'libx264', '-preset', 'veryfast', 'clip.mp4'], dir);
    const a = normalizeClip({source:path.join(dir, 'still.jpg'), out:path.join(dir, 'a.mp4'), frames:40, zoom:true});
    const b = normalizeClip({source:path.join(dir, 'clip.mp4'), out:path.join(dir, 'b.mp4'), frames:50});
    assert.equal(streamParams(a), streamParams(b), '整理后编码参数一致（以前 jpg 是全范围 601、视频是 709，中途换参数会让背景检查卡住）');
    const out = concatClips([a, b], path.join(dir, 'out.mp4'));
    assert.equal(streamParams(out), streamParams(a), '直接拼的');
    assert.ok(Math.abs(probe(out).duration - 90 / 30) < 0.05, `总帧数不变，实际 ${probe(out).duration} 秒`);
    assert.equal(frameKinds(out).size, 1, `全程一种像素格式：${[...frameKinds(out)].join(' / ')}`);
    assert.ok(loopSampleOk(out, 2.9), '-stream_loop -1 取样能正常结束');
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
});

test('参数不一样的老片段（比如以前整理的全范围静图段）照旧重新编码再拼，拼出来全程一种格式', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v32-concat-'));
  try {
    ff(['-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=30', '-t', '1', '-pix_fmt', 'yuvj420p', '-c:v', 'libx264', '-preset', 'veryfast', 'a.mp4'], dir);
    ff(['-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30', '-t', '1', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', 'b.mp4'], dir);
    const [a, b] = ['a.mp4', 'b.mp4'].map(f => path.join(dir, f));
    assert.notEqual(streamParams(a), streamParams(b));
    const out = concatClips([a, b], path.join(dir, 'out.mp4'));
    assert.equal(frameKinds(out).size, 1);
    assert.ok(loopSampleOk(out, 1.9));
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
});

test('参数一样的几段照旧直接拼（-c copy），编码参数原样', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v32-concat-'));
  try {
    ff(['-f', 'lavfi', '-i', 'color=c=red:s=640x360', '-frames:v', '1', 'r.png'], dir);
    ff(['-f', 'lavfi', '-i', 'color=c=blue:s=640x360', '-frames:v', '1', 'b.png'], dir);
    const a = normalizeClip({source:path.join(dir, 'r.png'), out:path.join(dir, 'a.mp4'), frames:20});
    const b = normalizeClip({source:path.join(dir, 'b.png'), out:path.join(dir, 'b.mp4'), frames:25});
    assert.equal(streamParams(a), streamParams(b));
    const out = concatClips([a, b], path.join(dir, 'out.mp4'));
    assert.equal(streamParams(out), streamParams(a), '直接拼的，编码参数和原片一样');
    assert.ok(Math.abs(probe(out).duration - 45 / 30) < 0.05);
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
});

// 2026-11-30（复核第 1 条）：jpg 静图解出来是全范围，万相视频不带范围标记。整理时不统一，拼接重编码会把视频段当成全范围，颜色发灰（黑 0→7、白 255→245）。
// 现在每段都统一成有限范围并标 tv；这里真的解码比颜色：视频段的黑、灰、白三块和原视频一致，静图段和原图一致。
const rgbFrames = (file, w = 64, h = 36) => { const b = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `scale=${w}:${h}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], {maxBuffer:1 << 28}).stdout; const n = w * h * 3; return Array.from({length:b.length / n}, (_, i) => b.subarray(i * n, (i + 1) * n)); };
const patch = (frame, x0, x1, w = 64, h = 36) => { let s = 0, c = 0; for (let y = 4; y < h - 4; y += 1) for (let x = x0; x < x1; x += 1) for (let k = 0; k < 3; k += 1) { s += frame[(y * w + x) * 3 + k]; c += 1; } return s / c; };
const mad = (a, b) => { let s = 0; for (let i = 0; i < a.length; i += 1) s += Math.abs(a[i] - b[i]); return s / a.length; };
const rangeOf = file => spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=color_range', '-of', 'csv=p=0', file], {encoding:'utf8'}).stdout.trim();

test('全范围静图 + 不带范围标记的视频：整理后都是有限范围，拼接后颜色不发灰', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v32-color-'));
  try {
    ff(['-f', 'lavfi', '-i', 'testsrc=size=640x360', '-frames:v', '1', 'still.jpg'], dir);
    // 黑 | 中灰 | 白 三块，编码时不写范围标记（万相视频就是这样）
    ff(['-f', 'lavfi', '-i', 'color=c=0x808080:s=960x540:r=30,drawbox=x=0:y=0:w=320:h=540:color=black:t=fill,drawbox=x=640:y=0:w=320:h=540:color=white:t=fill', '-t', '2', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '12', 'clip.mp4'], dir);
    assert.equal(rangeOf(path.join(dir, 'clip.mp4')), 'unknown', '测试视频确实不带范围标记');
    const a = normalizeClip({source:path.join(dir, 'still.jpg'), out:path.join(dir, 'a.mp4'), frames:20});
    const b = normalizeClip({source:path.join(dir, 'clip.mp4'), out:path.join(dir, 'b.mp4'), frames:30});
    assert.equal(rangeOf(a), 'tv', '全范围静图整理后换算成有限范围');
    assert.notEqual(rangeOf(b), 'pc', '视频整理后不是全范围（没写范围标记按 H.264 标准就是有限范围）');
    const out = concatClips([a, b], path.join(dir, 'out.mp4'));
    const got = rgbFrames(out), ref = rgbFrames(b), still = rgbFrames(a);
    assert.equal(got.length, 50);
    for (const k of [5, 15, 25]) {
      const f = got[20 + k];
      assert.ok(patch(f, 2, 19) <= 6, `视频段第 ${k} 帧黑块 ${patch(f, 2, 19).toFixed(1)}，应接近 0`);
      assert.ok(Math.abs(patch(f, 25, 39) - 128) <= 5, `视频段第 ${k} 帧中灰 ${patch(f, 25, 39).toFixed(1)}，应接近 128`);
      assert.ok(patch(f, 45, 62) >= 249, `视频段第 ${k} 帧白块 ${patch(f, 45, 62).toFixed(1)}，应接近 255`);
      assert.ok(mad(f, ref[k]) <= 3, `视频段第 ${k} 帧和单独整理的那段平均差 ${mad(f, ref[k]).toFixed(1)}`);
    }
    assert.ok(mad(got[3], still[3]) <= 3, `静图段和单独整理的那段平均差 ${mad(got[3], still[3]).toFixed(1)}`);
    const jpg = rgbFrames(path.join(dir, 'still.jpg'))[0];
    assert.ok(mad(got[3], jpg) <= 5, `静图段和原图平均差 ${mad(got[3], jpg).toFixed(1)}`);
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
});

// 2026-11-30（用户定“这次一起修”）：整理后的片段一律是 BT.601 矩阵。3050 渲染用的 HyperFrames 抽帧（ffmpeg -vf fps=30 直接出 jpg）不认矩阵标记、一律按 601 读，
// 所以 709 的素材要换算，没标的（万相视频、PNG）本来就按 601 读、不能变。这里用真文件比颜色：每种素材整理后按 HyperFrames 的方式抽帧，和素材本来的颜色比。
const hfFrame = (file, index, dir) => { // HyperFrames 抽帧：-ss 0 -i 文件 -t 1 -vf fps=30 出 jpg，再按 jpg 读成 RGB
  const out = path.join(dir, `hf-${path.basename(file)}-%03d.jpg`);
  assert.equal(spawnSync('ffmpeg', ['-v', 'error', '-y', '-ss', '0', '-i', file, '-t', '1', '-vf', 'fps=30', '-q:v', '2', out]).status, 0);
  return rgbFrames(out.replace('%03d', String(index + 1).padStart(3, '0')))[0];
};
const truthFrame = (file, index) => rgbFrames(file)[index]; // 按素材自己标的矩阵、范围解码（ffmpeg 认标记）

test('五种素材（709 视频、601 视频、不标的视频、PNG、jpg）整理后标记一致，按 HyperFrames 的抽帧方式颜色都对；单独和换底拼起来都一样', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v32-matrix-'));
  try {
    const src = 'smptehdbars=size=640x360:rate=30'; // 大色块：比颜色不受细线条色度采样的影响
    ff(['-f', 'lavfi', '-i', src, '-t', '2', '-vf', 'scale=out_color_matrix=bt709,format=yuv420p', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-c:v', 'libx264', '-crf', '10', 'v709.mp4'], dir);
    ff(['-f', 'lavfi', '-i', src, '-t', '2', '-vf', 'scale=out_color_matrix=bt601,format=yuv420p', '-colorspace', 'smpte170m', '-c:v', 'libx264', '-crf', '10', 'v601.mp4'], dir);
    ff(['-f', 'lavfi', '-i', src, '-t', '2', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-crf', '10', 'vunk.mp4'], dir);
    // 图片用几块饱和纯色（对矩阵错误最敏感，又不受色度采样影响）
    const flat = 'color=c=0xD23C28:s=640x360,drawbox=x=320:y=0:w=320:h=360:color=0x28A05A:t=fill,drawbox=x=0:y=180:w=320:h=180:color=0x3C50C8:t=fill';
    ff(['-f', 'lavfi', '-i', flat, '-frames:v', '1', 'img.png'], dir);
    ff(['-f', 'lavfi', '-i', flat, '-frames:v', '1', '-q:v', '2', 'img.jpg'], dir);
    const kinds = {v709:'v709.mp4', v601:'v601.mp4', vunk:'vunk.mp4', png:'img.png', jpg:'img.jpg'};
    const n = Object.fromEntries(Object.entries(kinds).map(([k, f]) => [k, normalizeClip({source:path.join(dir, f), out:path.join(dir, `n-${k}.mp4`), frames:20})]));
    const tags = f => spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=color_range,color_space', '-of', 'csv=p=0', f], {encoding:'utf8'}).stdout.trim();
    for (const [k, f] of Object.entries(n)) assert.equal(tags(f), 'tv,bt470bg', `${k} 整理后写明有限范围、601`);
    assert.equal(new Set(Object.values(n).map(streamParams)).size, 1, '五种整理后编码参数完全一致');
    const truth = {v709:truthFrame(path.join(dir, 'v709.mp4'), 5), v601:truthFrame(path.join(dir, 'v601.mp4'), 5), vunk:truthFrame(path.join(dir, 'vunk.mp4'), 5),
      png:rgbFrames(path.join(dir, 'img.png'))[0], jpg:rgbFrames(path.join(dir, 'img.jpg'))[0]};
    const still = k => k === 'png' || k === 'jpg';
    for (const k of Object.keys(kinds)) {
      const got = hfFrame(n[k], 5, dir);
      assert.ok(mad(got, truth[k]) <= 3, `${k}：HyperFrames 抽帧和素材本来的颜色平均差 ${mad(got, truth[k]).toFixed(2)}`);
    }
    // 不标的视频：和以前的读法一致（以前就是按 601 读，看着是对的，不能变）
    assert.ok(mad(hfFrame(n.vunk, 5, dir), hfFrame(path.join(dir, 'vunk.mp4'), 5, dir)) <= 1.5, '不标的视频不变色');
    // 换底：各种前后组合直接拼，前后两段的颜色都对
    for (const [x, y] of [['v709', 'jpg'], ['jpg', 'v709'], ['vunk', 'v709'], ['v709', 'png'], ['png', 'vunk'], ['v601', 'v709']]) {
      const out = concatClips([n[x], n[y]], path.join(dir, `cat-${x}-${y}.mp4`));
      assert.equal(streamParams(out), streamParams(n[x]), `${x}+${y} 直接拼`);
      assert.ok(mad(hfFrame(out, 5, dir), truth[x]) <= 3, `${x}+${y} 前一段`);
      assert.ok(mad(hfFrame(out, 25, dir), still(y) ? truth[y] : truthFrame(path.join(dir, kinds[y]), 5)) <= 3, `${x}+${y} 后一段`);
    }
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
});
