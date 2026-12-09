// 单测：编排器被停止（SIGTERM）后，主流程停在原地：记 stopped，不进交付关口、不开新会话。用假大脑，不调 Codex。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
test('SIGTERM 之后不再往下走', async () => {
  const env = JSON.parse(fs.readFileSync(path.join(ROOT, 'environment.json'), 'utf8'));
  env.brain = {...env.brain, adapter:'tests/fixtures/fake-brain.mjs'}; env.defaultBrain = 'codex'; // 假大脑挂在 brain 上，默认大脑指回它
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-stop-')), envFile = path.join(tmp, 'environment.json');
  fs.writeFileSync(envFile, JSON.stringify(env));
  const runName = `_stop-test-${process.pid}`, runDir = path.join(ROOT, 'runs', runName);
  const child = spawn(process.execPath, ['runtime/run.mjs', 'tasks/xes-0to1-v2.json', '--run-dir', runDir], {cwd:ROOT, env:{...process.env, AGENT_ENV_FILE:envFile}, stdio:'ignore'});
  try {
    for (let i = 0; i < 100 && !fs.existsSync(path.join(runDir, 'run-status.json')); i += 1) await new Promise(r => setTimeout(r, 100));
    await new Promise(r => setTimeout(r, 1500));
    child.kill('SIGTERM');
    const code = await new Promise(r => child.on('exit', r));
    const status = JSON.parse(fs.readFileSync(path.join(runDir, 'run-status.json'), 'utf8'));
    const log = fs.readFileSync(path.join(runDir, 'orchestrator.log'), 'utf8');
    assert.equal(status.state, 'stopped');
    assert.equal(code, 143);
    assert.match(log, /收到 SIGTERM/u);
    const after = log.slice(log.indexOf('收到 SIGTERM'));
    assert.doesNotMatch(after, /交付关口|导演开工|编排器调审片|结束。报告/u, after);
  } finally { child.kill('SIGKILL'); fs.rmSync(runDir, {recursive:true, force:true}); fs.rmSync(tmp, {recursive:true, force:true}); }
});
