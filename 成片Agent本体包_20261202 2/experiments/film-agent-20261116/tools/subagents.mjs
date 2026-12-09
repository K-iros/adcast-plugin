// 子 Agent 工具：导演把一件事交给一个子 Agent，子 Agent 在全新的上下文里做完，把结果交回。底座同名工具的改版：
//   run_subagents 一次交几件，并行跑（分镜画师按段并行）；子 Agent 可以单独限定某个服务开放哪些工具（装配表 subagents.<名字>.expose）；
//   可以带本机图片一起交给它（images）。子 Agent 不能再调子 Agent。每次调用的完整过程存在 <运行目录>/subagents/<序号>-<名字>/。
//   开工自动带材料（装配表 subagents.<名字>.autoContext）：skills 列的 skill 装进它的说明（记一笔读 skill），outline 带现在的总纲，adjacent 带前后相邻段的摘要（给了 paragraph 时），
//   packagingQuota 带这段的音效、贴纸额度和这段的镜头（包装师，v2.9.9）。
//   v2.9.41：caseTranscript 每段前面带上案例卡的作用、写法、句式（脚本写手）；caseVisuals 带案例的画面类型和切镜（分镜画师）。
//   v2.9.16：outlineBlocks 只带本片总纲里和它这件事有关的几块（脚本写手：全片创意策略 + 脚本总纲；分镜画师：全片创意策略 + 分镜与画面总纲；包装师：包装总纲），
//   ownParagraph 带本段在总纲里的方向（给了 paragraph 时）。
//   这次能用哪些子 Agent 由任务单定：分镜画师要跑到第 2 步才开放，审片要任务单 review 打开才开放。
import fs from 'node:fs';
import path from 'node:path';
import {serve, withImages} from './lib/mcp.mjs';
import {family, alias, combine} from './lib/family.mjs';
import {loadEnv, serversFor, brainOf, brainConfigFor, subagentsForTask} from '../runtime/assemble.mjs';
import {parseSkill} from './lib/skills.mjs';
import {blocksMarkdown} from './lib/outline-blocks.mjs';
import {packagingKickoff} from './lib/kickoff.mjs';
import {caseTranscriptText, caseVisualsText} from './lib/kickoff-case.mjs';
import {appearanceMarkdown} from './lib/appearance.mjs';
import {caseCharsPerSecond} from './lib/case-rate.mjs';

