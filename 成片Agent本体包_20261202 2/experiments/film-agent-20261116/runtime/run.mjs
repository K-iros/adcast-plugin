// 编排器：读一个任务单 → 按 environment.json 的打法装配（系统说明 + 打法 skill + 资源地图，按步骤范围挂工具）→ 需要的话做固定的准备
// （只跑包装：复制已有项目）→ 交给大脑跑 → 交付前审片关口（任务单 review 打开时）→ 存档。
// 编排器只做固定的事（装配、准备、关口、记录、存档），不替 Agent 决定怎么做。代码固定的关口：
//   花钱前：分镜链完整、至少一层画面、引用的案例镜头这次看过截图（在生成工具里卡，tools/lib/storyboard.mjs）；
//   交付前（review 打开时）：最后一版一定过一次独立审片——Agent 自己没审，编排器就调审片，再把意见交回 Agent 决定改不改。
//   node runtime/run.mjs tasks/<任务>.json [--run-dir runs/<目录>]          新跑
//   node runtime/run.mjs tasks/<任务>.json --resume <运行目录名>             上一次中途停了，在同一个运行目录接着跑
//   node runtime/run.mjs --resume <运行目录名>                              同上，任务单用那个运行目录里存的（Studio 服务重启后续跑用这个）
//   node runtime/run.mjs --resume <运行目录名> --from <第几步>               在同一个运行目录从某一步重跑（之前的产物都有版本，留着）
// 运行状态写在 <运行目录>/run-status.json：state（running / finished / failed / stopped）、pid、每 30 秒的心跳、跑到第几步、每次续跑。
// 收到 SIGTERM / SIGINT 记成 stopped（人停的，不自动续跑），并停掉大脑进程；进程没了而状态还是 running 的，就是该续跑的。
// 大脑进程断了（被网络带崩、连接断了、长时间没动静）：编排器先等网络恢复，再自动开新会话从当前步骤接着，最多 3 次（AGENT_AUTO_RESUMES）；网络续上和自动续跑的次数、等了多久记在 run-status.json 的 network。
// 续跑：从第一个还没做完的步骤接着（做完 = 这一步最后一版之后对照自评过，和交付关口同一个判断），花过的钱、出过的片都在运行目录里，不重来。
//   node runtime/run.mjs tasks/<任务>.json --dry --run-dir <目录>           只装配（写 instructions.md、task.json、快照），不复制项目、不调大脑
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {loadEnv, serversFor, toolsForTask, subagentsForTask, playbookOf, stepRange, brainConfigFor} from './assemble.mjs';
import {parseSkill, skillsFor, pluginSkillsForEnv} from '../tools/lib/skills.mjs';
import {waitForNetwork} from '../brains/net-probe.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const envFile = process.env.AGENT_ENV_FILE ? path.resolve(process.env.AGENT_ENV_FILE) : path.join(root, 'environment.json'); // 单测可换一份装配表（比如假大脑）
const env = loadEnv(envFile);
const arg = name => process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : null;
const resumeName = arg('resume'), dry = process.argv.includes('--dry');
const savedTask = resumeName && !String(process.argv[2] || '').endsWith('.json') ? JSON.parse(fs.readFileSync(path.join(root, 'runs', resumeName, 'task.json'), 'utf8')).task : null;
const taskFile = savedTask ? path.join(root, 'runs', resumeName, 'task.json') : path.resolve(process.argv[2] || '');
if (!savedTask && !fs.existsSync(taskFile)) { console.error('用法：node runtime/run.mjs tasks/<任务>.json [--run-dir 目录] [--resume <运行目录名>]，或 node runtime/run.mjs --resume <运行目录名>'); process.exit(2); }
const task = savedTask || JSON.parse(fs.readFileSync(taskFile, 'utf8'));
const pb = playbookOf(env, task);
const allSteps = stepRange(task), review = task.review !== false, paid = task.paid !== false;
const readJson = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const readLines = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)) : []);
const stampNow = () => new Date(Date.now() + 8 * 3600_000).toISOString().replace(/[-:]/gu, '').replace('T', '-').slice(0, 13);
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16);
const rel = file => path.relative(root, file);

const runDir = resumeName ? path.join(root, 'runs', resumeName) : arg('run-dir') ? path.resolve(arg('run-dir')) : path.join(root, 'runs', `${stampNow()}-${path.basename(taskFile, '.json')}`);
fs.mkdirSync(path.join(runDir, 'state'), {recursive:true});
const log = line => { console.log(line); fs.appendFileSync(path.join(runDir, 'orchestrator.log'), `${new Date().toISOString()} ${line}\n`); };
process.env.AGENT_FILM_DIR = runDir; process.env.AGENT_RUN_DIR = runDir;

