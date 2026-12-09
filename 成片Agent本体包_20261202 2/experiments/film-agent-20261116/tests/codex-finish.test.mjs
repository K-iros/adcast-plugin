// 单测：Codex 适配器 finishOnTurn（v2.9.5）——一问一答的小调用拿到结果就收工，不等进程自己退；不开时照旧等进程退出。用假的 codex，不调模型。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {run} from '../brains/codex.mjs';

// 假 codex：读完提示就交一轮结果，然后再拖 8 秒才退出（和真的 Codex 一轮结束后拖着不退一样）
function fakeCodex(dir) {
  const file = path.join(dir, 'fake-codex.mjs');
  fs.writeFileSync(file, `#!/usr/bin/env node
process.stdin.resume(); process.stdin.on('end', () => {
  const out = m => process.stdout.write(JSON.stringify(m) + '\\n');
  out({type:'thread.started', thread_id:'t1'}); out({type:'turn.started'});
  out({type:'item.completed', item:{type:'agent_message', text:JSON.stringify({ok:true})}});
  out({type:'turn.completed', usage:{input_tokens:1, output_tokens:1}});
  setTimeout(() => process.exit(0), 8000);
});`);
  fs.chmodSync(file, 0o755);
  return file;
}

test('finishOnTurn：拿到这一轮结果马上收工，不算失败；不开时要等进程退出', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-codex-finish-')), binary = fakeCodex(dir);
  const args = {brain:{binary, model:'m', effort:'low'}, instructions:'x', prompt:'y', servers:[], schema:{type:'object'}, timeoutMs:30_000};
  let t0 = Date.now();
  const fast = await run({...args, runDir:path.join(dir, 'a'), finishOnTurn:true});
  const fastMs = Date.now() - t0;
  assert.equal(fast.failed, null); assert.deepEqual(fast.result, {ok:true});
  assert.ok(fastMs < 6000, `收工要快，不等那 8 秒（用了 ${fastMs} 毫秒）`);
  t0 = Date.now();
  const slow = await run({...args, runDir:path.join(dir, 'b')});
  assert.equal(slow.failed, null); assert.ok(Date.now() - t0 >= 7500, '不开时照旧等进程退出');
  fs.rmSync(dir, {recursive:true, force:true});
});
