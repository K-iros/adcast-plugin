// 单测：本机 Codex 换主模型（11/18 用户定：统一换 gpt-6.2-sol，思考档位不变）。
// 1. 装配表的主模型、思考档位、推理摘要；逐条小判断仍用便宜档（和 3040 一致，不跟着换）；
// 2. 大脑适配器真把装配表的模型和档位传给 codex（用假的 codex 记下命令行，不调模型）；
// 3. 计时脚本按这条运行编排日志里记的模型写口径（换模型以后，旧运行照样写当时的模型）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {run} from '../brains/codex.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const env = JSON.parse(fs.readFileSync(path.join(ROOT, 'environment.json'), 'utf8'));

test('装配表：主模型 gpt-6.2-sol、思考档位 high、推理摘要 detailed；小判断仍用 terra', () => {
  assert.equal(env.brain.model, 'gpt-6.2-sol');
  assert.equal(env.brain.effort, 'high');
  assert.equal(env.brain.reasoningSummary, 'detailed');
  assert.equal(env.limits.judgeModel, 'gpt-6.1-terra');
  assert.equal(env.limits.rewriteModel, 'gpt-6.1-terra');
  for (const [name, agent] of Object.entries(env.subagents || {})) assert.ok(!agent?.model, `子 Agent ${name} 不单独设模型，跟主模型走`);
});

test('大脑适配器把装配表的模型和档位传给 codex', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-brain-')), argvFile = path.join(dir, 'argv.json'), fake = path.join(dir, 'fake-codex.mjs');
  fs.writeFileSync(fake, `#!${process.execPath}
import fs from 'node:fs';
fs.writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)));
process.stdin.resume(); process.stdin.on('end', () => {
  for (const e of [{type:'thread.started', thread_id:'t-1'}, {type:'item.completed', item:{type:'agent_message', text:'{"ok":"可以"}'}}, {type:'turn.completed', usage:{input_tokens:1, output_tokens:1}}]) console.log(JSON.stringify(e));
});
`);
  fs.chmodSync(fake, 0o755);
  const r = await run({brain:{...env.brain, binary:fake}, effort:env.brain.effort, instructions:'只回 JSON', prompt:'回 {"ok":"可以"}', servers:[],
    schema:{type:'object', properties:{ok:{type:'string'}}, required:['ok']}, runDir:path.join(dir, 'run'), timeoutMs:30_000});
  const argv = JSON.parse(fs.readFileSync(argvFile, 'utf8'));
  assert.equal(argv[argv.indexOf('--model') + 1], 'gpt-6.2-sol');
  assert.ok(argv.includes('model_reasoning_effort="high"'));
  assert.ok(argv.includes('model_reasoning_summary="detailed"'));
  assert.equal(r.failed, null);
  assert.equal(r.result.ok, '可以');
  fs.rmSync(dir, {recursive:true, force:true});
});

test('计时脚本：口径里的模型取这条运行编排日志记的', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-timing-')), st = path.join(dir, 'state');
  fs.mkdirSync(path.join(st, 'docs'), {recursive:true});
  const caseId = Object.keys(env.cases)[0];
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({task:{caseId}}));
  fs.writeFileSync(path.join(dir, 'orchestrator.log'), ['2026-11-17T07:31:23.988Z 导演开工（第一个会话）：gpt-6.1-sol，工具 case、workspace', '2026-11-17T08:31:23.988Z 交付'].join('\n') + '\n');
  fs.writeFileSync(path.join(st, 'shots.json'), JSON.stringify({shots:[]}));
  fs.writeFileSync(path.join(st, 'docs', 'storyboard.json'), JSON.stringify({version:1, shots:{}}));
  const r = spawnSync(process.execPath, ['scripts/timing.mjs', path.relative(path.join(ROOT, 'runs'), dir)], {cwd:ROOT, encoding:'utf8'});
  assert.equal(r.status, 0, r.stderr);
  const t = JSON.parse(fs.readFileSync(path.join(dir, 'timing.json'), 'utf8'));
  assert.deepEqual(t.模型, ['gpt-6.1-sol']);
  assert.match(t.口径, /gpt-6\.1-sol，high/u);
  fs.rmSync(dir, {recursive:true, force:true});
});