// 运行状态（Studio 和续跑靠它）：每 30 秒心跳；正常结束 finished，出错 failed，被停 stopped
const statusFile = path.join(runDir, 'run-status.json');
const status = patch => { const old = readJson(statusFile, {}); fs.writeFileSync(statusFile, JSON.stringify({...old, ...patch, updatedAt:new Date().toISOString()}, null, 1)); };
// 续跑从第一个还没做完的步骤接着：做完 = 这一步最后一版之后对照自评过（交付关口同一个判断），并且按产物看也齐了（v3.0.9：第 2 步每镜有分镜、第 3 步每镜画面落了、没有在途生成）
let steps = allSteps, resumeNote = null;
if (resumeName) {
  const {firstOpenStep, resumeDetail} = await import(pathToFileURL(path.join(root, 'tools/lib/delivery.mjs')).href);
  const from = arg('from') != null ? Number(arg('from')) : null;
  if (from != null && !allSteps.includes(from)) { console.error(`--from ${from} 不在这个任务的步骤里（${allSteps.join('、')}）`); process.exit(2); }
  const first = from ?? firstOpenStep(allSteps);
  const done = allSteps.filter(s => first == null || s < first);
  if (first != null) steps = allSteps.filter(s => s >= first);
  const before = readJson(statusFile, {});
  resumeNote = {at:new Date().toISOString(), 上次状态:before.state || '没有记录', 上次心跳:before.heartbeatAt || null, 已做完:done, 这次从:first ?? null, 这次跑:steps, ...(from != null ? {指定从:from} : {}), 现状:resumeDetail(steps)};
  log(`续跑（第 ${(before.resumes || []).length + 1} 次）：上次${before.state ? `状态 ${before.state}` : '没有状态记录'}；${done.length ? `第 ${done.length > 1 ? `${done[0]}–${done.at(-1)}` : done[0]} 步已做完（对照自评过、产物也齐）` : '还没有做完的步骤'}；这次${from != null ? `按指定从第 ${from} 步重跑` : first != null ? `从第 ${first} 步接着` : '各步都做完了，接着收尾交付'}`);
}
if (!dry) {
  const before = readJson(statusFile, {});
  status({state:'running', pid:process.pid, runName:path.basename(runDir), taskFile:rel(taskFile), steps:allSteps, runningSteps:steps, startedAt:before.startedAt || new Date().toISOString(), heartbeatAt:new Date().toISOString(),
    finishedAt:null, error:null, ...(resumeNote ? {resumes:[...(before.resumes || []), resumeNote]} : {})});
  setInterval(() => status({heartbeatAt:new Date().toISOString()}), 30_000).unref();
}
const saveTask = extra => fs.writeFileSync(path.join(runDir, 'task.json'), JSON.stringify({task, ...extra, resumedAt:resumeName ? new Date().toISOString() : null}, null, 1));
saveTask({});

// 运行快照：装配表 + 这次用到的系统说明、skill、案例数据、产品资料、工具代码的文件哈希（改了说明或 skill，回头能对上是哪一版跑的）
const caseEntry = env.cases[task.caseId] || {};
const snapshotFiles = [...pb.roles, ...skillsFor(root, task.playbook).map(s => rel(s.file)), ...Object.values(env.subagents).filter(a => a?.role).map(a => a.role),
  caseEntry.dir && path.join(caseEntry.dir, 'case.json'), caseEntry.dir && path.join(caseEntry.dir, 'packaging-cards.json'), caseEntry.blueprint, caseEntry.asr, caseEntry.visualCuts,
  task.product && env.products[task.product]?.file, ...fs.readdirSync(path.join(root, 'tools')).filter(f => f.endsWith('.mjs')).map(f => `tools/${f}`), ...fs.readdirSync(path.join(root, 'tools/lib')).map(f => `tools/lib/${f}`), 'runtime/run.mjs', 'runtime/assemble.mjs', pb.schema]
  .filter(Boolean).map(f => path.resolve(root, f)).filter(f => fs.existsSync(f) && fs.statSync(f).isFile());
fs.writeFileSync(path.join(runDir, 'environment.snapshot.json'), JSON.stringify({at:new Date().toISOString(), environment:env, files:Object.fromEntries([...new Set(snapshotFiles)].map(f => [rel(f), sha(f)]))}, null, 1));

// 固定的准备：只跑后面几步、给了已有项目时，先把它复制成新项目（原项目和原成片不动），写好本片状态
let prepared = null;
if (task.existingProject && dry) prepared = {sourceProject:task.existingProject.project, project:`${task.existingProject.project}-pkg（dry 不复制）`};
else if (task.existingProject) {
  const {prepare} = await import(pathToFileURL(path.join(root, pb.prepare.existingProject)).href);
  prepared = await prepare({task, runDir, env, root});
  log(`准备完成：${prepared.sourceProject} → 新项目 ${prepared.project}（复制 ${prepared.copied?.files ?? '—'} 个文本文件、硬链接 ${prepared.copied?.linked ?? '—'} 个素材）；总纲第 1 版由原片蓝图转写`);
}

