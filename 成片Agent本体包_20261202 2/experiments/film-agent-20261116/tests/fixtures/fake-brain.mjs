// 单测用的假大脑：run() 一直等，stopAll() 被调时以“被停止”结束；不调 Codex、不花钱。
import fs from 'node:fs';
import path from 'node:path';
const pending = new Set();
export function stopAll() { for (const done of pending) done({failed:'被停止', seconds:1, text:''}); pending.clear(); }
export function run({runDir}) {
  fs.mkdirSync(runDir, {recursive:true});
  fs.writeFileSync(path.join(runDir, 'events.jsonl'), '');
  return new Promise(resolve => { pending.add(resolve); setTimeout(() => { pending.delete(resolve); resolve({failed:null, seconds:60, text:'{}', result:{}}); }, 60_000); });
}
