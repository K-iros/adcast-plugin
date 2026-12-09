// 单测：配音逐字对齐（v2.9.4，tools/lib/voice-align.mjs）和数字念法（tools/lib/spoken.mjs）。不调 FunASR、不调配音：识别结果和重配都用假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pairChars, alignToScript, writeWav, wavInfo, alignFull, nextSpeed, fitAndAlign, PROVENANCE, omittedText, pauseFor, insertClip, voicedRange} from '../tools/lib/voice-align.mjs';
import {spokenForm, numberSpoken, readInteger, displayPairsFor} from '../tools/lib/spoken.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-align-'));
// 听到的字：每个字 0.2 秒，从 start 开始；skip 里的位置不出声（模拟漏听），swap 换成别的字（模拟同音字）
const heardOf = (text, {start = 0, per = 0.2, skip = [], swap = {}} = {}) => {
  const out = []; let t = start;
  Array.from(text).filter(ch => /[\p{L}\p{N}]/u.test(ch)).forEach((ch, i) => { if (skip.includes(i)) return; out.push({character:swap[i] || ch, startSeconds:+t.toFixed(3), endSeconds:+(t + per).toFixed(3)}); t += per; });
  return out;
};
// 合成一条“配音”：每段是一段非零的声音（per 秒一个字），段间插 0.35 秒全零
const fakeWav = (file, paraChars, {rate = 16000, per = 0.2, gap = 0.35} = {}) => {
  const parts = [];
  paraChars.forEach((n, i) => { const b = Buffer.alloc(Math.round(n * per * rate) * 2); for (let k = 0; k < b.length; k += 2) b.writeInt16LE(1000 + (k % 50), k); parts.push(b); if (i < paraChars.length - 1) parts.push(Buffer.alloc(Math.round(gap * rate) * 2)); });
  writeWav(file, Buffer.concat(parts), rate);
  return file;
};

test('数字念法：年份逐位、整数按万千百、小数、百分数、范围、“+”、“两”和“第二”', () => {
  assert.equal(numberSpoken('2024年带出32位清北生，14000名学生平均提分20分。'), '二零二四年带出三十二位清北生，一万四千名学生平均提分二十分。');
  assert.equal(numberSpoken('702分，120-140分，涨了20%，提了3.5分'), '七百零二分，一百二十到一百四十分，涨了百分之二十，提了三点五分');
  assert.equal(numberSpoken('130+的学生，20000+人，2个方法，第2步，2000元，10年，生于1999。'), '一百三十多的学生，两万多人，两个方法，第二步，两千元，十年，生于一九九九。');
  assert.equal(readInteger(100005), '十万零五'); assert.equal(readInteger(1005), '一千零五'); assert.equal(readInteger(0), '零');
  assert.equal(spokenForm('x大于0时'), '艾克斯大于零时', '字母和数字一起转');
  assert.deepEqual(displayPairsFor(['带出32位清北生。没有数字。']), [{spoken:'带出三十二位清北生。', display:'带出32位清北生。'}], '字幕照原样显示');
});

test('配对：同音字、个别字不准仍按位置配上；漏听的字配不上', () => {
  const {pair, exact} = pairChars(Array.from('学而思的老师'), Array.from('二而四的老师'));
  assert.deepEqual(pair, [0, 1, 2, 3, 4, 5]); assert.deepEqual(exact, [false, true, false, true, true, true]);
  const p2 = pairChars(Array.from('甲乙丙丁戊'), Array.from('甲丁戊'));
  assert.deepEqual(p2.pair.map(x => x >= 0), [true, false, false, true, true]);
});

test('以脚本为准：听成别的字照用时间；识别漏听但有时间的按前后推算；不报错', () => {
  const text = '学而思的老师讲得好\n第二段也很好';
  const heard = heardOf(text, {swap:{0:'二', 2:'四'}, skip:[5, 6]});
  const r = alignToScript({text, heard, durationSec:4});
  assert.equal(r.omissions.length, 0, '只漏两个字，不算漏念');
  assert.equal(r.sources[0], 'funasr-near'); assert.equal(r.sources[1], 'funasr-match');
  assert.equal(r.stats.推算, 2); assert.equal(r.stats.同位置听成别的字, 2);
  for (let i = 1; i < r.starts.length; i += 1) assert.ok(r.starts[i] >= r.starts[i - 1], '时间单调');
  assert.equal(r.starts.length, Array.from(text).length, '每个字都有时间，含标点和换行');
});