// 任务说明（通用，不带我们做对比用的信息）
const product = task.product ? readJson(path.resolve(root, env.products[task.product].file)) : null;
const stepName = no => `第 ${no} 步 ${pb.steps[String(no)]?.name || ''}`;
const basePrompt = [
  '# 这次的任务', '',
  `- 打法：${pb.name}（${task.playbook}），做法已装在系统说明里。`,
  `- 产品：「${product?.name || task.product}」，资料在资料地图的产品资料里（开工已整理好，直接读文件），事实只能用那里面的。`,
  ...(task.caseId ? [`- 主案例：${task.caseId}。`] : []),
  `- 目标时长：约 ${task.targetSeconds} 秒。`,
  `- 这次跑：${steps.map(stepName).join('、')}。${steps.at(-1) < 5 ? `做完第 ${steps.at(-1)} 步就交付，后面几步这次不做。` : ''}`,
  ...(prepared ? ['- 已有项目：前面几步已经做完。编排器已把已有项目复制成新项目（原项目和原成片不动），镜头、逐字时间、每镜画面都在本片状态里；画面和配音沿用。总纲第 1 版由编排器按已有项目的蓝图转写（workspace.read 的 outline），需要就改。先用 repack.film_info 看这条片子。'] : []),
  ...(paid ? [] : ['- 这次不花钱：不配音、不生成视频，相关工具没挂。']),
  ...(paid && task.voice?.voice ? [`- 配音：任务单定了用 ${task.voice.model || task.voice.provider} 的音色「${task.voice.voice}」，语速 ${task.voice.speed ? `${task.voice.speed} 倍` : '按案例算'}；重配时 voice.synthesize 不给模型、音色和语速就用这个。`] : []),
  ...(paid ? (() => { const cap = task.budget && 'seedanceYuan' in task.budget ? task.budget.seedanceYuan : env.budget?.seedanceYuan, lim = {...(env.limits || {}), ...(task.limits || {})};
    return [`- 生成视频的钱：${cap == null ? '这次不设预算上限' : `上限 ${cap} 元，代码卡住`}；按秒计费，花多少钱是你做决定时要权衡的因素（workspace.read 的 budget 看花了多少，generate 的 dry_run 估一批要多少）。`,
      `- 重做次数由代码卡：每镜最多生成 ${lim.generationsPerShot} 次（即重做 ${lim.generationsPerShot - 1} 次），全片重做合计最多 ${lim.filmRedos} 次。`]; })() : []),
  `- 独立审片：${review ? '开，交付前编排器会调一次独立审片子 Agent（你最后一版没审过的话）' : '关'}；你自己的对照自评照常做，不受这个开关影响（交付前代码会查每一步最后一版之后有没有对照自评，可以先用 workspace.read 的 delivery 自查）。`,
  ...(steps.includes(1) ? [subagentsForTask(env, task).includes('script-writer') ? '- 第 1 步的脚本交给子 Agent script-writer 写整条（任务单 scriptWriter 开着）：任务只写一两句；写手照总纲定的分段写，存稿时代码核对段数、存上就在后台配音，你不审稿、不改分段，做法见 skill script 第 0 节。' : '- 第 1 步的脚本你自己写（任务单 scriptWriter 关着）。'] : []),
  `- 成片或渲染的文件名前缀用「${task.name}」。`,
  ...(task.brief ? [`- 这次的补充要求（任务单写的）：${task.brief}`] : []),
].join('\n');
const stateSummary = () => JSON.stringify({rounds:readLines(path.join(runDir, 'state', 'rounds.jsonl')).map(({round, thinking, decisions, next}) => ({round, thinking, decisions, next})),
  outline:readJson(path.join(runDir, 'state', 'docs', 'outline.json'))?.version || null,
  selfReviews:readLines(path.join(runDir, 'state', 'self-reviews.jsonl')).map(({step, round, gaps, changed}) => ({step, round, gaps:gaps.length, changed:changed.length})),
  docs:fs.existsSync(path.join(runDir, 'state', 'docs')) ? fs.readdirSync(path.join(runDir, 'state', 'docs')).filter(f => /\.(md|json)$/u.test(f)) : [],
  films:readJson(path.join(runDir, 'state', 'film.json'))?.versions?.map(v => ({version:v.version, seconds:v.seconds, at:v.at})) || [],
  generationJobs:(() => { const jobs = Object.entries(readJson(path.join(runDir, 'state', 'generation-jobs.json')) || {}), pick = f => jobs.filter(([, j]) => !j.collected && f(j)).map(([id]) => id);
    return {出来了还没收:pick(j => j.status === 'done'), 失败还没收:pick(j => j.status === 'failed'), 中断时还在途:pick(j => ['queued', 'running'].includes(j.status))}; })()}, null, 1);
