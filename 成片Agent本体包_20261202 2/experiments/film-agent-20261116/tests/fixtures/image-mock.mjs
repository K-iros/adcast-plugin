// 假的生图和读字（单测用，不调 Codex）：生图出一张纯色 png；读字按 AGENT_IMAGE_MOCK_TEXT 返回——right 照抄、wrong 抄错、wrong-once 第一次错第二次对。
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
let reads = 0;
export async function generate({prompt, refFile, dir}) {
  fs.mkdirSync(dir, {recursive:true});
  fs.writeFileSync(path.join(dir, 'prompt.txt'), prompt + '\n参考图：' + (refFile || '无'));
  const file = path.join(dir, 'out.png');
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x8899aa:s=1664x936', '-frames:v', '1', file]);
  return {ok:true, file};
}
export async function readText({required}) {
  reads += 1;
  const mode = process.env.AGENT_IMAGE_MOCK_TEXT || 'right', wrong = mode === 'wrong' || (mode === 'wrong-once' && reads === 1);
  return {items:required.map(t => ({required:t, seen:wrong ? t.slice(0, -1) + '8' : t.replace('²', '^2').replace('−', '-')})), others:[]};
}