const envFile = process.env.AGENT_ENV_FILE, runDir = process.env.AGENT_RUN_DIR, filmDir = process.env.AGENT_FILM_DIR || runDir, taskType = process.env.AGENT_TASK_TYPE;
const env = loadEnv(envFile), root = path.dirname(envFile);
const theTask = (() => { try { return JSON.parse(fs.readFileSync(path.join(filmDir, 'task.json'), 'utf8')).task || {}; } catch { return {}; } })();
const allowedAgents = new Set(subagentsForTask(env, theTask));
const agents = Object.fromEntries(Object.entries(env.subagents).filter(([name]) => name !== 'note' && allowedAgents.has(name)));
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const appendState = (name, entry) => fs.appendFileSync(path.join(filmDir, 'state', name), JSON.stringify({at:new Date().toISOString(), ...entry}) + '\n');
const caseOf = () => { const entry = env.cases?.[theTask.caseId]; if (!entry?.dir) return null; return readJson(path.resolve(root, entry.dir, 'case.json')); };
/** 案例原口播全文和每段写法（v2.9.41，拼法在 lib/kickoff-case.mjs）。 */
const caseTranscriptBlock = () => caseTranscriptText(caseOf());
/** 分镜画师：案例的画面类型和切镜（v2.9.41）。 */
async function caseVisualsBlock() {
  try {
    const c = caseOf(); if (!c) return '';
    const {caseFacts} = await import('./lib/case-facts.mjs'), entry = env.cases?.[theTask.caseId] || {};
    const spine = entry.blueprint ? readJson(path.resolve(root, entry.blueprint)) : null;
    return caseVisualsText({caseValue:c, share:(await caseFacts(theTask.caseId)).全片?.画面题材组成 || {}, film:spine?.film || {}});
  } catch (error) { return `## 案例的画面类型和切镜\n\n（没取到：${error.message}；用 case.read（what=overview） 看画面组合）`; }
}
/** 产品事实：只能用这些。 */
function productFactsBlock() {
  const entry = env.products?.[theTask.product], p = entry?.file ? readJson(path.resolve(root, entry.file)) : null;
  if (!p) return '## 新产品事实\n\n（没有产品资料）';
  return ['## 新产品事实（只能用这些）', '', `产品：${p.product || p.name}`, ...(p.audience ? [`受众：${p.audience}`] : []), ...(p.facts || []).map(f => `${f.id}：${f.text}`), ...((p.rules || []).length ? ['', '表达规矩：', ...p.rules.map(r => `- ${typeof r === 'string' ? r : r.text || JSON.stringify(r)}`)] : [])].join('\n');
}
/** v3.2 私有外观清单（分镜画师、包装画师开工带；装配表 autoContext.privateAppearance 可单独开关）：哪几件有参考图、编号，没有的写明没有。 */
const PRIVATE_APPEARANCE_DEFAULT = ['storyboard-artist', 'packaging-artist'];
function appearanceBlock() {
  const entry = env.products?.[theTask.product], p = entry?.file ? readJson(path.resolve(root, entry.file)) : null;
  return appearanceMarkdown(p);
}
/** 字数目标：按案例语速算。 */
function targetCharsBlock() {
  const t = Number(theTask.targetSeconds) || 0, cps = Number(caseOf()?.spokenCharsPerSecond) || caseCharsPerSecond();
  return t ? `## 长度\n\n目标约 ${t} 秒：正文大约 ${Math.round(t * cps * 0.98)}–${Math.round(t * cps * 1.06)} 字（按案例语速每秒 ${cps} 字算）。` : '';
}
/** 开工自动带的材料：skill 装进说明，总纲和相邻段摘要放进任务前面。 */
/** 包装师（packaging-artist）：这段的大字、贴纸、音效额度（代码按案例对应段的频率分好，参考）和这段的镜头。 */
async function quotaBlock(paragraph) {
  try {
    const {paragraphQuota} = await import('./lib/packaging-density.mjs'), {caseFacts, combineFacts} = await import('./lib/case-facts.mjs');
    const outline = readJson(path.join(filmDir, 'state', 'docs', 'outline.json')), shots = readJson(path.join(filmDir, 'state', 'shots.json'))?.shots || [];
    const q = paragraphQuota({shots, paragraphs:outline?.paragraphs || [], facts:await caseFacts(theTask.caseId), combine:combineFacts}), me = q.find(r => Number(r.段) === Number(paragraph));
    if (!me) return `## 这段的额度\n\n（总纲里没有第 ${paragraph} 段）`;
    const own = shots.filter(s => Number(s.paragraph) === Number(paragraph)).map(s => `${s.id}「${String(s.text).trim()}」`);
    return [`## 这段的大字、贴纸、音效额度（代码按案例对应段的频率分好的，参考，不是硬规定）`, '',
      `第 ${paragraph} 段 ${me.镜头数} 镜 ${me.秒} 秒：大字大约 ${me.大字额度 ?? '照案例'} 处，有贴纸的镜头大约 ${me.贴纸额度} 镜、有音效的镜头大约 ${me.音效额度} 镜（一镜几张贴纸都算一镜；案例对应段每 10 秒大字 ${me.案例每10秒大字 ?? '—'}，有贴纸的镜头占 ${me.案例有贴纸的镜头占比 ?? 0}、有音效的镜头占 ${me.案例有音效的镜头占比 ?? '没标注'}；有贴纸、有音效的镜头各段合起来不超过全片 1/3）。音效宁少勿多，只给最关键的拍点。`, '',
      `这段的镜头：${own.join('；')}`].join('\n');
  } catch (error) { return `## 这段的额度\n\n（没算出来：${error.message}；照 skill 里的两层参考自己把握）`; }
}
function autoContext(name, agent, paragraph, agentName, pre = []) {
  const auto = agent.autoContext || {}, extra = [], parts = [...pre];
  for (const skillName of auto.skills || []) {
    const file = [path.join(root, 'skills', theTask.playbook || 'case-0to1', `${skillName}.md`)].find(f => fs.existsSync(f));
    if (!file) continue;
    const sk = parseSkill(file);
    extra.push(`# 开工带上的 skill：${sk.title}（${sk.name}）\n\n${sk.body}`);
    appendState('skill-reads.jsonl', {agent:agentName, name:sk.name, step:auto.step ?? null, how:'子 Agent 开工自动带上', chars:sk.chars});
  }
  const outline = readJson(path.join(filmDir, 'state', 'docs', 'outline.json'));
  // v2.9 脚本写手：案例原口播全文（按案例段落）、产品事实、字数目标，直接放进任务；总纲只带全片方向
  if (auto.caseTranscript) parts.push(caseTranscriptBlock());
  if (auto.productFacts) parts.push(productFactsBlock());
  if (auto.privateAppearance ?? PRIVATE_APPEARANCE_DEFAULT.includes(name)) parts.push(appearanceBlock());
  if (auto.targetChars) parts.push(targetCharsBlock());
  if (auto.outline === 'film' && outline) parts.push(`## 总纲里的全片方向（第 ${outline.version} 版）\n\n\`\`\`json\n${JSON.stringify(outline.film, null, 1)}\n\`\`\``);
  // v2.9.34：写手照总纲定的分段写（段数由存稿时的代码核对），开工带上每段的作用、主旨、事实和给脚本的方向
  if (auto.outlineParagraphs && outline) parts.push(`## 总纲定的分段（第 ${outline.version} 版）：照这个分段写，一段对应一段\n\n${outline.paragraphs.map(p => `- 第 ${p.no} 段（对应案例 ${(p.caseParagraphs || []).join('、') || '—'}）：${p.role || ''}；主旨：${p.mainIdea || ''}；事实：${(p.facts || []).join('、') || '无'}；给脚本的方向：${p.script || '—'}`).join('\n')}\n\n事实可以在段与段之间挪，存稿时 facts 写每段实际用到的，代码会把总纲同步过去。分段确实非改不可，不要存稿，在交付里写明理由交回导演。`);
  // v2.9.38：分镜画师交稿时写生成提示词（过关后代码直接交），全片统一的设定由代码带上：总纲的画风、反复出现的人物和场景、生成提示词的写法
  if (auto.generationBrief && outline) {
    const style = outline.film?.pictureAndStoryboard?.style, recurring = Array.isArray(outline.film?.recurring) ? outline.film.recurring.filter(Boolean) : [];
    parts.push([`## 写生成提示词用的全片设定（全片统一，照这个写，别各段各画各的）`, '',
      ...(style ? [`- 全片画风：${style}`] : []),
      ...(recurring.length ? ['- 反复出现的人物和场景（出现时照这个写长相和样子）：', ...recurring.map(r => `  - ${r}`)] : []),
      // v3.0：提示词写法和交生成时自动加的几条只写在分镜 skill 的“提示词写法”那一节（画师开工已带上整份分镜 skill），这里不再重复
    ].join('\n'));
  }
  if (Array.isArray(auto.outlineBlocks) && outline) parts.push(`${blocksMarkdown(outline.film, auto.outlineBlocks, {title:`本片总纲里和你这件事有关的几块（第 ${outline.version} 版）`})}`); // v3.0：自评对总纲的规矩在 base.md，不在这里重复
  if (auto.ownParagraph && outline && Number.isFinite(paragraph)) {
    const p = outline.paragraphs.find(x => Number(x.no) === Number(paragraph));
    if (p) parts.push(`## 本段在总纲里的方向（第 ${paragraph} 段）\n\n\`\`\`json\n${JSON.stringify(Object.fromEntries(Object.entries(p).filter(([, v]) => v != null && v !== '' && !(Array.isArray(v) && !v.length))), null, 1)}\n\`\`\``);
  }
  if (auto.outline === true && outline) parts.push(`## 总纲（第 ${outline.version} 版）\n\n\`\`\`json\n${JSON.stringify({film:outline.film, paragraphs:outline.paragraphs}, null, 1)}\n\`\`\``);
  if (auto.adjacent && outline && Number.isFinite(paragraph)) {
    const sb = readJson(path.join(filmDir, 'state', 'docs', 'storyboard.json')), shots = readJson(path.join(filmDir, 'state', 'shots.json'))?.shots || [];
    const near = [paragraph - 1, paragraph + 1].map(no => outline.paragraphs.find(p => Number(p.no) === no)).filter(Boolean).map(p => {
      const rows = shots.filter(s => Number(s.paragraph) === Number(p.no)).map(s => sb?.shots?.[s.id]).filter(Boolean);
      const first = r => (r.plan ? (r.plan.elements || []).filter(e => e.layer === '底').map(e => `${e.genre || ''}·${e.content || ''}`).join(' → ') : r.mapping ? `${r.mapping.ours?.genre || ''}·${r.mapping.ours?.scene || ''}·${r.mapping.ours?.people || ''}` : String((r.materials || r.layers || [])[0]?.content || '')).slice(0, 80);
      return `- 第 ${p.no} 段（${p.role}）：${p.mainIdea}；分镜画面方向 ${p.visuals || p.style || '—'}${rows.length ? `；已写分镜 ${rows.length} 镜，首镜画面：${first(rows[0])}，末镜画面：${first(rows.at(-1))}` : '；还没写分镜'}`;
    });
    parts.push(`## 前后相邻段（本段是第 ${paragraph} 段）\n\n${near.join('\n') || '（没有相邻段）'}`);
  }
  return {instructions:extra.join('\n\n'), prompt:parts.length ? `# 开工自动带上的材料\n\n${parts.join('\n\n')}\n\n` : ''};
}
const parentTools = new Set((process.env.AGENT_TOOLS || '').split(',').filter(Boolean));
const libraries = process.env.AGENT_LIBRARIES ? process.env.AGENT_LIBRARIES.split(',') : null;
let seq = 0;