const resumeBlock = why => ['', `# 接着做（${why}）`, '', ...(resumeNote && why === '上一次中途停了' ? [`上一次运行中途停了（${resumeNote.上次状态}）。${resumeNote.已做完.length ? `第 ${resumeNote.已做完.length > 1 ? `${resumeNote.已做完[0]}–${resumeNote.已做完.at(-1)}` : resumeNote.已做完[0]} 步已经做完（对照自评过、产物也齐），不要重做；` : ''}${resumeNote.指定从 != null ? `这次按指定从第 ${resumeNote.指定从} 步重做（之前的产物都有版本，改的时候存新版本）。` : resumeNote.这次从 != null ? `这次从第 ${resumeNote.这次从} 步接着做。` : '各步都做完了，检查一遍后交付。'}花过的钱、出过的画面和成片都在运行目录里。`, ...(resumeNote.现状?.length ? ['', '代码按产物核对的现状（照这个接着做，已经做好的不重做）：', ...resumeNote.现状] : []), ''] : []), '这个运行目录里已经做了一部分，下面是记下的每一轮和现在的状态。先用 workspace.read（what=outline） / list_rounds / list_docs 看清楚，再接着做，不要从头重来。generationJobs 里还没收的生成结果，先用 subagents.wait 收回来对照，不要重新提交。', '', '```json', stateSummary(), '```'].join('\n');

// 系统说明 = 通用导演（roles）+ 打法 skill（开工即装上）+ 资源地图（这次能读的步骤 skill、这次挂的工具）
const runTask = {...task, steps:[steps[0], steps.at(-1)]}; // 续跑时只挂还没做完的步骤要的工具
const {names:toolNames, expose} = toolsForTask(env, runTask);
// v3.0：步骤 skill 改成 agy 自带 skill；Codex/DeepSeek 没有这个机制，照旧挂 skills 服务（list/read_skill）读
const brainAdapterPath = brainConfigFor(env, task).adapter || '';
const nativeSkills = /antigravity\.mjs$/u.test(brainAdapterPath);
if (!nativeSkills && env.tools.skills?.enabled && !toolNames.includes('skills')) toolNames.push('skills');
const playbookSkill = parseSkill(path.join(root, pb.skill, 'SKILL.md'));
const stepSkills = skillsFor(root, task.playbook).filter(s => s.kind === 'step');
const externalSkills = pluginSkillsForEnv(env, root);
// v3.0：资料地图（只要读一遍的小资料，开工整理成文件，直接读）；步骤 skill 用 agy 自带 skill，走到那一步读；工具定义整套完整给，不再列工具表
// 资料地图在每次叫导演前异步生成（见 makeDataMap）：不阻塞编排器，开工那几秒收到停止也照常记成 stopped
const makeDataMap = () => new Promise(resolve => { const c = spawn(process.execPath, [path.join(root, 'runtime', 'data-map.mjs')], {env:{...process.env, AGENT_ENV_FILE:envFile, AGENT_RUN_DIR:runDir, AGENT_FILM_DIR:runDir, AGENT_TASK_TYPE:task.playbook, AGENT_NAME:'资料地图', AGENT_CALLS_FILE:path.join(runDir, 'state', 'data-map-calls.jsonl')}, stdio:'ignore'}); const t = setTimeout(() => { try { c.kill(); } catch {} resolve(); }, 120_000); c.on('exit', () => { clearTimeout(t); resolve(); }); c.on('error', () => { clearTimeout(t); resolve(); }); });
const skillReadLine = nativeSkills
  ? '各步的做法是 agy 自带的 skill（名字和什么时候读已列给你），走到那一步先读那一份；读过的会记下来。'
  : '各步的做法用 `skills.list_skills` / `skills.read_skill` 读（名字和什么时候读已列给你），走到那一步先读那一份；读过的会记下来。';
const resourceMap = ['# 步骤 skill', '', `打法 skill「${playbookSkill.name}」的入口已装在上面。${skillReadLine}`, '',
  '| skill | 讲什么 | 什么时候读 |', '|---|---|---|', ...stepSkills.map(s => `| ${s.name} | ${s.title} | ${s.when} |`), '',
  ...(externalSkills.length ? ['# 外部插件 skill', '', '这些是登记在 environment.json `plugins` 里的插件包 skill；用 `skills.read_skill` 读，读到的 skill 会附带可调用的 MCP 工具。', '',
    '| skill | 插件 | 讲什么 | 可调用工具 |', '|---|---|---|---|', ...externalSkills.map(s => `| ${s.name} | ${s.plugin || ''} | ${s.title} | ${(s.tools || []).join('、') || '对应 MCP 工具'} |`), ''] : []),
  '# 资料地图', '', `只要读一遍的小资料（产品资料、表现手段、包装说明、配音音色、子 Agent）开工已整理成文件，清单在 \`${path.join(runDir, '资料', '资料地图.md')}\`，直接读文件；本片存的文档在 \`${path.join(runDir, 'state', 'docs')}\`。`,
  ...(subagentsForTask(env, runTask).length ? ['', `子 Agent 这次开放：${subagentsForTask(env, runTask).join('、')}（详情在资料地图的子Agent 那份）。`] : [])].join('\n');
