// 看这次任务导演和各子 Agent 的工具定义合计多大（和 agy 适配器开工时同一个数法：中文一字一个、其余四字符一个），会不会被压缩、超过安全线时瘦身哪几个。
// 这只是估算；agy 实际看不看得见，用 scripts/agy-tool-check.mjs 真起会话核。
//   node scripts/tool-budget.mjs <任务单.json> [--run-dir <目录>]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {loadEnv, serversFor, toolsForTask, subagentsForTask} from '../runtime/assemble.mjs';
import {toolInventory} from '../brains/antigravity.mjs';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const taskFile = process.argv[2], i = process.argv.indexOf('--run-dir');
const runDir = i > 0 ? path.resolve(process.argv[i + 1]) : fs.mkdtempSync(path.join(os.tmpdir(), 'tool-budget-'));
const envFile = path.join(ROOT, 'environment.json'), env = loadEnv(envFile), raw = JSON.parse(fs.readFileSync(taskFile, 'utf8')), task = raw.task || raw;
fs.mkdirSync(path.join(runDir, 'state'), {recursive:true});
const show = (who, servers) => { const inv = toolInventory(servers, {preferFull:true}); console.log(`${who}：完整定义合计 ${inv.fullTotal}，实际给 ${inv.total}，${inv.compact ? '会压缩' : inv.compactOnly ? `超过安全线，只瘦身最大的 ${Object.values(inv.compactOnly).flat().length} 个（${Object.entries(inv.compactOnly).map(([k, v]) => v.map(n => `${k}.${n}`).join('、')).join('、')}），其余完整给` : '不压缩、整套完整给'}；${inv.names.length} 个工具${inv.problems.length ? `；问题：${inv.problems.join('；')}` : ''}\n  ${inv.names.join(' ')}`); return inv; };
const {names, expose} = toolsForTask(env, task);
show('导演', serversFor(env, ROOT, names, {envFile, runDir, filmDir:runDir, expose, agentName:'导演'}));
for (const a of subagentsForTask(env, task)) { const ag = env.subagents[a]; show(a, serversFor(env, ROOT, ag.tools, {envFile, runDir, filmDir:runDir, expose:ag.expose || {}, agentName:a})); }
