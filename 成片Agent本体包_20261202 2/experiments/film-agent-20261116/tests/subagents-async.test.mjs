// 单测：按段流水线（v2.9.10）——start_subagents 派出去马上返回，wait_subagents 哪件先做完先交回、交回过的不再交。用假大脑，不调模型。中性假案例（tests/fixtures/neutral-case.mjs），不读登记的真实案例。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {neutralCase} from './fixtures/neutral-case.mjs';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('start_subagents 马上返回；wait_subagents 按做完的先后交回，失败的写原因，都交回后说明', async () => {
  // 子 Agent 的角色说明按装配表所在目录找：装配表写进代码根目录（.env-async-test-*.json），用完删
  const c = neutralCase({tag:'async', envInRoot:true, patchEnv:env => { env.brain = {...env.brain, adapter:'tests/fixtures/delay-brain.mjs'}; env.defaultBrain = 'codex';
    env.subagents = JSON.parse(JSON.stringify(env.subagents)); for (const a of Object.values(env.subagents)) if (a && typeof a === 'object') delete a.brain; return env; }});
  const envFile = c.envFile;
  const film = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-async-')); fs.mkdirSync(path.join(film, 'state'), {recursive:true});
  fs.writeFileSync(path.join(film, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', caseId:c.caseId, steps:[2, 3], review:false, paid:false}}));
  const child = spawn(process.execPath, [path.join(ROOT, 'tools/subagents.mjs')], {cwd:ROOT, stdio:['pipe', 'pipe', 'inherit'],
    env:{...process.env, AGENT_ENV_FILE:envFile, AGENT_RUN_DIR:film, AGENT_FILM_DIR:film, AGENT_TASK_TYPE:'case-0to1', AGENT_NAME:'导演', AGENT_CALLS_FILE:'/dev/null'}});
  const waiters = new Map(); let buf = '', id = 0;
  child.stdout.on('data', d => { buf += d; const lines = buf.split('\n'); buf = lines.pop(); for (const l of lines) { try { const m = JSON.parse(l); waiters.get(m.id)?.(m); } catch {} } });
  const call = (name, args) => new Promise(resolve => { const i = ++id; waiters.set(i, m => resolve(JSON.parse(m.result.content[0].text))); child.stdin.write(JSON.stringify({jsonrpc:'2.0', id:i, method:'tools/call', params:{name, arguments:args}}) + '\n'); });
  try {
    const job = (paragraph, extra) => ({name:'storyboard-artist', reason:'按段并行', task:`第 ${paragraph} 段 ${extra}`, paragraph});
    const t0 = Date.now();
    const started = await call('start_subagents', {jobs:[job(1, 'DELAY=200'), job(2, 'DELAY=1500'), job(3, 'DELAY=700 FAIL')]});
    assert.ok(Date.now() - t0 < 1000, '派出去马上返回');
    assert.deepEqual(started.已派出.map(x => x.段), [1, 2, 3]);
    const w1 = await call('wait_subagents', {timeout_sec:10});
    assert.deepEqual(w1.做完了.map(x => x.段), [1], '第 1 段先做完先交回'); assert.equal(w1.还在跑.length, 2); assert.match(w1.做完了[0].结果, /做完了/u);
    const w2 = await call('wait_subagents', {timeout_sec:10});
    assert.deepEqual(w2.做完了.map(x => x.段), [3]); assert.match(w2.做完了[0].失败, /假失败/u, '失败的也交回，写原因');
    const w3 = await call('wait_subagents', {timeout_sec:10});
    assert.deepEqual(w3.做完了.map(x => x.段), [2]); assert.equal(w3.都交回了, true);
    const w4 = await call('wait_subagents', {});
    assert.match(w4.说明, /没有还没交回的任务/u);
  } finally { child.kill(); c.cleanup(); fs.rmSync(film, {recursive:true, force:true}); }
});
