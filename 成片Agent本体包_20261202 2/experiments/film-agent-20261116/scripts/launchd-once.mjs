// launchd 的 submit 任务退出后会被自动重启。测试只能跑一次：第一次留标记文件再跑，跑完（或被重启后看到标记）就把自己的标签收掉，不会重跑、不会重复花钱。
// 用 node 写而不是 bash：在 launchd 下，bash 和 python 直接读桌面上的文件会被系统隐私保护拒绝（Operation not permitted），
// node 可以，而且由 node 拉起的子进程（编排器、Codex、python、ffmpeg）也能读。
// 用法：node scripts/launchd-once.mjs <launchd 标签> <标记文件> <工作目录> <命令> [参数...]
import fs from 'node:fs';
import {spawn, spawnSync} from 'node:child_process';

const [label, mark, dir, cmd, ...args] = process.argv.slice(2);
const now = () => new Date().toLocaleString('zh-CN', {hour12:false});
const remove = () => spawnSync('launchctl', ['remove', label]);
if (!label || !mark || !dir || !cmd) { console.log('用法：node scripts/launchd-once.mjs <标签> <标记文件> <工作目录> <命令> [参数...]'); process.exit(0); }
if (fs.existsSync(mark)) { console.log(`${now()} 已经跑过一次（${mark}），不再重跑，收掉标签 ${label}`); remove(); process.exit(0); }
fs.writeFileSync(mark, `${now()}\n`);
console.log(`${now()} 开始：${[cmd, ...args].join(' ')}`);
const child = spawn(cmd, args, {cwd:dir, stdio:'inherit'});
child.on('exit', (code, signal) => { console.log(`${now()} 结束，退出码 ${code}${signal ? `，信号 ${signal}` : ''}；收掉标签 ${label}`); remove(); process.exit(0); });
child.on('error', error => { console.log(`${now()} 起不来：${error.message}；收掉标签 ${label}`); remove(); process.exit(0); });