const roleText = pb.roles.map(r => fs.readFileSync(path.join(root, r), 'utf8'));
const instructions = [...roleText, `# 这次装上的打法 skill：${playbookSkill.title}（${playbookSkill.name}）\n\n${playbookSkill.body}`, resourceMap].join('\n\n');
fs.writeFileSync(path.join(runDir, 'instructions.md'), instructions);
const sizes = {系统说明:Object.fromEntries(pb.roles.map((r, i) => [r, roleText[i].length])), 系统说明合计:roleText.reduce((a, t) => a + t.length, 0), 打法skill:playbookSkill.body.length, 资源地图:resourceMap.length, 开工时说明合计:instructions.length};
fs.appendFileSync(path.join(runDir, 'state', 'skill-reads.jsonl'), JSON.stringify({at:new Date().toISOString(), agent:'导演', name:playbookSkill.name, step:steps[0], how:'开工装进系统说明', chars:playbookSkill.chars}) + '\n');
saveTask({prompt:basePrompt, prepared, tools:toolNames, expose, subagents:subagentsForTask(env, runTask), instructionSizes:sizes});
log(`装配：打法 ${task.playbook}，第 ${steps[0]}–${steps.at(-1)} 步，独立审片${review ? '开' : '关'}，花钱${paid ? '开' : '关'}；系统说明 ${sizes.系统说明合计} 字 + 打法 skill ${sizes.打法skill} 字 + 资源地图 ${sizes.资源地图} 字`);

if (dry) { await makeDataMap(); log('dry：只装配，不调大脑'); process.exit(0); }
const {schema} = await import(pathToFileURL(path.join(root, pb.schema)).href);
const brainCfg = brainConfigFor(env, task); // 任务单 brain 选大脑，不写就是本机 Codex
const brain = await import(pathToFileURL(path.join(root, brainCfg.adapter)).href);
// 被停（Studio 的“停止”、kill）：记成 stopped，停掉大脑进程组再退出；出错退出记成 failed
let stopping = false;
// 停止后主流程就停在原地（不进交付关口、不开新会话），等 stop 里的 process.exit；runDirector、mandatoryReview 在停止中都返回这个
const halt = () => new Promise(() => {});
const stop = signal => { if (stopping) return; stopping = true; log(`收到 ${signal}：停止运行`); status({state:'stopped', stoppedAt:new Date().toISOString(), signal}); brain.stopAll?.(); setTimeout(() => process.exit(143), 1500); };
process.on('SIGTERM', () => stop('SIGTERM')); process.on('SIGINT', () => stop('SIGINT'));
process.on('uncaughtException', error => { log(`编排器出错：${error.stack || error.message}`); status({state:'failed', error:String(error.message).slice(0, 500), failedAt:new Date().toISOString()}); brain.stopAll?.(); process.exit(1); });
process.on('unhandledRejection', error => { log(`编排器出错：${error?.stack || error}`); status({state:'failed', error:String(error?.message || error).slice(0, 500), failedAt:new Date().toISOString()}); brain.stopAll?.(); process.exit(1); });

const BRAIN_FATAL = /quota|额度|RESOURCE_EXHAUSTED|rate.?limit|429|spend.?cap|prepaid|Authentication|没登录|开会话失败|初始化失败|没起来|没有模型|换模型.*失败|提前退出|环境错误|网络问题/iu;
// 大脑进程自己断了（agy 被网络带崩、ACP 连接断了、长时间没动静）：先等网络恢复，再在同一个运行目录开新会话，按续跑的办法从当前步骤接着做，
// 不整步重来；整个运行最多自动续 AUTO_RESUMES 次，超过才按大脑出错停下。会话里网络断了已经续满次数的（“网络问题：”开头）不再续。
const BRAIN_CRASH = /提前退出|通信出错|没有任何动静|Codex 退出码/u, AUTO_RESUMES = Number(process.env.AGENT_AUTO_RESUMES || 3);
const network = {sessionResumes:0, sessionWaitSeconds:0, autoResumes:[]};
const saveNetwork = () => { const subs = readLines(path.join(runDir, 'state', 'subagent-calls.jsonl')).filter(c => c.event === 'end' && c.network);
  status({network:{会话里网络续上:network.sessionResumes, 会话里等网络秒:network.sessionWaitSeconds, 子Agent网络续上:subs.reduce((a, c) => a + (c.network.resumes || 0), 0), 子Agent等网络秒:subs.reduce((a, c) => a + (c.network.waitedSeconds || 0), 0), 自动续跑:network.autoResumes.length,
  自动续跑等网络秒:network.autoResumes.reduce((a, r) => a + (r.waitedSeconds || 0), 0), 自动续跑记录:network.autoResumes}}); };
