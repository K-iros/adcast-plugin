// 单测（v2.9.26，v2.9.29 撤掉语速先算好）：脚本一交就开配。用中性的假数据，不调真的配音。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-voicecache-'));
fs.mkdirSync(path.join(dir, 'state'), {recursive:true});
process.env.AGENT_RUN_DIR = dir; process.env.AGENT_FILM_DIR = dir;
const {voiceKey, awaitPrepared, markRunning, markDone, cacheDir} = await import('../tools/lib/voice-cache.mjs');

test('后台配好的：配好了直接拿；正在配就等；后台那个没了就返回空（照常自己配）；稿子一变键就变', async () => {
  const k1 = voiceKey({asrText:'第一版稿子', voice:'v'}), k2 = voiceKey({asrText:'第二版稿子', voice:'v'});
  assert.notEqual(k1, k2);
  assert.equal(await awaitPrepared(k1, {waitMs:200, everyMs:50}), null, '没有后台配音');
  markRunning(k1);
  setTimeout(() => markDone(k1, {record:{file:'a.wav'}, response:{总时长秒:100}, seconds:9}), 150);
  const got = await awaitPrepared(k1, {waitMs:3000, everyMs:50});
  assert.equal(got.response.总时长秒, 100); assert.ok(!fs.existsSync(path.join(cacheDir(k1), 'running.json')));
  fs.mkdirSync(cacheDir(k2), {recursive:true}); fs.writeFileSync(path.join(cacheDir(k2), 'running.json'), JSON.stringify({pid:999999}));
  assert.equal(await awaitPrepared(k2, {waitMs:500, everyMs:50}), null, '后台进程没了不干等');
});

test('脚本写手存稿：这次要配音就在后台开配（假的配音命令记一笔）；自测、导演以外的不起；任务没定音色不起', () => {
  const run = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-prep-')), st = path.join(run, 'state'), mark = path.join(run, 'prepare-started.json');
  fs.mkdirSync(st, {recursive:true}); fs.mkdirSync(path.join(run, 'sub'), {recursive:true});
  const fake = path.join(run, 'fake-prepare.mjs');
  fs.writeFileSync(fake, `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(mark)}, JSON.stringify({prepare:process.env.FILM_VOICE_PREPARE, film:process.env.AGENT_FILM_DIR, name:process.env.AGENT_NAME, expose:process.env.AGENT_EXPOSE ?? null}));`);
  const call = (task, who) => { fs.writeFileSync(path.join(run, 'task.json'), JSON.stringify({task}));
    const input = [{jsonrpc:'2.0', id:1, method:'initialize', params:{}}, {jsonrpc:'2.0', id:2, method:'tools/call', params:{name:'set_script', arguments:{paragraphs:['第一段正文', '第二段正文'], facts:[[], []]}}}].map(m => JSON.stringify(m)).join('\n') + '\n';
    const r = spawnSync(process.execPath, [path.join(ROOT, 'tools/shots.mjs')], {cwd:ROOT, input, encoding:'utf8', timeout:20_000, env:{...process.env, AGENT_RUN_DIR:path.join(run, 'sub'), AGENT_FILM_DIR:run, AGENT_NAME:who, AGENT_VOICE_PREPARE_CMD:fake, AGENT_EXPOSE:'set_script'}});
    return (r.stdout || '').split('\n').find(l => l.includes('"id":2')) || ''; };
  const VOICE = {playbook:'case-0to1', steps:[0, 2], voice:{provider:'cosyvoice', voice:'v'}};
  const out = call(VOICE, 'script-writer#01');
  assert.match(out, /已经在后台按这版稿子开配/u, out);
  for (let i = 0; i < 50 && !fs.existsSync(mark); i += 1) spawnSync('sleep', ['0.1']);
  const m = JSON.parse(fs.readFileSync(mark, 'utf8'));
  assert.equal(m.prepare, '1'); assert.equal(m.film, run); assert.equal(m.name, '配音预备');
  assert.equal(m.expose, null, '后台配音不继承存稿那个工具服务的开放限定（11/23 实跑时因为它配音工具一个都没开放）');
  fs.rmSync(mark);
  assert.doesNotMatch(call(VOICE, 'selftest'), /后台/u, '自测不起');
  assert.doesNotMatch(call({...VOICE, voice:null}, 'script-writer#01'), /后台/u, '任务没定音色不起');
  fs.rmSync(run, {recursive:true, force:true});
});
