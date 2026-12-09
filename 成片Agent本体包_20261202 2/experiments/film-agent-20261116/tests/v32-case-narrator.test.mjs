// v3.2：案例讲述人画像（scripts/case-narrator.mjs）。音高用 ffmpeg 现做的高、低音调假视频量；挑音色那步用假的判断结果，不调 Codex、不花钱。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {neutralCase} from './fixtures/neutral-case.mjs';
import {measurePitch, genderOf, genderFromText, audioSources, candidatesFor, checkPick, pickVoice, narratorFor, narratorFile, loadVoices, okModels, DEFAULT_MODEL, GENDER_LINE_HZ} from '../scripts/case-narrator.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'v32-narrator-'));
/** 假视频：基频 f 加两个谐波（像人声那样有泛音），配一段测试画面。 */
function toneVideo(file, f, seconds = 3) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `aevalsrc=0.5*sin(2*PI*${f}*t)+0.3*sin(4*PI*${f}*t)+0.15*sin(6*PI*${f}*t):s=44100:d=${seconds}`,
    '-f', 'lavfi', '-i', `testsrc=size=320x240:rate=25:duration=${seconds}`, '-shortest', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', file]);
  assert.equal(r.status, 0, String(r.stderr));
  return file;
}
const toneWav = (file, f, seconds = 3) => { const r = spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `sine=frequency=${f}:sample_rate=16000:duration=${seconds}`, file]); assert.equal(r.status, 0, String(r.stderr)); return file; };

/** 假判断：按给的清单挑前三个（或按 bad 故意挑错），记下每次收到的提示。 */
function fakeJudge({bad = null} = {}) {
  const calls = [];
  const judge = async ({prompt}) => {
    calls.push(JSON.parse(prompt));
    const ids = JSON.parse(prompt).音色清单.map(s => s.split('｜')[0]);
    if (bad && calls.length <= bad.times) return {result:bad.result(ids), model:'fake'};
    return {result:{首选:{voice:ids[0], 理由:'语气贴'}, 备选:[{voice:ids[1], 理由:'也行'}, {voice:ids[2], 理由:'也行'}]}, model:'fake'};
  };
  return {judge, calls};
}

