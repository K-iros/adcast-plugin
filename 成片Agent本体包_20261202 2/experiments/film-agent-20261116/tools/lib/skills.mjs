// skill 按打法一个文件夹：skills/<打法>/SKILL.md 是入口（开工即装进系统说明），同文件夹里其他 .md 是这个打法各步的做法（按需读）。
// 文件头（--- 之间）写 name、title、when、reads（JSON：读总纲哪些字段）。适用哪个打法由文件夹决定。
// 外部插件（v3.3+）：environment.json 的 plugins.<id> 登记 root/skills；探索版只读这些插件包的 skills/*/SKILL.md，
// 用 name/description/tools 暴露给导演；真正的执行仍走插件自己的 MCP 工具（例如 adcast_*）。
import fs from 'node:fs';
import path from 'node:path';

export function parseSkill(file) {
  const text = fs.readFileSync(file, 'utf8');
  const m = text.match(/^---\n([\s\S]*?)\n---\n?/u);
  const head = {};
  if (m) for (const line of m[1].split('\n')) {
    const k = line.match(/^(\w+):\s*(.*)$/u);
    if (!k) continue;
    let value = k[2].trim();
    if (/^[[{]/u.test(value)) { try { value = JSON.parse(value); } catch {} }
    head[k[1]] = value;
  }
  const entry = path.basename(file) === 'SKILL.md';
  return {
    ...head,
    name: head.name || (entry ? path.basename(path.dirname(file)) : path.basename(file, '.md')),
    title: head.title || head.description || head.name || path.basename(path.dirname(file)),
    when: head.when || head.description || '',
    reads: head.reads || [],
    tools: Array.isArray(head.tools) ? head.tools : head.tools ? [head.tools] : [],
    kind: entry ? 'playbook' : 'step',
    file,
    body: m ? text.slice(m[0].length) : text,
    chars: text.length,
  };
}
export const skillDir = (root, playbook) => path.join(root, 'skills', playbook);
/** 这个打法的本地 skill：入口 SKILL.md 在前，其余按文件名。 */
export function skillsFor(root, playbook) {
  const dir = skillDir(root, playbook);
  if (!fs.existsSync(dir)) return [];
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.md')).sort((a, b) => (a === 'SKILL.md' ? -1 : b === 'SKILL.md' ? 1 : a.localeCompare(b)));
  return files.map(f => parseSkill(path.join(dir, f)));
}

/** 一个外部插件包里的 skills/<name>/SKILL.md。 */
export function pluginSkills(pluginRoot, skillsDirName = 'skills') {
  const base = path.isAbsolute(skillsDirName) ? skillsDirName : path.join(pluginRoot, skillsDirName);
  if (!fs.existsSync(base)) return [];
  return fs.readdirSync(base, {withFileTypes:true})
    .filter(entry => entry.isDirectory())
    .map(entry => path.join(base, entry.name, 'SKILL.md'))
    .filter(file => fs.existsSync(file))
    .sort()
    .map(file => {
      const skill = parseSkill(file);
      return {...skill, kind:'plugin', plugin:path.basename(pluginRoot), pluginRoot};
    });
}

/** environment.json 的 plugins 配置里登记的所有外部插件 skill。 */
export function pluginSkillsForEnv(env, root) {
  const out = [];
  for (const [id, plugin] of Object.entries(env?.plugins || {})) {
    if (!plugin || plugin.enabled === false || !plugin.root) continue;
    const pluginRoot = path.isAbsolute(plugin.root) ? plugin.root : path.resolve(root, plugin.root);
    for (const skill of pluginSkills(pluginRoot, plugin.skills || 'skills')) out.push({...skill, plugin:id});
  }
  return out;
}

/** 本地打法 skill + 外部插件 skill（同名本地优先）。 */
export function skillsForWithPlugins(root, playbook, env) {
  const local = skillsFor(root, playbook);
  const names = new Set(local.map(skill => skill.name));
  return [...local, ...pluginSkillsForEnv(env, root).filter(skill => !names.has(skill.name))];
}
