// 一批任务一起跑（比如测试二的四条片子重做包装）：每个任务一个子目录，最多同时 N 个。
//   node runtime/batch.mjs <批次名> <并行数> tasks/a.json tasks/b.json ...
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const [name, parallel, ...tasks] = process.argv.slice(2);
const stamp = new Date(Date.now() + 8 * 3600_000).toISOString().replace(/[-:]/gu, '').replace('T', '-').slice(0, 13);
const batchDir = path.join(root, 'runs', `${stamp}-${name}`);
fs.mkdirSync(batchDir, {recursive:true});
console.log(`批次目录 ${batchDir}`);
let next = 0;
const runOne = file => new Promise(resolve => {
  const key = path.basename(file, '.json'), dir = path.join(batchDir, key), out = fs.createWriteStream(path.join(batchDir, `${key}.log`));
  console.log(`开始 ${key}`);
  const child = spawn(process.execPath, [path.join(root, 'runtime/run.mjs'), path.resolve(file), '--run-dir', dir], {cwd:root, stdio:['ignore', 'pipe', 'pipe']});
  child.stdout.pipe(out); child.stderr.pipe(out);
  child.on('close', code => { console.log(`结束 ${key}（退出码 ${code}）`); resolve(code); });
});
await Promise.all(Array.from({length:Math.min(Number(parallel) || 2, tasks.length)}, async () => { while (next < tasks.length) await runOne(tasks[next++]); }));
console.log('全部结束');
