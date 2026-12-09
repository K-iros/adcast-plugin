// 测试一计时（和旧 workflow、v1 对比用，口径同 v1）：总墙钟、各节点时间、导演和每个子 Agent 的 Codex 调用次数和 token、工具调用次数、回原片次数、出错；
// v2 起另记：读了哪些 skill（哪份、第几步、谁、什么时候）、开工时说明有多少字、每步自评几轮、总纲改了几版。
//   node scripts/timing.mjs <运行目录名> [口径说明]   → <运行目录>/timing.json
import fs from 'node:fs';
import path from 'node:path';
import {storyboardProblems} from '../tools/lib/storyboard.mjs';
const note = process.argv[3] || '';
const root = path.resolve('.'), runDir = path.join(root, 'runs', process.argv[2]);
const lines = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []);
const readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const st = n => path.join(runDir, 'state', n);
const orch = fs.readFileSync(path.join(runDir, 'orchestrator.log'), 'utf8').trim().split('\n').map(l => ({at:l.slice(0, 24), text:l.slice(25)}));
const start = orch[0].at, end = orch.find(l => /交付/u.test(l.text))?.at || orch.at(-1).at;
const docs = lines(st('docs.jsonl')), shotsLog = lines(st('shots.jsonl')), subCalls = lines(st('subagent-calls.jsonl'));
const first = name => docs.find(d => d.name === name)?.at || null, last = name => docs.filter(d => d.name === name).at(-1)?.at || null;
// 分镜关口第一次通过：按每一版分镜（versions/ 里的旧版 + 当前版）和最终切镜重算
const env = readJson(path.join(root, 'environment.json')), task = readJson(path.join(runDir, 'task.json')).task;
const caseShots = new Set(readJson(path.resolve(root, env.cases[task.caseId].dir, 'case.json')).shots.map(s => s.id));
const shots = readJson(st('shots.json')).shots, vdir = st('docs/versions');
const boards = [...(fs.existsSync(vdir) ? fs.readdirSync(vdir).filter(f => /^storyboard\.v\d+\.json$/u.test(f)).map(f => readJson(path.join(vdir, f))) : []), readJson(st('docs/storyboard.json'))].sort((a, b) => a.version - b.version);
const passed = boards.find(b => !storyboardProblems({storyboard:b, shots, caseShots}).length);
const usageOf = dir => lines(path.join(dir, 'events.jsonl')).filter(e => e.type === 'turn.completed').map(e => e.usage);
const sum = list => list.reduce((a, u) => ({input:a.input + (u?.input_tokens || 0), cached:a.cached + (u?.cached_input_tokens || 0), output:a.output + (u?.output_tokens || 0), reasoning:a.reasoning + (u?.reasoning_output_tokens || 0)}), {input:0, cached:0, output:0, reasoning:0});
const sessions = [runDir, ...fs.readdirSync(runDir).filter(f => f.startsWith('session-')).map(f => path.join(runDir, f))];
const director = {codexSessions:sessions.length, codexTurns:sessions.flatMap(usageOf).length, tokens:sum(sessions.flatMap(usageOf))};
const subDirs = fs.existsSync(path.join(runDir, 'subagents')) ? fs.readdirSync(path.join(runDir, 'subagents')).map(f => path.join(runDir, 'subagents', f)) : [];
const subagents = subDirs.map(d => ({dir:path.basename(d), name:path.basename(d).replace(/^\d+-\d+-/u, ''), reason:fs.existsSync(path.join(d, 'reason.txt')) ? fs.readFileSync(path.join(d, 'reason.txt'), 'utf8') : '', codexTurns:usageOf(d).length, tokens:sum(usageOf(d))}));
const calls = lines(path.join(runDir, 'calls.jsonl')), RAW = new Set(['case_frames', 'case_clip', 'case_transcript', 'case_raw_shots']);
const minutes = (a, b) => a && b ? +((Date.parse(b) - Date.parse(a)) / 60000).toFixed(1) : null;
const node = at => ({at, 距开跑分钟:minutes(start, at)});
const outlines = lines(st('outline.jsonl')), reviews = lines(st('self-reviews.jsonl')), skillReads = lines(st('skill-reads.jsonl'));
const taskJson = readJson(path.join(runDir, 'task.json'));
// 用的哪个模型：取这条运行编排日志里“导演开工（…）：<模型>”记下的（换过模型后，旧运行照样写当时的模型）；思考档位取装配表
const models = [...new Set(orch.map(l => /^导演开工[^：]*：([^，]+)，/u.exec(l.text)?.[1]).filter(Boolean))];
// 哪个大脑：任务单写了就用它；没写按编排日志记的模型认（gemini 开头是 Antigravity，其余是本机 Codex），旧运行照样写当时的
const brainName = task.brain || (models[0] ? (/^(gemini|claude)/u.test(models[0]) ? 'antigravity' : 'codex') : env.defaultBrain || 'codex'), brainCfg = brainName !== 'codex' ? env.brains?.[brainName] || {} : env.brain;
const brainNote = brainName !== 'codex' ? `${brainName}（${models.join('、') || brainCfg.model}）` : `本机 Codex（${models.join('、') || env.brain.model}，${env.brain.effort}）`;
const out = {run:path.basename(runDir), 口径:note || `从导演开跑到最终交付；全程只调${brainNote}`, 模型:models.length ? models : [brainCfg.model],
  开跑:start, 交付:end, 总墙钟分钟:minutes(start, end),
  节点:{...(outlines.length ? {总纲第一次存好:node(outlines[0].at), 总纲最后一版:{...node(outlines.at(-1).at), 版本:outlines.at(-1).version}} : {蓝图第一次存好:node(first('blueprint'))}), 脚本第一次存好:node(first('script')), 切镜完成:node(shotsLog[0]?.at), 分镜第一版存好:node(docs.find(d => d.name === 'storyboard' && d.version === 1)?.at),
    分镜关口第一次通过:passed ? {...node(passed.at), 版本:passed.version} : null, 审片:subCalls.filter(c => c.event === 'end').map(c => ({...node(c.at), 子Agent:c.dir, 分钟:c.minutes})), 最终分镜:{...node(last('storyboard')), 版本:boards.at(-1).version}, 最终交付:node(end)},
  codex:{导演:director, 子Agent:subagents, 合计token:sum([...sessions.flatMap(usageOf), ...subDirs.flatMap(usageOf)])},
  生图:(() => { const im = lines(st('images.jsonl')), ok = im.filter(x => x.ok), secs = im.reduce((a, x) => a + (x.seconds || 0), 0); return {成功张数:ok.length, 失败:im.length - ok.length, 生成次数:im.reduce((a, x) => a + (x.attempts || 0), 0), 总用时秒:Math.round(secs), 平均每张秒:ok.length ? Math.round(secs / im.length) : 0, 说明:'本机 Codex 生图，花 Codex 额度，不另算钱'}; })(),
  工具调用:{总次数:calls.length, 导演:calls.filter(c => c.agent === '导演').length, 子Agent:calls.filter(c => c.agent !== '导演').length, 回原片:calls.filter(c => c.server === 'case' && RAW.has(c.tool)).length, 读拆解:calls.filter(c => c.server === 'case' && !RAW.has(c.tool)).length},
  出错:calls.filter(c => c.error).map(c => ({at:c.at, agent:c.agent, tool:`${c.server}.${c.tool}`, error:String(c.error).slice(0, 200)})),
  失败重试或卡住:orch.filter(l => /没跑完|失败|超时/u.test(l.text)).map(l => l.text),
  开工时说明字数:taskJson.instructionSizes || null,
  读了哪些skill:skillReads.map(r => ({skill:r.name, 第几步:r.step, 谁:r.agent, 怎么读:r.how, 距开跑分钟:minutes(start, r.at)})),
  自评:Object.entries(reviews.reduce((m, r) => ((m[r.step] ||= []).push({轮:r.round, 差距:r.gaps.length, 改了:(r.changed || []).length}), m), {})).map(([step, list]) => ({步:Number(step), 轮:list}))};
fs.writeFileSync(path.join(runDir, 'timing.json'), JSON.stringify(out, null, 1));
console.log(JSON.stringify({总墙钟分钟:out.总墙钟分钟, 读skill:out.读了哪些skill.map(r => `${r.skill}@${r.第几步}(${r.谁})`), 自评:out.自评, 节点:Object.fromEntries(Object.entries(out.节点).map(([k, v]) => [k, Array.isArray(v) ? v.map(x => x.距开跑分钟) : v?.距开跑分钟])), 导演token:director.tokens, 子Agent:subagents.map(s => [s.name, s.codexTurns, s.tokens.input]), 工具调用:out.工具调用, 出错:out.出错.length}, null, 1));
