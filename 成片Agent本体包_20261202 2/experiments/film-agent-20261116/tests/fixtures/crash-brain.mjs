// 单测用的假大脑：模拟 agy 进程被网络带崩。第一次（CRASH_BRAIN_ALWAYS=1 时每次）回“agy 提前退出”，之后照常交付；
// 每次收到的提示词记到 CRASH_BRAIN_LOG，单测核对自动续跑的提示。不调 Codex、不花钱。
import fs from 'node:fs';
import path from 'node:path';
let calls = 0;
export function stopAll() {}
export async function run({runDir, prompt}) {
  calls += 1;
  fs.mkdirSync(runDir, {recursive:true});
  fs.writeFileSync(path.join(runDir, 'events.jsonl'), '');
  if (process.env.CRASH_BRAIN_LOG) fs.appendFileSync(process.env.CRASH_BRAIN_LOG, `${JSON.stringify({call:calls, dir:path.basename(runDir), prompt})}\n`);
  if (calls === 1 || process.env.CRASH_BRAIN_ALWAYS === '1') return {failed:'agy 提前退出（退出码 1）', seconds:5, text:'', network:{resumes:2, waitedSeconds:30}};
  return {failed:null, seconds:5, text:'{}', result:{}, network:{resumes:1, waitedSeconds:10}};
}