test('漏念：连续几个字识别里没有、前后也没留出时间，判为漏念；留出了时间的只是没听到，按推算', () => {
  const text = '真把自己当机器了？想升级学习系统，路子已经给你了';
  // 漏念：“想升级学习系统”7 个字没有声音（后面的字紧接着前面）
  const omitted = heardOf(text, {skip:[8, 9, 10, 11, 12, 13, 14]});
  const r = alignToScript({text, heard:omitted, durationSec:5});
  assert.equal(r.omissions.length, 1); assert.equal(r.omissions[0].text, '想升级学习系统'); assert.equal(r.omissions[0].paragraph, 1);
  assert.equal(r.stats.漏念估算, 7);
  // 只是没听到：同样 7 个字，但前后留出了 1.4 秒
  const missed = heardOf(text).filter((_, i) => i < 8 || i > 14);
  const r2 = alignToScript({text, heard:missed, durationSec:5});
  assert.equal(r2.omissions.length, 0); assert.equal(r2.stats.推算, 7);
  const k = Array.from(text).indexOf('学'); assert.ok(r2.starts[k] > 1.6 && r2.starts[k] < 3, '推算的时间落在留出的空里');
});

test('时长调语速：按时长和语速成反比算，限在任务语速上下 0.1；调不动返回 null', () => {
  assert.equal(nextSpeed({speed:1.15, duration:108, target:120, base:1.15}), 1.05);
  assert.equal(nextSpeed({speed:1.15, duration:90, target:120, base:1.15}), 1.05, '差太多也只到下限');
  assert.equal(nextSpeed({speed:1.05, duration:110, target:120, base:1.15}), null, '已经在下限，调不动');
  assert.equal(nextSpeed({speed:1.1, duration:132, target:120, base:1.1}), 1.2);
});

test('漏掉的那一句：按稿子原文取，连着后面的标点；前面是问号补长一点的停顿、逗号短一点', () => {
  const text = '真把自己当机器了？想升级学习系统，路子已经给你了';
  const r = alignToScript({text, heard:heardOf(text, {skip:[8, 9, 10, 11, 12, 13, 14]}), durationSec:5});
  assert.equal(omittedText(text, r.omissions[0]), '想升级学习系统，');
  assert.equal(pauseFor(text, r.omissions[0].at), 0.25); assert.equal(pauseFor('甲乙，丙丁', 3), 0.15);
});

test('听成别的字的词：连着的并成一处，留给人听（不改稿）', () => {
  const text = '这次全都给我上岸';
  const r = alignToScript({text, heard:heardOf(text, {swap:{6:'受', 7:'害'}}), durationSec:3});
  assert.deepEqual(r.nearMisses.map(x => [x.稿子, x.听成]), [['上岸', '受害']]);
});

test('补句：切在漏念处最安静的地方，那一句去掉头尾静音、响度拉齐，前后补停顿，接缝淡入淡出，整条变长', () => {
  const rate = 16000, tone = (sec, amp) => { const b = Buffer.alloc(Math.round(sec * rate) * 2); for (let i = 0; i < b.length / 2; i += 1) b.writeInt16LE(Math.round(Math.sin(i / 5) * amp), i * 2); return b; };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-insert-'));
  writeWav(path.join(dir, 'main.wav'), Buffer.concat([tone(1, 8000), Buffer.alloc(rate * 0.1 * 2), tone(1, 8000)]), rate);
  writeWav(path.join(dir, 'clip.wav'), Buffer.concat([Buffer.alloc(rate * 0.3 * 2), tone(0.5, 2000), Buffer.alloc(rate * 0.4 * 2)]), rate);
  const r = insertClip({wavBytes:fs.readFileSync(path.join(dir, 'main.wav')), clipBytes:fs.readFileSync(path.join(dir, 'clip.wav')), from:0.98, to:1.12, pauseBefore:0.25, pauseAfter:0.12});
  assert.ok(r.cutSeconds >= 1 && r.cutSeconds <= 1.1, `切在静音里（${r.cutSeconds}）`);
  assert.ok(Math.abs(r.clipSeconds - 0.54) < 0.05, `头尾静音去掉了（${r.clipSeconds}）`);
  assert.ok(Math.abs(r.insertedSeconds - (0.25 + r.clipSeconds + 0.12)) < 0.002);
  assert.ok(r.gain > 3, '小声的那一句拉响了');
  const [h, t] = voicedRange(new Float32Array([0, 0, 0, 0]), rate); assert.deepEqual([h, t], [0, 4], '全静音不切');
  fs.rmSync(dir, {recursive:true, force:true});
});

test('整条流程：查出漏念 → 只单独配漏掉的那一句 → 补进整条 → 再听一遍听全了；结果是 3050 能用的逐字对齐', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-align-')), text = '第一段讲完了\n真把自己当机器了？想升级学习系统，路子已经给你了';
  const wav = fakeWav(path.join(dir, 'v.wav'), [6, 16]);
  let heardTimes = 0; const sent = [];
  const recognize = file => { heardTimes += 1; const fixed = file.includes('-fix1');
    return {characters:[...heardOf('第一段讲完了'), ...heardOf('真把自己当机器了想升级学习系统路子已经给你了', {start:1.55, skip:fixed ? [] : [8, 9, 10, 11, 12, 13, 14]})], text:'', seconds:0.1}; };
  const synth = async (sentence, n) => { sent.push({sentence, n}); return fakeWav(path.join(dir, `patch${n}.wav`), [7]); };
  const r = await alignFull({wav, asrText:text, voice:'v', synth, recognize});
  assert.equal(heardTimes, 2); assert.deepEqual(sent, [{sentence:'想升级学习系统，', n:1}], '只单独配了漏掉的那一句');
  assert.equal(r.patches.length, 1); assert.equal(r.patches[0].句, '想升级学习系统，');
  assert.equal(r.rounds[1].漏念.length, 0);
  assert.equal(r.alignment.timingProvenance, PROVENANCE); assert.equal(r.alignment.characters.length, Array.from(text).length);
  assert.ok(r.alignment.characters.every((c, i) => !i || c.startFrame >= r.alignment.characters[i - 1].startFrame));
  assert.ok(r.alignment.warnings.some(w => /单独配了补进去/u.test(w)), '补过句子要写出来（多一处接缝）');
  fs.rmSync(dir, {recursive:true, force:true});
});

