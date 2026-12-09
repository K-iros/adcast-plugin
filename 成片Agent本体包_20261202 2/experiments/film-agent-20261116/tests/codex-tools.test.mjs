// 单测（v2.9）：默认大脑换成 Antigravity 以后，工具内部的生图、读字核对、大字判断、版权补救改写仍走本机 Codex（tools/lib/env.mjs 的 codexBrain）。
// 生图那条用中性假案例（tests/fixtures/neutral-case.mjs），不读登记的真实案例。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {neutralCase} from './fixtures/neutral-case.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const realEnv = JSON.parse(fs.readFileSync(path.join(ROOT, 'environment.json'), 'utf8'));
const tmp = tag => fs.mkdtempSync(path.join(os.tmpdir(), `film-agent-codex-${tag}-`));
const withEnv = async (e, fn) => { const f = path.join(tmp('env'), 'environment.json'); fs.writeFileSync(f, JSON.stringify(e)); process.env.AGENT_ENV_FILE = f; try { const {codexBrain} = await import(`../tools/lib/env.mjs?${Math.random()}`); return fn(codexBrain); } finally { delete process.env.AGENT_ENV_FILE; fs.rmSync(path.dirname(f), {recursive:true, force:true}); } };

test('codexBrain：默认大脑是 antigravity 时仍取本机 Codex；brain 被改成别的、brains.codex 写全了就用它；都不是 Codex 就报错', async () => {
  assert.equal(realEnv.defaultBrain, 'antigravity');
  await withEnv(realEnv, codexBrain => { const c = codexBrain(); assert.match(c.binary, /codex/u); assert.equal(c.adapter, 'brains/codex.mjs'); assert.equal(c.model, 'gpt-6.2-sol'); });
  const swapped = {...realEnv, brain:realEnv.brains.antigravity, brains:{...realEnv.brains, codex:{...realEnv.brain}}};
  await withEnv(swapped, codexBrain => assert.equal(codexBrain().adapter, 'brains/codex.mjs'));
  const broken = {...realEnv, brain:realEnv.brains.antigravity, brains:{...realEnv.brains, codex:{use:'brain'}}};
  await withEnv(broken, codexBrain => assert.throws(() => codexBrain(), /找不到本机 Codex/u));
});

test('工具和脚本里不直接读 env().brain：要用 Codex 的都经过 codexBrain', () => {
  const files = [...fs.readdirSync(path.join(ROOT, 'tools')).map(f => `tools/${f}`), ...fs.readdirSync(path.join(ROOT, 'tools/lib')).map(f => `tools/lib/${f}`), ...fs.readdirSync(path.join(ROOT, 'scripts')).map(f => `scripts/${f}`)].filter(f => f.endsWith('.mjs'));
  const hits = files.filter(f => /env\(\)\.brain\b/u.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
  assert.deepEqual(hits, []);
});

test('生图：默认大脑是 antigravity、brain 也被改成 agy 时，起的仍是 codex 命令、模型 gpt-6.2-sol', async () => {
  const c = neutralCase({tag:'codex-img'}), dir = c.dir, fake = path.join(dir, 'fake-codex'), seen = path.join(dir, 'seen.json');
  try {
  fs.writeFileSync(fake, `#!/usr/bin/env node
const fs = require('fs'), path = require('path'); const a = process.argv.slice(2), d = a[a.indexOf('-C') + 1];
fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({bin:process.argv[1], args:a}));
fs.writeFileSync(path.join(d, 'out.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
console.log(JSON.stringify({type:'thread.started', thread_id:'t'})); console.log(JSON.stringify({type:'turn.completed', usage:{}}));`);
  fs.chmodSync(fake, 0o755);
  const e = {...c.envObj, brain:realEnv.brains.antigravity, brains:{...realEnv.brains, codex:{...realEnv.brain, binary:fake}}};
  const envFile = c.writeEnv(e);
  const run = path.join(dir, 'run'); fs.mkdirSync(path.join(run, 'state'), {recursive:true});
  fs.writeFileSync(path.join(run, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', caseId:c.caseId}}));
  fs.writeFileSync(path.join(run, 'state', 'shots.json'), JSON.stringify({fps:30, shots:[{id:'shot_001', paragraph:1, text:'x', startFrame:0, endFrame:60, frames:60, seconds:2}]}));
  const reply = await new Promise(resolve => {
    const p = spawn(process.execPath, [path.join(ROOT, 'tools/images.mjs')], {cwd:ROOT, env:{...process.env, AGENT_ENV_FILE:envFile, AGENT_RUN_DIR:run, AGENT_FILM_DIR:run, AGENT_NAME:'导演', AGENT_CALLS_FILE:'/dev/null', AGENT_IMAGE_MOCK:''}});
    // v2.9.24：生图交了先走，接着用 collect_images 等它画完再看
    let buf = '', asked = false; p.stdout.on('data', d => { buf += d; const ls = buf.split('\n');
      if (!asked && ls.some(x => x.includes('"id":2'))) { asked = true; p.stdin.write(JSON.stringify({jsonrpc:'2.0', id:3, method:'tools/call', params:{name:'collect_images', arguments:{wait_seconds:60}}}) + '\n'); }
      const l = ls.find(x => x.includes('"id":3')); if (l) { p.kill(); resolve(JSON.parse(l)); } });
    p.stdin.write(JSON.stringify({jsonrpc:'2.0', id:1, method:'initialize', params:{}}) + '\n');
    p.stdin.write(JSON.stringify({jsonrpc:'2.0', id:2, method:'tools/call', params:{name:'generate_images', arguments:{items:[{shot_id:'shot_001', prompt:'一张木桌', why:'测试', as_layer:true}]}}}) + '\n');
  });
  assert.ok(fs.existsSync(seen), `没起 codex：${JSON.stringify(reply).slice(0, 400)}`);
  const s = JSON.parse(fs.readFileSync(seen, 'utf8'));
  assert.equal(s.bin, fake); assert.equal(s.args[0], 'exec'); assert.equal(s.args[s.args.indexOf('--model') + 1], 'gpt-6.2-sol');
  } finally { c.cleanup(); }
});
