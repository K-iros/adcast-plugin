// skill 工具：列出、读这次任务适用的 skill。本地打法 skill + environment.json 里登记的外部插件 skill（如 adcast）。
// 每次读都记一笔（state/skill-reads.jsonl：哪份、在第几步、谁读的、什么时候），报告里能看出读了哪些、什么时候读。
import fs from 'node:fs';
import {serve} from './lib/mcp.mjs';
import {ROOT, task, appendLog, stateFile, env} from './lib/env.mjs';
import {skillsForWithPlugins} from './lib/skills.mjs';

const reads = () => { const f = stateFile('skill-reads.jsonl'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []; };
const mine = () => skillsForWithPlugins(ROOT, task().playbook || 'case-0to1', env());

export const TOOLS = [
  {name:'list_skills', description:'列出这次任务能读的 skill：本地打法/步骤 skill + 外部插件 skill（含可调用的 MCP 工具），以及什么时候读、读过没有。',
    inputSchema:{type:'object', properties:{}},
    run: () => {
      const done = new Set(reads().map(r => r.name));
      return mine().map(s => ({
        name:s.name,
        类型:s.kind === 'playbook' ? '打法入口（开工已装上）' : s.kind === 'plugin' ? '外部插件 skill' : '这个打法的步骤做法',
        插件:s.plugin || null,
        标题:s.title,
        什么时候读:s.when,
        读总纲:s.reads,
        可调用工具:s.tools || [],
        文件:s.file,
        字数:s.chars,
        读过:done.has(s.name),
      }));
    }},
  {name:'read_skill', description:'读一份 skill（这一步的 SOP：读总纲哪些字段、参考案例什么、步骤、对照自评、质量要求、交什么）。外部插件 skill 会附上可调用的 MCP 工具；导演没有 shell，不要执行 skill 里的 CLI 命令。step 写现在在第几步。',
    inputSchema:{type:'object', properties:{name:{type:'string', description:'如 script、storyboard、visuals、packaging、adcast-material-library'}, step:{type:'integer', description:'现在在第几步（0–5）'}, why:{type:'string', description:'可选：为什么现在读'}}, required:['name', 'step']},
    run: ({name, step, why = ''}) => {
      const s = mine().find(x => x.name === name);
      if (!s) throw new Error(`这次任务没有 skill「${name}」，有：${mine().map(x => x.name).join('、')}`);
      appendLog('skill-reads.jsonl', {name, step, why, chars:s.chars, plugin:s.plugin || null, file:s.file, how:'read_skill'});
      const tools = (s.tools || []).length
        ? `\n\n## 可调用的 MCP 工具（探索版）\n\n${s.tools.map(t => `- \`${t}\``).join('\n')}\n\n用对应工具的 \`action\` 参数执行；导演没有 shell，不要执行 skill 正文里的 CLI 命令。`
        : '';
      return `# skill：${s.title}（${s.name}）\n\n${s.body}${tools}`;
    }},
];
serve({name:'skills', tools:TOOLS});
