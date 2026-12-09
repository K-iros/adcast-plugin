// 装配：按 environment.json 把“这个 Agent 能用哪些工具”变成大脑适配器能用的服务清单。编排器和子 Agent 工具共用。
// 底座同名文件的改版：每个 Agent 可以单独限定某个服务开放哪些工具（expose 覆盖，比如分镜画师只能读素材、不能用到镜头上）；
// 所有服务都拿到本片目录 AGENT_FILM_DIR（子 Agent 的过程另放，但本片状态、预算账本是同一份）。
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

export const loadEnv = file => JSON.parse(fs.readFileSync(file, 'utf8'));

/** names：要挂的工具服务名；关掉的（enabled=false）跳过。expose：{服务名: [工具名]}，不给就用装配表里的 expose。 */
export function serversFor(env, root, names, {envFile, runDir, filmDir = runDir, taskType, callsFile = path.join(filmDir, 'calls.jsonl'), agentName = 'main', libraries = null, allowedTools = names, expose = {}}) {
  const adcastEnv = ['DASHSCOPE_BASE_URL', 'DASHSCOPE_API_KEY', 'DASHSCOPE_IMAGE_MODEL', 'ADCAST_REPO', 'ADCAST_PYTHON', 'ADCAST_WORKSPACE', 'ADCAST_ARTIFACTS_DIR']
    .filter(key => process.env[key] != null)
    .reduce((out, key) => ({...out, [key]: process.env[key]}), {});
  return names.map(name => [name, env.tools[name]]).filter(([, tool]) => tool?.enabled).map(([name, tool]) => {
    const tools = expose[name] || tool.expose;
    return {
      name, command:tool.command === 'node' ? process.execPath : tool.command, args:tool.args.map(arg => (arg.endsWith('.mjs') ? path.join(root, arg) : arg)),
      expose:tools, approval:tool.approval || 'prompt', timeoutSec:tool.timeoutSec || 60,
      env:{AGENT_ENV_FILE:envFile, AGENT_RUN_DIR:runDir, AGENT_FILM_DIR:filmDir, AGENT_TASK_TYPE:taskType, AGENT_CALLS_FILE:callsFile, AGENT_NAME:agentName, AGENT_EXPOSE:tools.join(','),
        AGENT_LIBRARIES:libraries ? libraries.join(',') : undefined, AGENT_TOOLS:allowedTools.join(','), HOME:process.env.HOME, PATH:process.env.PATH,
        ...(name === 'adcast' ? adcastEnv : {})},
    };
  });
}

/** 用哪个大脑：子 Agent 自己写了 brain 就用它（装配表 brains 里登记的名字，可再写 model），否则看任务单 brain，再否则装配表 defaultBrain；codex 就是装配表的 brain。 */
export function brainConfigFor(env, task = {}, agent = null) {
  const name = agent?.brain || task?.brain || env.defaultBrain;
  let b = env.brain;
  if (name && name !== 'codex') {
    b = env.brains?.[name];
    if (!b || typeof b !== 'object' || !b.adapter) throw new Error(`装配表 brains 里没有大脑 ${name}（有：${Object.keys(env.brains || {}).filter(k => k !== 'note').join('、')}）`);
  }
  return agent?.model ? {...b, model:agent.model} : b;
}
export const brainOf = async (env, root, task = {}, agent = null) => import(pathToFileURL(path.join(root, brainConfigFor(env, task, agent).adapter)).href);

// ---- 按任务单装配（打法 × 跑哪几步 × 开关）----
// 任务单：playbook、product、caseId、targetSeconds、steps [起, 止]、existingProject（只跑包装时用的已有项目）、review（交付前审片，默认开）、paid（花钱的工具，默认开）。
export const stepRange = task => { const [a, b] = Array.isArray(task.steps) && task.steps.length === 2 ? task.steps.map(Number) : [0, 5]; return Array.from({length:b - a + 1}, (_, i) => a + i); };
export const playbookOf = (env, task) => { const pb = env.playbooks?.[task.playbook]; if (!pb) throw new Error(`environment.json 里没有打法 ${task.playbook}（有：${Object.keys(env.playbooks || {}).filter(k => k !== 'note').join('、')}）`); return pb; };

/** 这次挂哪些工具服务、每个服务开放哪些工具。 */
export function toolsForTask(env, task) {
  const pb = playbookOf(env, task), steps = stepRange(task), paid = task.paid !== false, existing = Boolean(task.existingProject);
  const names = new Set(pb.alwaysTools || []);
  for (const no of steps) {
    const st = pb.steps[String(no)] || {};
    for (const t of st.tools || []) names.add(t);
    if (paid) for (const t of st.paidTools || []) names.add(t);
    for (const t of (existing ? st.existingProjectTools : st.newProjectTools) || []) names.add(t);
  }
  // v3.0：导演一直挂 subagents（统一等待 wait 在这里）；这次没有子 Agent 时只开放 wait
  names.add('subagents');
  const expose = subagentsForTask(env, task).length ? {} : {subagents:['wait']};
  for (const [tool, rule] of Object.entries(pb.narrow || {})) if (names.has(tool) && !(rule.fullFromSteps || []).some(no => steps.includes(no))) expose[tool] = rule.otherwise;
  // 收窄后一个工具都不剩的服务不挂（v3.0：比如没跑脚本、分镜时 shots 不挂，切镜改由 workspace.read 读）
  return {names:[...names].filter(n => env.tools[n]?.enabled && !(Array.isArray(expose[n]) && !expose[n].length)), expose, steps};
}
/** 这次开放哪些子 Agent：跑到的步骤登记了的，加上任务单 review 打开时的审片。 */
export function subagentsForTask(env, task) {
  if (!task.playbook || !env.playbooks?.[task.playbook]) return Object.keys(env.subagents || {}).filter(k => k !== 'note');
  const pb = env.playbooks[task.playbook], out = new Set();
  for (const no of stepRange(task)) for (const a of pb.steps[String(no)]?.subagents || []) out.add(a);
  if (task.review !== false && pb.reviewer) out.add(pb.reviewer);
  // 子 Agent 登记了 taskSwitch 的，任务单里那个开关写 false 就不开放（比如 scriptWriter: false → 脚本回到导演自己写）
  return [...out].filter(a => !(env.subagents?.[a]?.taskSwitch && task[env.subagents[a].taskSwitch] === false));
}