const logCall = entry => fs.appendFileSync(path.join(filmDir, 'state', 'subagent-calls.jsonl'), JSON.stringify({at:new Date().toISOString(), by:process.env.AGENT_NAME || 'main', ...entry}) + '\n');
async function runOne({name, task, reason, images = [], paragraph = null}) {
  const agent = agents[name];
  if (!agent) throw new Error(`这次任务没有开放叫 ${name} 的子 Agent。有：${Object.keys(agents).join('、') || '（没有）'}`);
  if (!String(reason || '').trim()) throw new Error('调子 Agent 要写 reason：为什么这件事交给它、而不是自己做');
  const dir = path.join(filmDir, 'subagents', `${String(++seq).padStart(2, '0')}-${Date.now() % 100000}-${name}`);
  fs.mkdirSync(dir, {recursive:true}); fs.mkdirSync(path.join(filmDir, 'state'), {recursive:true});
  fs.writeFileSync(path.join(dir, 'reason.txt'), reason);
  logCall({name, reason, dir:path.basename(dir), event:'start'});
  // v2.9.28：开工一次给全——这段每个包装师都要调的那几样先替它调好，结果放进任务、截图当附图（autoContext.packagingKickoff）
  const kick = agent.autoContext?.packagingKickoff && paragraph != null ? await packagingKickoff({root, envFile, filmDir, paragraph, saveDir:path.join(dir, 'kickoff')}).catch(error => ({text:`（开工预取没成：${error.message}，要用的工具自己调）`, images:[]})) : null;
  // v2.9.41：要异步算的材料（包装额度、案例画面类型）先算好，放在开工材料最前面
  const pre = [...(agent.autoContext?.packagingQuota && paragraph != null ? [await quotaBlock(paragraph)] : []), ...(agent.autoContext?.caseVisuals ? [await caseVisualsBlock()] : []), ...(kick?.text ? [kick.text] : [])].filter(Boolean);
  const agentName = `${name}#${path.basename(dir).split('-')[0]}`, auto = autoContext(name, agent, paragraph == null ? NaN : Number(paragraph), agentName, pre);
  const instructions = [fs.readFileSync(path.join(root, 'roles/base.md'), 'utf8'), fs.readFileSync(path.join(root, agent.role), 'utf8'), auto.instructions].filter(Boolean).join('\n\n');
  fs.writeFileSync(path.join(dir, 'instructions.md'), instructions);
  const brain = await brainOf(env, root, theTask, agent), brainCfg = brainConfigFor(env, theTask, agent); // 子 Agent 自己写了 brain 就用它，否则同导演
  const files = [...images, ...(kick?.images || [])].filter(file => fs.existsSync(file));
  // v3.1：可能有超过两分半的调用的角色（装配表 wait 不写 false）也用统一等待：挂 subagents 只开 wait，各服务不再各加 wait_job；写手（wait:false）不挂，调用原样等做完
  const useWait = agent.wait !== false, own = agent.tools.filter(tool => tool !== 'subagents' && (parentTools.has(tool) || (agent.extraTools || []).includes(tool)));
  const result = await brain.run({brain:brainCfg, effort:agent.effort || brainCfg.effort, instructions, prompt:`${auto.prompt}${task}`, runDir:dir, images:files, noWait:!useWait,
    servers:serversFor(env, root, useWait ? [...own, 'subagents'] : own, {envFile, runDir:dir, filmDir, taskType, callsFile:path.join(filmDir, 'calls.jsonl'), agentName, libraries, expose:{...(agent.expose || {}), ...(useWait ? {subagents:['wait']} : {})}}),
    timeoutMs:Math.min(env.tools.subagents.timeoutSec * 1000 - 30_000, (agent.timeoutMinutes || 40) * 60_000)});
  logCall({name, dir:path.basename(dir), event:'end', failed:result.failed || null, minutes:Math.round(result.seconds / 60), ...(result.network ? {network:result.network} : {})});
  if (result.failed) throw new Error(`子 Agent ${name} 没做完：${result.failed}`);
  // v2.9.34：写手交回时附上代码摘要（段数、字数、存稿检查、总纲同步、配音），第 1 步不设导演审稿
  if (agent.autoContext?.step === 1) { const {scriptSummary} = await import('./lib/script-check.mjs'); return `${result.text}\n\n${scriptSummary()}`; }
  return result.text;
}