/** 现在做到哪一步（和续跑、交付关口同一个判断）。 */
function openStepNow() {
  return import(pathToFileURL(path.join(root, 'tools/lib/delivery.mjs')).href).then(({firstOpenStep, resumeDetail}) => {
    const open = firstOpenStep(allSteps), first = open != null && steps.includes(open) ? open : steps.find(s => s >= (open ?? Infinity)) ?? null;
    return {first, done:allSteps.filter(s => first == null || s < first), detail:resumeDetail(steps)};
  });
}
/** 叫导演：why 有值就带上“接着做”和当前状态，tail 是这次额外要交代的（交付关口没过的项、审片意见）。 */
async function runDirector(why, sessionName, tail = '') {
  if (stopping) return halt();
  await makeDataMap(); // 资料地图（开工和每次续跑都重新整理一遍）
  if (stopping) return halt();
  let prompt = why ? `${basePrompt}\n${resumeBlock(why)}${tail}` : `${basePrompt}${tail}`;
  for (;;) {
    const sessionDir = sessionName ? path.join(runDir, sessionName) : runDir;
    status({session:sessionName || '第一个会话'});
    fs.mkdirSync(sessionDir, {recursive:true});
    const servers = serversFor(env, root, toolNames, {envFile, runDir, filmDir:runDir, taskType:task.playbook, agentName:'导演', expose});
    log(`导演开工（${sessionName || '第一个会话'}）：${brainCfg.model}，工具 ${servers.map(s => s.name).join('、')}`);
    const result = await brain.run({brain:brainCfg, effort:brainCfg.effort, instructions, prompt, servers, schema:schema({steps}), runDir:sessionDir, timeoutMs:brainCfg.timeoutMinutes * 60_000, followUp:gateFollowUp, skills:stepSkills, agentName:'导演'});
    fs.writeFileSync(path.join(sessionDir, 'result.json'), JSON.stringify(result, null, 1));
    if (result.network) { network.sessionResumes += result.network.resumes || 0; network.sessionWaitSeconds += result.network.waitedSeconds || 0; }
    if (result.network?.resumes) log(`这个会话里网络断了 ${result.network.resumes} 次，都续上了（共等网络 ${result.network.waitedSeconds} 秒）`);
    saveNetwork();
    if (stopping) { log('导演会话随停止结束'); return halt(); }
    log(result.failed ? `导演没跑完：${result.failed}` : `导演交付：${Math.round(result.seconds / 60)} 分钟`);
    // 大脑进程断了：等网络、开新会话从当前步骤接着（最多 AUTO_RESUMES 次）
    if (result.failed && BRAIN_CRASH.test(result.failed) && !/^网络问题/u.test(result.failed) && network.autoResumes.length < AUTO_RESUMES) {
      const n = network.autoResumes.length + 1;
      log(`大脑进程断了（${result.failed}），先等网络恢复再自动续跑（第 ${n} 次，最多 ${AUTO_RESUMES} 次）`);
      const w = await waitForNetwork();
      if (stopping) return halt();
      const {first, done, detail} = await openStepNow();
      const entry = {at:new Date().toISOString(), why:String(result.failed).slice(0, 200), waitedSeconds:w.waitedSeconds, networkOk:w.ok, 已做完:done, 这次从:first};
      network.autoResumes.push(entry); saveNetwork();
      status({resumes:[...(readJson(statusFile, {}).resumes || []), {...entry, 自动续跑:true}]});
      if (!w.ok) { log(`网络问题：大脑进程断了，等了 ${Math.round(w.waitedSeconds / 60)} 分钟网络还没恢复，停止运行`); status({state:'failed', error:`网络问题：大脑进程断了（${result.failed}），等了 ${Math.round(w.waitedSeconds / 60)} 分钟网络还没恢复`, failedAt:new Date().toISOString()}); brain.stopAll?.(); process.exit(1); }
      log(`网络通了（等了 ${w.waitedSeconds} 秒），自动续跑第 ${n} 次：${done.length ? `第 ${done.join('、')} 步已做完，` : ''}${first != null ? `从第 ${first} 步接着` : '各步都做完了，接着收尾交付'}`);
      prompt = `${basePrompt}\n${resumeBlock('大脑进程断了，自动续跑')}\n\n大脑进程刚才断了（${result.failed}），这是第 ${n} 次自动续跑。${done.length ? `第 ${done.join('、')} 步已经做完（对照自评过、产物也齐），不要重做；` : ''}${first != null ? `从第 ${first} 步接着做，` : '各步都做完了，检查一遍后交付；'}断之前这一步做到哪了看上面的记录和产物，接着往下做，不要整步重来。${detail?.length ? `\n\n代码按产物核对的现状（照这个接着做，已经做好的不重做）：\n${detail.join('\n')}` : ''}${tail}`;
      sessionName = `session-${stampNow()}-自动续跑${n}`;
      continue;
    }
    // 大脑这一侧出的问题（额度、限流到停、没登录、起不来、模型不可用、网络断了续满次数）：重叫导演也一样，直接记失败、停下，交回给人
    if (result.failed && BRAIN_FATAL.test(result.failed)) { log(`大脑出错，停止运行：${result.failed}${BRAIN_CRASH.test(result.failed) ? `（已自动续跑 ${network.autoResumes.length} 次）` : ''}`); status({state:'failed', error:String(result.failed).slice(0, 500), failedAt:new Date().toISOString()}); brain.stopAll?.(); process.exit(1); }
    return result;
  }
}

