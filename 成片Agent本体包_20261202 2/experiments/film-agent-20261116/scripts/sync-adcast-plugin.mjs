// 把 ad-cast 插件包里的 skills/adcast-*/SKILL.md 同步到探索版本体 plugins/adcast/。
// 默认源：D:/Work/bilibili/ad-casting-agent/skills；可用 ADCAST_SKILLS 覆盖。
// 用法：node scripts/sync-adcast-plugin.mjs
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const source = process.env.ADCAST_SKILLS || 'D:/Work/bilibili/ad-casting-agent/skills';
const dest = path.join(root, 'plugins', 'adcast');
fs.mkdirSync(dest, {recursive:true});

const names = fs.existsSync(source)
  ? fs.readdirSync(source, {withFileTypes:true})
    .filter(entry => entry.isDirectory() && entry.name.startsWith('adcast-'))
    .map(entry => entry.name)
    .filter(name => fs.existsSync(path.join(source, name, 'SKILL.md')))
  : [];

for (const name of names) {
  fs.cpSync(path.join(source, name), path.join(dest, name), {recursive:true, force:true});
}

fs.writeFileSync(path.join(dest, 'README.md'), [
  '# adcast 插件 skill（本地副本）',
  '',
  '探索版直接读取这个目录下的 `*/SKILL.md`；`environment.json` 的 `plugins.adcast.root` 指向 `plugins/adcast`。',
  '',
  `源：\`${source}\``,
  '',
  '重新同步：',
  '',
  '```powershell',
  'node scripts/sync-adcast-plugin.mjs',
  '```',
  '',
  '注意：导演没有 shell，skill 正文里的 CLI 命令只作说明；实际执行走 `tools/adcast.mjs` 的 MCP 工具（`adcast_*`）。',
  '',
].join('\n'));

console.log(`synced ${names.length} adcast skills to ${dest}`);