// 按段流水线（v2.9.10）：start_subagents 派出去马上返回，wait_subagents 哪件先做完先交回，导演拿到一段就先接着做这段（比如分镜回来一段就先给这段出画面）。
// 任务在这个工具进程里跑（导演会话活着就在），同时最多 MAX_ASYNC 件，多的排队；每件的完整过程照样存在 subagents/<序号>-<名字>/。
// 同时最多几个子 Agent（装配表 limits.subagentConcurrency，默认 10：分镜画师一段一个，10 段以内一次全派出）
const MAX_PAR = Number(env.limits?.subagentConcurrency) || 10, MAX_ASYNC = MAX_PAR, JOBS = new Map(), QUEUE = [];
let jobSeq = 0, active = 0;
const pump = () => {
  while (active < MAX_ASYNC && QUEUE.length) {
    const job = QUEUE.shift(); active += 1; job.status = 'running'; job.startedAt = Date.now();
    runOne(job.args).then(result => { job.result = result; job.status = 'done'; }, error => { job.error = error.message; job.status = 'failed'; })
      .finally(() => { job.doneAt = Date.now(); active -= 1; for (const w of WAITERS.splice(0)) w(); pump(); });
  }
};
const WAITERS = [];
function startJobs(jobs) {
  if (!Array.isArray(jobs) || !jobs.length) throw new Error('jobs 是空的');
  for (const j of jobs) { if (!agents[j.name]) throw new Error(`这次任务没有开放叫 ${j.name} 的子 Agent。有：${Object.keys(agents).join('、') || '（没有）'}`); if (!String(j.reason || '').trim()) throw new Error('每件都要写 reason'); }
  const ids = jobs.map(args => { const id = `sa-${++jobSeq}`; JOBS.set(id, {id, args, status:'queued', delivered:false}); QUEUE.push(JOBS.get(id)); return id; });
  pump();
  return {已派出:ids.map(id => ({job_id:id, name:JOBS.get(id).args.name, ...(JOBS.get(id).args.paragraph != null ? {段:JOBS.get(id).args.paragraph} : {})})), 说明:'用 wait_subagents 等：哪件先做完先交回，拿到一件就可以先接着做那一件的后续'};
}
async function waitJobs({job_ids = null, timeout_sec = 120}) {
  const mine = () => [...JOBS.values()].filter(j => (!job_ids || job_ids.includes(j.id)) && !j.delivered);
  if (!mine().length) return {说明:'没有还没交回的任务（都交回过了）'};
  const ready = () => mine().filter(j => j.status === 'done' || j.status === 'failed');
  const deadline = Date.now() + Math.min(140, Math.max(5, Number(timeout_sec) || 120)) * 1000;
  while (!ready().length && Date.now() < deadline) await new Promise(r => { const t = setTimeout(r, Math.max(0, deadline - Date.now())); WAITERS.push(() => { clearTimeout(t); r(); }); });
  const got = ready(); for (const j of got) j.delivered = true;
  const left = mine();
  return {做完了:got.map(j => ({job_id:j.id, name:j.args.name, ...(j.args.paragraph != null ? {段:j.args.paragraph} : {}), 分钟:Math.round((j.doneAt - j.startedAt) / 6000) / 10, ...(j.status === 'done' ? {结果:j.result} : {失败:j.error})})),
    还在跑:left.map(j => ({job_id:j.id, name:j.args.name, ...(j.args.paragraph != null ? {段:j.args.paragraph} : {}), 状态:j.status === 'queued' ? '排队' : '在做'})), 都交回了:!left.length};
}

