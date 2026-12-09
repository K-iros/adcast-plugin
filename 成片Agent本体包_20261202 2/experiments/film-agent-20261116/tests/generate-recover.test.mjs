// 单测：续跑时把中断前已经交给 Seedance、还没结果的镜头接着按任务号查回来（不重交、记账按已生成），collect_videos 能收到。用假 Seedance，不连网络。中性假案例（tests/fixtures/neutral-case.mjs），不读登记的真实案例。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {neutralCase} from './fixtures/neutral-case.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const write = (file, value) => { fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };

function run(jobs) {
  const c = neutralCase({tag:'recover'}), dir = c.dir, st = path.join(dir, 'state');
  const video = path.join(dir, 'clip.mp4');
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=320x180:d=1', '-r', '30', video]);
  write(path.join(dir, 'task.json'), {task:{playbook:'case-0to1', caseId:c.caseId, paid:true}});
  write(path.join(st, 'shots.json'), {fps:30, shots:[{id:'shot_001', paragraph:1, text:'测试', startFrame:0, endFrame:60, seconds:2}]});
  write(path.join(st, 'generation-jobs.json'), Object.fromEntries(jobs.map(([id, status]) => [id, {status, isRedo:false, submittedAt:Date.now(), finishedAt:null, collected:false, error:null}])));
  write(path.join(st, 'ledger.json'), {entries:[{id:'sd-1', shotId:'shot_001', seconds:4, estimateYuan:3.4, status:'reserved', at:new Date().toISOString()}]});
  write(path.join(st, 'generations.jsonl'), JSON.stringify({shotId:'shot_001', prompt:'测试画面', duration:4, why:'测试', ledgerId:'sd-1', remoteTaskId:'cgt-test-1', status:'submitted'}) + '\n');
  const r = spawnSync(process.execPath, ['scripts/mcp-call.mjs', 'tools/generate.mjs', 'collect_videos', '{"wait_seconds":60}'], {cwd:ROOT, encoding:'utf8', timeout:120_000,
    env:{...c.env(dir), AGENT_SEEDANCE_MOCK:path.join(ROOT, 'tests/fixtures/seedance-mock.mjs'), AGENT_SEEDANCE_MOCK_VIDEO:video}});
  const out = r.stdout.slice(0, r.stdout.lastIndexOf('}') + 1);
  return {c, dir, st, r, got:JSON.parse(out.slice(out.indexOf('{')))};
}

test('中断时在途的生成：续跑后按任务号查回来、记账、交给 collect_videos，不重交', () => {
  const {c, st, r, got} = run([['shot_001', 'running']]);
  const one = got.这次出来的.find(x => x.shot === 'shot_001');
  assert.equal(one?.结果, '成功', r.stdout + r.stderr);
  assert.match(JSON.stringify(one.自动补救), /续跑/u);
  const ledger = JSON.parse(fs.readFileSync(path.join(st, 'ledger.json'), 'utf8')).entries;
  assert.equal(ledger.length, 1, '没有重交（账本没多出新的一笔）');
  assert.equal(ledger[0].status, 'done');
  assert.equal(ledger[0].remoteTaskId, 'cgt-test-1');
  const visual = JSON.parse(fs.readFileSync(path.join(st, 'visuals', 'shot_001.json'), 'utf8'));
  assert.equal(visual.remoteTaskId, 'cgt-test-1');
  assert.ok(fs.existsSync(visual.file));
  c.cleanup();
});

test('中断时还在排队、没交出去的：标失败，写明没花钱', () => {
  const {c, got} = run([['shot_002', 'queued']]);
  const two = got.这次出来的.find(x => x.shot === 'shot_002');
  assert.equal(two?.结果, '失败');
  assert.match(two.原因, /没交给 Seedance、没花钱/u);
  c.cleanup();
});
