// 单测（v2.9.28）：渲染提前——画面和包装都齐了才请求后台先渲；同一时间只渲一份（锁）；后台在渲时再请求只记一笔。不真的渲染（假的先渲命令）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-prerender-')), st = path.join(dir, 'state');
fs.mkdirSync(path.join(st, 'visuals'), {recursive:true}); fs.mkdirSync(path.join(st, 'packaging'), {recursive:true});
const mark = path.join(dir, 'started.txt'), fake = path.join(dir, 'fake.mjs');
fs.writeFileSync(fake, `import fs from 'node:fs'; fs.appendFileSync(${JSON.stringify(mark)}, process.env.AGENT_NAME + '\\n');`);
process.env.AGENT_RUN_DIR = dir; process.env.AGENT_FILM_DIR = dir; process.env.AGENT_PRERENDER_CMD = fake;
const write = (f, v) => fs.writeFileSync(path.join(st, f), JSON.stringify(v));
fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', steps:[0, 5]}}));
write('shots.json', {shots:[{id:'shot_001'}, {id:'shot_002'}]});
const P = await import('../tools/lib/prerender.mjs');
const waitMark = () => { for (let i = 0; i < 50 && !fs.existsSync(mark); i += 1) spawnSync('sleep', ['0.1']); return fs.existsSync(mark) ? fs.readFileSync(mark, 'utf8') : ''; };

test('画面和包装没齐不先渲；齐了就在后台起（假的先渲命令记一笔）', () => {
  write('visuals/shot_001.json', {}); write('visuals/shot_002.json', {}); write('packaging/shot_001.json', {});
  assert.equal(P.prerenderReady(), false); assert.equal(P.requestPrerender(), null);
  write('packaging/shot_002.json', {});
  assert.equal(P.prerenderReady(), true);
  assert.equal(P.requestPrerender(), 'started');
  assert.match(waitMark(), /^预渲染$/mu);
});

test('同一时间只渲一份：有人占着锁（进程活着）就只记请求；锁的主人没了不算占着', () => {
  fs.writeFileSync(path.join(st, 'render.lock.json'), JSON.stringify({pid:process.pid, kind:'build_film'}));
  assert.ok(P.renderHolder()); assert.equal(P.takeLock('prerender'), false);
  assert.equal(P.requestPrerender(), 'queued');
  assert.ok(P.requestedSince(Date.now() - 60_000));
  fs.writeFileSync(path.join(st, 'render.lock.json'), JSON.stringify({pid:999999, kind:'prerender'}));
  assert.equal(P.renderHolder(), null); assert.equal(P.takeLock('build_film'), true);
  P.releaseLock(); assert.ok(!fs.existsSync(path.join(st, 'render.lock.json')));
});

test('几个进程同时占锁，只有一个占上（v2.9.30 原子占锁）', async () => {
  fs.rmSync(path.join(st, 'render.lock.json'), {force:true});
  // 机器忙时进程起得慢：起跑点留 2.5 秒、占上的占 4 秒，保证 6 个都在锁放掉之前抢过（v2.9.52 测试本身计时放宽，满载跑全量时偶发两个“占上”）
  const racer = path.join(dir, 'racer.mjs'), go = Date.now() + 2500;
  fs.writeFileSync(racer, `const P = await import(${JSON.stringify(new URL('../tools/lib/prerender.mjs', import.meta.url).href)});
while (Date.now() < ${go}) {}
const won = P.takeLock('prerender'), from = Date.now(); let until = from;
if (won) { await new Promise(r => setTimeout(r, 4000)); until = Date.now(); P.releaseLock(); }
console.log(won ? \`won \${from} \${until}\` : 'lost');`);
  const run = () => new Promise(resolve => {
    let out = ''; const child = spawn(process.execPath, [racer], {env:process.env, stdio:['ignore', 'pipe', 'inherit']});
    child.stdout.on('data', d => { out += d; }); child.on('close', () => resolve(out.trim()));
  });
  const results = await Promise.all(Array.from({length:6}, run));
  // v3.1：要的是“同一时刻只有一个占着”。机器很忙时有的进程起得太晚，前一个已经放了锁它才去占，占上是对的，不算两个同时占上
  const held = results.filter(r => r.startsWith('won')).map(r => r.split(' ').slice(1).map(Number)).sort((a, b) => a[0] - b[0]);
  assert.ok(held.length >= 1, results.join(','));
  for (let i = 1; i < held.length; i += 1) assert.ok(held[i][0] >= held[i - 1][1], `两个进程同时占着锁：${results.join(',')}`);
});

test('任务不跑第 5 步不先渲', () => {
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', steps:[4, 4]}}));
  assert.equal(P.prerenderReady(), false);
  fs.rmSync(dir, {recursive:true, force:true});
});