test('补了两次还没听到：按估算兜底、标明是估算，不报错', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-align-')), text = '真把自己当机器了？想升级学习系统，路子已经给你了';
  const wav = fakeWav(path.join(dir, 'v.wav'), [16]);
  const recognize = () => ({characters:heardOf(text, {skip:[8, 9, 10, 11, 12, 13, 14]}), text:'', seconds:0.1});
  let n = 0; const synth = async (s, k) => { n += 1; return fakeWav(path.join(dir, `p${k}.wav`), [7]); };
  const r = await alignFull({wav, asrText:text, voice:'v', synth, recognize});
  assert.equal(n, 2, '最多补 2 次');
  assert.ok(r.alignment.characters.some(c => c.source === 'estimated-omitted'));
  assert.ok(r.alignment.warnings.some(w => /估算/u.test(w)));
  fs.rmSync(dir, {recursive:true, force:true});
});

// v2.9.20：补完漏念再核一次时长。假配音：整条时长和语速成反比；有漏念时补进去的那句也和语速成反比（同一个语速配）
function fakeVoice({k, patch = 0}) {
  const calls = [];
  const whole = async rate => { calls.push(['整条', rate]); return {out:`w-${rate}`, voice:'v'}; };
  const measure = file => { const [kind, rate, extra] = file.split('-'); return k / Number(rate) + (kind === 'a' ? Number(extra) : 0); };
  const align = async (take, rate) => { const r = take.out.split('-')[1], add = patch ? patch / Number(r) : 0; calls.push(['对齐', rate]); return {wav:`a-${r}-${add}`, patches:patch ? [{段:1}] : []}; };
  return {whole, measure, align, calls};
}
const RANGE = {target:120, lo:114, hi:126, base:1.15};

test('补句挤超时长：按“整条 + 补句”重算语速，整条重配一次再补，不交给导演删字（11/20 那条的数）', async () => {
  // 11/20：1.15 倍 110.8 秒 → 调到 1.06 倍 120.3 秒 → 补一句多 7.2 秒变 127.4 秒（超 126）
  const v = fakeVoice({k:120.26 * 1.06, patch:7.15 * 1.06});
  const r = await fitAndAlign({...v, speed:1.15, ...RANGE});
  assert.ok(r.duration >= 114 && r.duration <= 126, `重配后在范围里：${r.duration}`);
  assert.equal(r.speed, 1.13);
  assert.ok(r.refit && /补句后 127\.41 秒/u.test(r.refit.原因), JSON.stringify(r.refit));
  assert.deepEqual(r.tried.map(t => t.speed), [1.15, 1.06, 1.13]);
  assert.equal(r.tried[2].补句后, +r.duration.toFixed(2));
  assert.deepEqual(v.calls.filter(c => c[0] === '对齐').map(c => c[1]), [1.06, 1.13], '补句用的是当时的语速');
});

test('补句没挤超、没有漏念、语速到头：都不多配；重配反而更远就留原来那条', async () => {
  const fine = fakeVoice({k:120 * 1.15, patch:2 * 1.15});
  const a = await fitAndAlign({...fine, speed:1.15, ...RANGE});
  assert.equal(a.refit, null); assert.equal(fine.calls.filter(c => c[0] === '整条').length, 1);
  const none = fakeVoice({k:130 * 1.15});
  const b = await fitAndAlign({...none, speed:1.15, ...RANGE});
  assert.equal(b.refit, null, '没有补句的超长由前面调语速管，这里不再重配');
  const edge = fakeVoice({k:125 * 1.25, patch:6 * 1.25});
  const c = await fitAndAlign({...edge, speed:1.25, ...RANGE});
  assert.equal(c.refit, null); assert.ok(c.duration > 126, '语速已经到上限，只能交给导演');
  // 重配后更远：整条在新语速下变长（假配音故意反着来）
  const worse = fakeVoice({k:120 * 1.06, patch:8 * 1.06});
  const measure = file => (file.endsWith('1.13') || file.includes('-1.13-') ? 140 : worse.measure(file));
  const d = await fitAndAlign({...worse, measure, speed:1.06, ...RANGE});
  assert.equal(d.speed, 1.06); assert.equal(d.refit?.用了, '原来那条（重配后离范围更远）');
});