export const TOOLS = [
  {name:'list_subagents', description:'列出能用的子 Agent：名字、能做什么、能用哪些工具。',
    inputSchema:{type:'object', properties:{}},
    run: () => ({说明:env.subagents.note, 子Agent:Object.entries(agents).map(([name, agent]) => ({name, 角色:agent.summary, 什么时候用:agent.whenToUse, 给它什么:agent.input, 交回什么:agent.output, 能用的工具:agent.tools, 开工自动带:agent.autoContext || null}))})},
  {name:'run_subagent', description:'把一件事交给一个子 Agent，等它做完返回结果（可能要十几分钟）。它看不到你的上下文：开工自动带的材料（list_subagents 里写了）之外，task 里要把它需要的写全（这一段的口播和切镜、要它特别注意什么、交付什么）。分镜画师给 paragraph（本片第几段），会自动带上前后相邻段的摘要。images 可带本机截图路径一起给它看。',
    inputSchema:{type:'object', properties:{name:{type:'string'}, reason:{type:'string', description:'为什么这件事交给它、而不是自己做（记进运行记录）'}, task:{type:'string'}, paragraph:{type:'integer', description:'本片第几段（分镜画师用）'}, images:{type:'array', items:{type:'string'}}}, required:['name', 'reason', 'task']},
    run: args => runOne(args)},
  {name:'start_subagents', description:'内容长（参数超过约 3000 字）就分几次派，短的一次派完；task 写短，开工材料代码会自动带（v2.9.52）。一次派出几件事、马上返回（不等做完），字段和 run_subagents 一样。之后用 wait_subagents 等：哪件先做完先交回，拿到一件就可以先接着做那一件的后续（比如分镜画师交回一段，就先给这段出画面），不用等全部做完。',
    inputSchema:{type:'object', properties:{jobs:{type:'array', description:'这次派的几件事，一项一件', items:{type:'object', properties:{name:{type:'string', description:'子 Agent 的名字（资料地图里的子Agent 那份有清单）'}, reason:{type:'string', description:'为什么交给它、而不是自己做（记进运行记录）'}, task:{type:'string', description:'写短：要它特别注意什么、交回什么；开工材料（总纲相关几块、skill、相邻段摘要等）代码自动带'}, paragraph:{type:'integer', description:'本片第几段（分镜画师、包装师用，会带上这段的方向和相邻段摘要）'}, images:{type:'array', items:{type:'string'}, description:'本机截图路径，一起给它看'}}, required:['name', 'reason', 'task']}}}, required:['jobs']},
    run: ({jobs}) => startJobs(jobs)},
  {name:'wait_subagents', description:'等 start_subagents 派出的事：有做完的马上交回（每件的结果或失败原因，交回过的不再交），最多等 timeout_sec 秒（有上限，不给用默认）；都没做完就交回“还在跑”的清单，再调一次接着等。',
    inputSchema:{type:'object', properties:{job_ids:{type:'array', items:{type:'string'}, description:'只等这几件；不给就等所有还没交回的'}, timeout_sec:{type:'integer', description:'最多等几秒，不给用默认'}}},
    run: args => waitJobs(args)},
  {name:'run_subagents', description:'内容长（参数超过约 3000 字）就分几次交，短的一次交完；task 写短，开工材料代码会自动带（v2.9.52）。一次交几件事（比如分镜画师每段一件），默认全部同时派出（不分批），全部做完一起返回（每件的结果或失败原因）。每件和 run_subagent 一样要把材料写全。',
    inputSchema:{type:'object', properties:{jobs:{type:'array', items:{type:'object', properties:{name:{type:'string'}, reason:{type:'string', description:'为什么交给它（记进运行记录）'}, task:{type:'string'}, paragraph:{type:'integer', description:'本片第几段（分镜画师用）'}, images:{type:'array', items:{type:'string'}}}, required:['name', 'reason', 'task']}}, parallel:{type:'integer', description:'最多同时几个，默认全部同时（最多 8 个）'}}, required:['jobs']},
    run: async ({jobs, parallel = null}) => {
      parallel = Math.min(MAX_PAR, parallel || jobs.length); // 默认一次全派出，不分批
      const results = new Array(jobs.length); let next = 0;
      await Promise.all(Array.from({length:Math.min(parallel, jobs.length)}, async () => { while (next < jobs.length) { const i = next++; try { results[i] = {第几件:i + 1, 结果:await runOne(jobs[i])}; } catch (error) { results[i] = {第几件:i + 1, 失败:error.message}; } } }));
      return results;
    }},
];
// v3.0：派子 Agent 挂 start，等待挂 wait（先接子 Agent；图、视频的结果收进同一个等待见 tools/lib/inbox.mjs）
TOOLS.push(alias(TOOLS.find(t => t.name === 'start_subagents'), 'start', {description:'派子 Agent：一次派出几件、马上返回；参数超过约 3000 字就分几次派，短的一次派完；task 写短（开工材料代码自动带）。用 subagents.wait 等，哪件先做完先交回。'}));
// v3.0（D15）一个等待管所有在跑的事：子 Agent 交回、图画完、视频出来、被代理转成“还在跑”的长调用做完，哪个先到先交回（最多等 140 秒，代理的上限是 150 秒）
async function waitAll({timeout_sec = 120} = {}) {
  const {unread, take, inflight} = await import('./lib/inbox.mjs');
  const subReady = () => [...JOBS.values()].filter(j => !j.delivered && (j.status === 'done' || j.status === 'failed'));
  const subLeft = () => [...JOBS.values()].filter(j => !j.delivered);
  const busy = () => { const f = inflight(); return Boolean(subLeft().length || f.图.length || f.视频.length || f.长调用.length); };
  const deadline = Date.now() + Math.min(140, Math.max(5, Number(timeout_sec) || 120)) * 1000;
  while (!subReady().length && !unread().length && busy() && Date.now() < deadline) await new Promise(r => { const t = setTimeout(r, Math.min(3000, Math.max(0, deadline - Date.now()))); WAITERS.push(() => { clearTimeout(t); r(); }); });
  const subs = subReady(); for (const j of subs) j.delivered = true;
  const mail = unread(); take(mail);
  const f = inflight(), left = subLeft(), parse = t => { try { return JSON.parse(t); } catch { return t; } };
  const kinds = {image:'图', video:'视频', call:'长调用'};
  const value = {
    ...(subs.length ? {做完的子Agent:subs.map(j => ({job_id:j.id, name:j.args.name, ...(j.args.paragraph != null ? {段:j.args.paragraph} : {}), 分钟:Math.round((j.doneAt - j.startedAt) / 6000) / 10, ...(j.status === 'done' ? {结果:j.result} : {失败:j.error})}))} : {}),
    ...(mail.length ? {出来的结果:mail.map(m => ({种类:kinds[m.kind] || m.kind, ...(m.shot ? {shot:m.shot} : {}), ...(m.tool ? {工具:m.tool, job_id:m.id} : {}), 结果:parse(m.text)}))} : {}),
    还在跑:{子Agent:left.map(j => ({job_id:j.id, name:j.args.name, ...(j.args.paragraph != null ? {段:j.args.paragraph} : {}), 状态:j.status === 'queued' ? '排队' : '在做'})), 图:f.图, 视频:f.视频, 长调用:f.长调用},
    ...(f.丢了的图.length ? {丢了的图:f.丢了的图} : {}),
    ...(!subs.length && !mail.length && !busy() ? {说明:'没有在跑的事'} : !subs.length && !mail.length ? {说明:`等满 ${Math.round((Date.now() - (deadline - Math.min(140, Math.max(5, Number(timeout_sec) || 120)) * 1000)) / 1000)} 秒还没有新结果，接着等或先做别的`} : {}),
  };
  const images = mail.flatMap(m => m.images || []).filter(i => fs.existsSync(i.file));
  return images.length ? withImages(value, images) : value;
}
TOOLS.push({name:'wait', description:'等所有在跑的事：子 Agent 交回、图画完、视频出来、交回过“还在跑”的长调用做完，哪个先到先交回（交回过的不再交），最多等 timeout_sec 秒；同时列出还在跑的。',
  inputSchema:{type:'object', properties:{timeout_sec:{type:'integer', description:'最多等几秒（有上限，不给用默认）'}}},
  logAs:() => 'wait_subagents', run:args => waitAll(args)});
serve({name:'subagents', tools:TOOLS});