/** 交付前审片（review 打开时，代码固定）：要审的东西最后一次变动之后，有没有成功的审片记录。 */
function latestTarget() {
  const v = readJson(path.join(runDir, 'state', 'film.json'))?.versions?.at(-1);
  if (v && (steps.includes(4) || steps.includes(5))) return {kind:'film', label:v.version, at:v.at, version:v.version, seconds:v.seconds};
  const sb = readJson(path.join(runDir, 'state', 'docs', 'storyboard.json')), script = readJson(path.join(runDir, 'state', 'script.json')), outline = readJson(path.join(runDir, 'state', 'docs', 'outline.json'));
  const at = [sb?.at, script?.at, outline?.at].filter(Boolean).sort().at(-1);
  return at ? {kind:'plan', label:`总纲第 ${outline?.version || 0} 版、脚本第 ${script?.version || 0} 版、分镜第 ${sb?.version || 0} 版`, at} : null;
}
const reviewed = target => readLines(path.join(runDir, 'state', 'subagent-calls.jsonl')).some(c => c.name === pb.reviewer && c.event === 'end' && !c.failed && c.at > target.at);
async function mandatoryReview(target) {
  if (stopping) return halt();
  const agent = env.subagents[pb.reviewer], dir = path.join(runDir, 'subagents', `00-${Date.now() % 100000}-${pb.reviewer}-编排器`);
  fs.mkdirSync(dir, {recursive:true});
  const reason = `交付前强制审片（编排器固定）：最后一版（${target.label}）之后没有审片记录`;
  fs.writeFileSync(path.join(dir, 'reason.txt'), reason);
  const callLog = entry => fs.appendFileSync(path.join(runDir, 'state', 'subagent-calls.jsonl'), JSON.stringify({at:new Date().toISOString(), by:'编排器', name:pb.reviewer, dir:path.basename(dir), ...entry}) + '\n');
  callLog({reason, event:'start'});
  const reviewInstructions = [fs.readFileSync(path.join(root, 'roles/base.md'), 'utf8'), fs.readFileSync(path.join(root, agent.role), 'utf8')].join('\n\n');
  const useWait = agent.wait !== false, own = agent.tools.filter(t => t !== 'subagents' && toolNames.includes(t)); // v3.1：审片也用统一等待（subagents 只开 wait）
  const servers = serversFor(env, root, useWait ? [...own, 'subagents'] : own, {envFile, runDir:dir, filmDir:runDir, taskType:task.playbook, callsFile:path.join(runDir, 'calls.jsonl'), agentName:'审片@编排器', expose:{...(agent.expose || {}), ...(useWait ? {subagents:['wait']} : {})}});
  const what = target.kind === 'plan' ? '审总纲、脚本和分镜（还没出画面）：总纲 workspace.read（what=outline），切镜 workspace.read（what=shots），分镜 workspace.read（what=storyboard）。'
    : `审成片 ${target.version}（${target.seconds} 秒）：look.look（source=film）（version="${target.version}"），分镜 workspace.read（what=storyboard），总纲 workspace.read（what=outline）。`;
  log(`编排器调审片：${target.label}`);
  const result = await brain.run({brain:brainCfg, effort:agent.effort || brainCfg.effort, instructions:reviewInstructions, prompt:`${what}主案例 ${task.caseId}。按你的角色说明逐段审。`, servers, runDir:dir, timeoutMs:(agent.timeoutMinutes || 40) * 60_000, noWait:!useWait});
  callLog({event:'end', failed:result.failed || null, minutes:Math.round(result.seconds / 60), ...(result.network ? {network:result.network} : {})});
  saveNetwork();
  if (stopping) return halt();
  fs.mkdirSync(path.join(runDir, 'state', 'reviews'), {recursive:true});
  fs.writeFileSync(path.join(runDir, 'state', 'reviews', `${String(target.label).replace(/[^\p{L}\p{N}]+/gu, '-')}-编排器.md`), result.text || `（审片没做完：${result.failed}）`);
  return result;
}