test('音高：低音调假视频判男声、高音调判女声，中位数量得准', () => {
  const dir = tmp();
  try {
    const low = measurePitch(toneVideo(path.join(dir, 'low.mp4'), 120)), high = measurePitch(toneVideo(path.join(dir, 'high.mp4'), 240));
    assert.ok(Math.abs(low.median - 120) < 2, `低音 ${low.median}`); assert.ok(Math.abs(high.median - 240) < 3, `高音 ${high.median}`);
    assert.ok(low.voicedSeconds > 2 && high.voicedSeconds > 2);
    assert.equal(genderOf(low.median).性别, '男'); assert.equal(genderOf(high.median).性别, '女');
    assert.equal(genderOf(low.median).接近界线, false);
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
});

test('界线：165 Hz 以下男声；150–180 Hz 算接近界线，案例卡明说了男声 / 女声就照它；两条音轨判出来不一样也标拿不准', () => {
  assert.equal(genderOf(GENDER_LINE_HZ - 0.1).性别, '男'); assert.equal(genderOf(GENDER_LINE_HZ).性别, '女');
  const near = genderOf(170);
  assert.equal(near.性别, '女'); assert.equal(near.接近界线, true); assert.match(near.依据, /接近界线/u);
  assert.equal(genderOf(170, {text:'画外音，年轻男声，语速快'}).性别, '男');
  assert.equal(genderOf(120, {text:'女声'}).性别, '男', '不在界线附近就照音高，不看字');
  assert.equal(genderOf(200, {other:140}).接近界线, true);
  assert.equal(genderFromText('学长/学姐'), null); assert.equal(genderFromText('男声女声都有'), null);
  assert.throws(() => genderOf(null), /没量出/u);
});

test('音频来源：案例目录有人声分离的 audio/vocals.wav 先用它，原片音轨作对照；源视频不在用同目录 audio16k.wav', () => {
  const dir = tmp();
  try {
    const caseDir = path.join(dir, 'case'); fs.mkdirSync(path.join(caseDir, 'audio'), {recursive:true});
    toneWav(path.join(caseDir, 'audio', 'vocals.wav'), 220);
    const src = toneVideo(path.join(dir, 'source.mp4'), 230);
    let list = audioSources({source:src}, caseDir);
    assert.deepEqual(list.map(s => s.kind), ['人声分离', '原片']);
    fs.rmSync(src); toneWav(path.join(dir, 'audio16k.wav'), 230);
    list = audioSources({source:src}, caseDir);
    assert.match(list[1].label, /audio16k/u);
    fs.rmSync(path.join(caseDir, 'audio', 'vocals.wav')); fs.rmSync(path.join(dir, 'audio16k.wav'));
    assert.deepEqual(audioSources({source:src}, caseDir), []);
  } finally { fs.rmSync(dir, {recursive:true, force:true}); }
});

test('候选和核对：只列同性别、试调通过模型的音色；不在清单、性别不对、重复、备选不够都打回', () => {
  const voices = loadVoices();
  assert.ok(okModels(voices).includes(DEFAULT_MODEL));
  const female = candidatesFor(voices, DEFAULT_MODEL, '女'), male = candidatesFor(voices, DEFAULT_MODEL, '男');
  assert.ok(female.length >= 3 && male.length >= 3);
  assert.ok(female.every(v => v.性别 === '女') && male.every(v => v.性别 === '男'));
  assert.throws(() => candidatesFor({models:{a:[]}, probe:{results:[{model:'a', ok:false}]}}, 'a', '女'), /试调通过/u);
  const [a, b, c] = female.map(v => v.id), m = male[0].id;
  assert.equal(checkPick({首选:{voice:a, 理由:'x'}, 备选:[{voice:b, 理由:'y'}, {voice:c, 理由:'z'}]}, female, '女').ok, true);
  const cases = [
    [{首选:{voice:'nobody', 理由:'x'}, 备选:[{voice:b, 理由:'y'}, {voice:c, 理由:'z'}]}, /不在给的女声清单里/u],
    [{首选:{voice:m, 理由:'x'}, 备选:[{voice:b, 理由:'y'}, {voice:c, 理由:'z'}]}, /不在给的女声清单里/u],
    [{首选:{voice:a, 理由:'x'}, 备选:[{voice:a, 理由:'y'}, {voice:c, 理由:'z'}]}, /重复/u],
    [{首选:{voice:a, 理由:'x'}, 备选:[{voice:b, 理由:'y'}]}, /备选要 2 个/u],
    [{首选:{voice:a, 理由:''}, 备选:[{voice:b, 理由:'y'}, {voice:c, 理由:'z'}]}, /没写理由/u]];
  for (const [result, why] of cases) assert.match(checkPick(result, female, '女').problems.join('；'), why);
  // 性别核对：候选里混进别的性别（清单本身错了）也拦住
  assert.match(checkPick({首选:{voice:m, 理由:'x'}, 备选:[{voice:b, 理由:'y'}, {voice:c, 理由:'z'}]}, [...female, male[0]], '女').problems.join(''), /是男声/u);
});

test('挑音色：第一次挑错就带着问题再问一次；两次都错就报错、不写', async () => {
  const female = candidatesFor(loadVoices(), DEFAULT_MODEL, '女');
  const once = fakeJudge({bad:{times:1, result:() => ({首选:{voice:'nobody', 理由:'x'}, 备选:[]})}});
  const got = await pickVoice({caseCard:{voice:{tone:'清亮'}}, gender:'女', model:DEFAULT_MODEL, candidates:female, judge:once.judge});
  assert.equal(got.attempts, 2); assert.equal(once.calls.length, 2);
  assert.ok(once.calls[1].上一次的问题.some(p => /nobody/u.test(p)));
  assert.equal(once.calls[0].讲述人.语气, '清亮'); assert.match(once.calls[0].讲述人性别, /女声/u);
  const always = fakeJudge({bad:{times:9, result:ids => ({首选:{voice:ids[0], 理由:'x'}, 备选:[{voice:ids[0], 理由:'y'}, {voice:ids[1], 理由:'z'}]})}});
  await assert.rejects(pickVoice({caseCard:{}, gender:'女', model:DEFAULT_MODEL, candidates:female, judge:always.judge}), /两次都没过核对/u);
});

test('整条：假案例（高音调假原片）出的 narrator.json 字段齐全，推荐音色在清单里、性别和量的一致', async () => {
  const c = neutralCase({tag:'v32-narrator', product:false, caseCard:{voice:{narratorForm:'纯画外音', tone:'清亮脆快、直爽笃定', persona:'理性科普'}}});
  try {
    const source = toneVideo(path.join(c.dir, 'source.mp4'), 260, 6);
    const entry = {...c.envObj.cases[c.caseId], source}, {judge, calls} = fakeJudge();
    const out = await narratorFor({caseId:c.caseId, entry, judge, now:() => new Date('2026-11-25T12:00:00Z')});
    for (const k of ['性别', '基频中位', '推荐音色', '备选', '算于']) assert.ok(k in out, `缺 ${k}`);
    assert.equal(out.性别, '女'); assert.ok(Math.abs(out.基频中位 - 260) < 3);
    assert.equal(out.算于, '2026-11-25T12:00:00.000Z');
    const catalog = loadVoices().models[DEFAULT_MODEL], byId = new Map(catalog.map(v => [v.id, v]));
    for (const v of [out.推荐音色, ...out.备选]) { assert.equal(v.model, DEFAULT_MODEL); assert.ok(byId.has(v.voice), v.voice); assert.equal(byId.get(v.voice).性别, out.性别); assert.ok(v.理由); }
    assert.equal(out.备选.length, 2);
    assert.equal(new Set([out.推荐音色.voice, ...out.备选.map(b => b.voice)]).size, 3);
    assert.equal(out.量法.接近界线, false); assert.match(out.量法.依据, /165 Hz/u); assert.match(out.量法.音频, /原片音轨/u);
    assert.ok(calls[0].音色清单.every(s => byId.get(s.split('｜')[0])?.性别 === '女'), '只给同性别的候选');
    assert.equal(calls[0].讲述人.人设, '理性科普');
    // 写成文件再读回来（写在临时目录，不动真实 case-library）
    const lib = path.join(c.dir, 'lib'), file = narratorFile(c.caseId, lib);
    fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, JSON.stringify(out));
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).推荐音色, out.推荐音色);
    // --dry：只量音高、列候选，不调判断
    const dry = await narratorFor({caseId:c.caseId, entry, dry:true, judge:() => { throw new Error('dry 不该调'); }});
    assert.equal(dry.性别, '女'); assert.ok(dry.候选.length >= 3); assert.equal(dry.推荐音色, undefined);
  } finally { c.cleanup(); }
});

test('整条：低音调假原片判男声，只从男声里挑；有声帧太少就报错', async () => {
  const c = neutralCase({tag:'v32-narrator-m', product:false, caseCard:{voice:'沉稳的过来人'}});
  try {
    const entry = {...c.envObj.cases[c.caseId], source:toneVideo(path.join(c.dir, 'source.mp4'), 110, 6)}, {judge, calls} = fakeJudge();
    const out = await narratorFor({caseId:c.caseId, entry, judge});
    assert.equal(out.性别, '男'); assert.equal(calls[0].讲述人.描述, '沉稳的过来人');
    assert.equal(loadVoices().models[DEFAULT_MODEL].find(v => v.id === out.推荐音色.voice).性别, '男');
    const short = {...entry, source:toneVideo(path.join(c.dir, 'short.mp4'), 110, 2)};
    await assert.rejects(narratorFor({caseId:c.caseId, entry:short, judge}), /量不准/u);
  } finally { c.cleanup(); }
});
