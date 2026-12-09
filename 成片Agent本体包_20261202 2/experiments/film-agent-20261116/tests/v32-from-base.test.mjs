// v3.2：叠层来源“本镜底画面”（set_layers 的 from_base）——代码按框从本镜底裁出来，不另外生成；blur 给数字就是模糊（照案例把底虚化时用整幅框做一次换底）。
// 11/26：裁出的叠层和底一帧一帧对上（按 at 出现的那一帧起截、长度等于元素窗口；底的起点、放慢、contain 留边都算进去），用真 ffmpeg 验。
// 中性假数据（假案例、ffmpeg 现做的假底视频），不调模型、不花钱。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {neutralCase, ROOT} from './fixtures/neutral-case.mjs';
import {cropFilter, contentRect, clampBox} from '../tools/lib/from-base.mjs';

const write = (file, value) => { fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, JSON.stringify(value)); };
function calls(file, env, list) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, file)], {cwd:ROOT, env, stdio:['pipe', 'pipe', 'inherit']});
    let buf = '', i = 0; const out = [];
    const next = () => { if (i >= list.length) { child.kill(); resolve(out); return; } const [name, args] = list[i]; i += 1; child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:i + 1, method:'tools/call', params:{name, arguments:args}})}\n`); };
    child.stdout.on('data', d => { buf += d; const ls = buf.split('\n'); buf = ls.pop();
      for (const l of ls) { const m = JSON.parse(l); if (m.id === 1) next(); else { out.push((m.result?.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n') || JSON.stringify(m.error || m)); next(); } } });
    child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:1, method:'initialize', params:{protocolVersion:'2025-06-18'}})}\n`);
  });
}
const probe = file => JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', file], {encoding:'utf8'}).stdout);