// 交付关口（代码固定，不受独立审片开关影响）：任务范围内每一步，最后一版之后至少有一轮调用过本步对照工具的对照自评。
// v2.9.52：导演一交付就查；没过先在同一个会话里把缺的清单发给它接着补（看过的东西都还在上下文里），最多两次；会话断了才另起新会话（带上上一个会话做过的）
process.env.AGENT_FILM_DIR = runDir; process.env.AGENT_RUN_DIR = runDir;
const {deliveryGaps} = await import(pathToFileURL(path.join(root, 'tools/lib/delivery.mjs')).href);
const gatePrompt = gaps => `\n\n# 交付前检查没过（代码固定的关口）\n\n${gaps.map(g => `- ${g}`).join('\n')}\n\n对照自评不受独立审片开关影响。请对没过的那几步：用本步的对照工具和案例对应段并排看，记一轮差距清单（workspace.record（kind=review）），核心项有差距就改（改了产物要再对照一轮），最后按格式重新交付。可以先用 workspace.read（what=delivery） 自查。`;
let inSessionGate = 0;
const gateFollowUp = async () => {
  if (stopping || pb.skipDeliveryGate) return null;
  const gaps = deliveryGaps(steps);
  if (!gaps.length) return null;
  inSessionGate += 1;
  log(`交付关口没过（同一个会话里接着补，第 ${inSessionGate} 次）：${gaps.join('；')}`);
  return `# 交付前检查没过（同一个会话里接着补）\n\n你刚才的交付还不能收。前面查过的、算过的都还在这个会话里，不用重查，接着做缺的就行。${gatePrompt(gaps)}`;
};
// 1. Agent
await runDirector(resumeName ? '上一次中途停了' : null, resumeName ? `session-${stampNow()}` : null);
// 2. 交付关口：同一会话里补过还没过（或会话断了），另起补救会话，最多两次；降级打法可跳过
if (pb.skipDeliveryGate) log('打法跳过交付对照关口');
else for (let i = 1; i <= 2; i += 1) {
  if (stopping) await halt();
  const gaps = deliveryGaps(steps);
  if (!gaps.length) { log('交付关口：每一步最后一版之后都有对照自评'); break; }
  log(`交付关口没过（第 ${i} 次）：${gaps.join('；')}`);
  if (i === 2) { log('两次补做后仍没过，按原交付收下，报告里写明'); break; }
  // v2.9.51：补救会话接着上一个会话做（带上它做过的、存下的、没存上的那次调用原文），不从头重查
  const {carryOver} = await import(pathToFileURL(path.join(root, 'runtime/carry-over.mjs')).href);
  const carried = carryOver({runDir});
  await runDirector('交付关口没过', `session-${stampNow()}-补对照自评`, `${carried}${gatePrompt(gaps)}`);
}
// 3. 交付前独立审片（任务单 review 打开且这个打法有审片人时）
if (!review || !pb.reviewer) log('这次不调独立审片');
else {
  const target = latestTarget();
  if (!target) log('没有可审的东西，不审片');
  else if (reviewed(target)) log(`最后一版（${target.label}）Agent 已经送审过，收交付`);
  else {
    const result = await mandatoryReview(target);
    if (result.failed) log(`编排器审片没做完：${result.failed}，按原交付收下并在报告里写明`);
    else await runDirector('交付前编排器审片', `session-${stampNow()}-审片后`, `\n\n# 交付前审片意见（编排器固定的独立审片，${target.label}）\n\n${result.text}\n\n改不改由你定：要改就只改出问题的地方；不改的写清为什么。最后按格式重新交付。`);
  }
}
// 4. 交付说明里自动汇总“这次自己拆了什么”：从 workspace.record（kind=case_study） 的记录取，不要求 Agent 另写
{
  const {readCaseStudies, summarizeCaseStudies} = await import(pathToFileURL(path.join(root, 'tools/lib/case-studies.mjs')).href);
  const studies = summarizeCaseStudies(readCaseStudies(path.join(runDir, 'state')));
  fs.mkdirSync(path.join(runDir, 'state'), {recursive:true});
  fs.writeFileSync(path.join(runDir, 'state', 'case-studies-summary.json'), JSON.stringify(studies, null, 1));
  const resultFiles = [runDir, ...fs.readdirSync(runDir).filter(f => f.startsWith('session-')).sort().map(f => path.join(runDir, f))].map(d => path.join(d, 'result.json')).filter(f => fs.existsSync(f));
  const last = resultFiles.at(-1), value = last ? JSON.parse(fs.readFileSync(last, 'utf8')) : null;
  if (value?.result && typeof value.result === 'object') { value.result.自己拆了什么 = {说明:'编排器从自拆记录（workspace.record（kind=case_study））汇总', ...studies}; fs.writeFileSync(last, JSON.stringify(value, null, 1)); }
  log(`交付说明：这次自己拆了 ${studies.条数} 条${studies.条数 ? `（${Object.entries(studies.按关系).map(([k, n]) => `${k} ${n}`).join('、')}）` : ''}`);
}
if (stopping) await halt();
status({state:'finished', finishedAt:new Date().toISOString()});
log(`结束。报告：node runtime/report.mjs ${path.relative(path.join(root, 'runs'), runDir)}`);
