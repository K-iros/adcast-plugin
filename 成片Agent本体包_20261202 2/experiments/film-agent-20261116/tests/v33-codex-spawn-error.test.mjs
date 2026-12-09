// 单测（11/30 单独实测发现）：Codex 可执行文件不存在时，大脑适配器把这次调用当失败交回，不让整个工具进程崩；只交回一次，超时计时器清掉。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {run} from '../brains/codex.mjs';

const timers = () => process.getActiveResourcesInfo().filter(x => x === 'Timeout').length;
const call = (binary, dir) => run({brain:{binary, model:'x'}, effort:'low', instructions:'说明', prompt:'问题', servers:[], schema:{type:'object'}, runDir:dir, timeoutMs:60_000, finishOnTurn:true});

test('Codex 可执行文件不存在：交回失败、进程不退出、只交回一次、超时计时器清掉', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-missing-')), before = timers();
  const r = await call('/nonexistent/codex-missing/codex', dir);
  assert.match(r.failed, /Codex 起不来/u); assert.equal(r.result, null);
  await new Promise(res => setTimeout(res, 300)); // 等可能迟到的 close
  assert.equal(timers(), before, '超时计时器清掉了');
  assert.equal(fs.readFileSync(path.join(dir, 'timeline.jsonl'), 'utf8').split('run.finished').length - 1, 1, '只交回一次');
  fs.rmSync(dir, {recursive:true, force:true});
});

test('能起来但马上非 0 退出：照原来的路交回“退出码”失败', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-false-'));
  const r = await call('/usr/bin/false', dir);
  assert.match(r.failed, /退出码 1/u);
  fs.rmSync(dir, {recursive:true, force:true});
});