function setup(baseKind = 'video', {seconds = 3, size = '1280x720', start = 0, fit = 'cover'} = {}) {
  const c = neutralCase({tag:'v32-from-base'}), run = path.join(c.dir, 'run'), st = path.join(run, 'state');
  write(path.join(run, 'task.json'), {task:{playbook:'case-0to1', caseId:c.caseId, product:c.productId, steps:[3, 3]}});
  write(path.join(st, 'shots.json'), {fps:30, shots:[{id:'shot_001', paragraph:1, text:'甲乙丙丁戊己', startFrame:0, endFrame:60, frames:60, seconds:2}]});
  write(path.join(st, 'alignment', 'shot_001.json'), {totalFrames:60, characters:Array.from('甲乙丙丁戊己').map((character, k) => ({character, startFrame:k * 10, endFrame:k * 10 + 10}))});
  if (baseKind === 'color') write(path.join(st, 'visuals', 'shot_001.json'), {shotId:'shot_001', kind:'color', color:'#000000'});
  else {
    const file = path.join(st, 'media', 'generated', 'shot_001-base.mp4'); fs.mkdirSync(path.dirname(file), {recursive:true});
    spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=gray:size=${size}:rate=30:duration=${seconds}`, '-vf', "geq=lum='min(255,N*4)':cb=128:cr=128", '-pix_fmt', 'yuv420p', file]);
    write(path.join(st, 'visuals', 'shot_001.json'), {shotId:'shot_001', kind:'generated', file, prompt:'底', fit, start});
  }
  return {c, run, st, env:c.env(run, {AGENT_NAME:'导演'})};
}

test('from_base：按框从本镜底视频裁出叠层（尺寸按框、长度按元素窗口），来源记成本镜底画面', async () => {
  const {c, st, env} = setup();
  try {
    const [r] = await calls('tools/footage.mjs', env, [['set_layers', {shot_id:'shot_001', layers:[{name:'局部放大', element:'局部放大', from_base:{box:{x:250, y:250, w:500, h:500}}, placement:'画中画', box:{x:300, y:150, w:400, h:400}, at:'丙丁'}]}]]);
    const saved = JSON.parse(fs.readFileSync(path.join(st, 'layers', 'shot_001.json'), 'utf8')).layers[0];
    assert.equal(saved.source.kind, 'from_base', r);
    assert.deepEqual(saved.source.box, {x:250, y:250, w:500, h:500});
    const p = probe(saved.file);
    assert.equal(p.streams[0].width, 960); assert.equal(p.streams[0].height, 540);
    assert.equal(frames(saved.file), 40, '念到「丙丁」（第 20 帧）出现、到镜头结尾：正好 40 帧');
    assert.match(r, /本镜底画面裁出/u);
  } finally { c.cleanup(); }
});

test('from_base：整幅加模糊（照案例虚化底用来换底）；底是纯色时说清楚不能裁；四个来源只能给一个', async () => {
  const a = setup();
  try {
    const [r] = await calls('tools/footage.mjs', a.env, [['set_layers', {shot_id:'shot_001', layers:[{name:'虚化底', element:'虚化底', from_base:{blur:12}, placement:'换底', at:'甲乙'}]}]]);
    const saved = JSON.parse(fs.readFileSync(path.join(a.st, 'layers', 'shot_001.json'), 'utf8')).layers[0];
    assert.equal(saved.source.blur, 12, r); assert.equal(probe(saved.file).streams[0].width, 1920);
    assert.equal(frames(saved.file), 60, '换底从 at「甲乙」（第 0 帧）到下一次换底或镜头结尾：整镜 60 帧');
    const [both] = await calls('tools/footage.mjs', a.env, [['set_layers', {shot_id:'shot_001', layers:[{name:'甲', element:'甲', from_base:{}, video_id:'x', placement:'画中画', box:{x:300, y:150, w:400, h:400}}]}]]);
    assert.match(both, /clip_id、image_id、video_id、from_base 要给且只给一个/u);
  } finally { a.c.cleanup(); }
  const b = setup('color');
  try {
    const [r] = await calls('tools/footage.mjs', b.env, [['set_layers', {shot_id:'shot_001', layers:[{name:'局部', element:'局部', from_base:{box:{x:0, y:0, w:500, h:500}}, placement:'画中画', box:{x:300, y:150, w:400, h:400}}]}]]);
    assert.match(r, /底是纯色，没有可以放大的局部/u);
  } finally { b.c.cleanup(); }
});

test('裁框按 1920×1080 的显示画面算；contain 的框收进画面实际区域；模糊有上限；说明里按用途选、不再只举教育例子', () => {
  assert.match(cropFilter({box:{x:0, y:0, w:500, h:500}, startFrame:20, endFrame:60}), /trim=start_frame=20:end_frame=60,setpts=PTS-STARTPTS,crop=960:540:0:0/u);
  assert.match(cropFilter({blur:200}), /gblur=sigma=80/u, '模糊有上限');
  const rect = contentRect('contain', {width:960, height:720});
  assert.deepEqual(rect, {x:125, y:0, w:750, h:1000}, '4:3 的底 contain 在 16:9 画面里左右各留 125');
  assert.deepEqual(clampBox({x:0, y:0, w:400, h:500}, rect), {x:125, y:0, w:275, h:500}, '框伸进留边的那部分去掉');
  assert.deepEqual(contentRect('cover', {width:960, height:720}), {x:0, y:0, w:1000, h:1000});
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'footage.mjs'), 'utf8');
  assert.match(src, /放大看底画面里的某个局部用 from_base/u);
  assert.doesNotMatch(src, /成绩截图/u);
});

// 底每帧亮度 Y = 帧号 × 4（limited range），转灰度后约为 (Y − 16) × 255 / 219
const lumaAt = (file, n) => { const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-vf', `select=eq(n\\,${n}),scale=8:8,format=gray`, '-frames:v', '1', '-f', 'rawvideo', 'pipe:1'], {maxBuffer:1 << 20});
  const b = r.stdout; let t = 0; for (const v of b) t += v; return b.length ? t / b.length : -1; };
const grayOf = frame => (Math.min(255, frame * 4) - 16) * 255 / 219; // 只用来粗看“是不是后面的帧”
/** 叠层第 k 帧和本镜整理好的底（tmp/from-base 里那份）第 start+k 帧一样亮（逐帧对上）。 */
function sameAsBase(run, layerFile, start, ks = [0, 5, 10]) {
  const dir = path.join(run, 'tmp', 'from-base'), base = path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.mp4')));
  for (const k of ks) { const a = lumaAt(layerFile, k), b = lumaAt(base, start + k); assert.ok(Math.abs(a - b) <= 2.5, `叠层第 ${k} 帧 ${a.toFixed(1)}，底第 ${start + k} 帧 ${b.toFixed(1)}`); }
}
function frames(file) { return Number(spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', file], {encoding:'utf8'}).stdout.trim()); }
const layerAt = at => ({name:'局部放大', element:'局部放大', from_base:{box:{x:250, y:250, w:500, h:500}}, placement:'画中画', box:{x:300, y:150, w:400, h:400}, at});

test('from_base 按 at 对齐（真 ffmpeg）：念到「丙丁」（第 20 帧）才出现，叠层第一帧就是底的第 20 帧，长度正好到镜头结尾 40 帧', async () => {
  const {c, st, env} = setup();
  try {
    const [r] = await calls('tools/footage.mjs', env, [['set_layers', {shot_id:'shot_001', layers:[layerAt('丙丁')]}]]);
    const saved = JSON.parse(fs.readFileSync(path.join(st, 'layers', 'shot_001.json'), 'utf8')).layers[0];
    assert.equal(frames(saved.file), 40, r);
    sameAsBase(path.dirname(st), saved.file, 20);
    assert.ok(lumaAt(saved.file, 0) > grayOf(15), '叠层开头是底后面的画面，不是底的开头');
  } finally { c.cleanup(); }
});

test('from_base 对齐考虑底的起点和放慢：底从 0.5 秒起取、底只有 1 秒被放慢时，叠层每一帧都和显示出来的底同一时刻那一帧一样', async () => {
  const a = setup('video', {start:0.5});
  try {
    await calls('tools/footage.mjs', a.env, [['set_layers', {shot_id:'shot_001', layers:[layerAt('丙丁')]}]]);
    const saved = JSON.parse(fs.readFileSync(path.join(a.st, 'layers', 'shot_001.json'), 'utf8')).layers[0];
    sameAsBase(path.dirname(a.st), saved.file, 20);
  } finally { a.c.cleanup(); }
  const b = setup('video', {seconds:1});
  try {
    await calls('tools/footage.mjs', b.env, [['set_layers', {shot_id:'shot_001', layers:[layerAt('丙丁')]}]]);
    const saved = JSON.parse(fs.readFileSync(path.join(b.st, 'layers', 'shot_001.json'), 'utf8')).layers[0];
    sameAsBase(path.dirname(b.st), saved.file, 20);
  } finally { b.c.cleanup(); }
});

test('合成时从整理好的底（baseClip）截：和底同一帧起、长度等于窗口；contain 的底框收进画面实际区域', () => {
  const {c, st, env} = setup('video', {size:'960x720', fit:'contain'});
  try {
    const base = path.join(st, '..', 'tmp-base.mp4');
    spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:size=1920x1080:rate=30:duration=2', '-vf', "geq=lum='min(255,N*4)':cb=128:cr=128", '-pix_fmt', 'yuv420p', base]);
    const code = `const {fromBase} = await import(${JSON.stringify(path.join(ROOT, 'tools/lib/from-base.mjs'))});
      console.log(JSON.stringify(fromBase({shotId:'shot_001', box:{x:0, y:0, w:400, h:500}, startFrame:30, endFrame:50, totalFrames:60, baseClip:${JSON.stringify(base)}})));`;
    const out = spawnSync(process.execPath, ['--input-type=module', '-e', code], {cwd:ROOT, encoding:'utf8', env});
    const r = JSON.parse(out.stdout.trim().split('\n').at(-1) || '{}');
    assert.equal(frames(r.file), 20, out.stderr);
    for (const k of [0, 10]) assert.ok(Math.abs(lumaAt(r.file, k) - lumaAt(base, 30 + k)) <= 2.5, `叠层第 ${k} 帧 ${lumaAt(r.file, k)}，底第 ${30 + k} 帧 ${lumaAt(base, 30 + k)}`);
    const p = probe(r.file); assert.equal(p.streams[0].width, 528, '框 x 0–400 收进 contain 区域 125–400（275/1000×1920≈528）');
  } finally { c.cleanup(); }
});
