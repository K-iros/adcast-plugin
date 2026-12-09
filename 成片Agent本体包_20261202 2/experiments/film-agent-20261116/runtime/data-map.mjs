// 资料地图（v3.0）：开工时代码把只要读一遍的小资料整理成文件，放进本片 资料/，Agent 用 agy 自带的读文件直接读（关口只放行这个目录、只读）。
// 原来这些各是一个只读工具（product 的 get_brief、means 的 list_means、packaging 的 packaging_guide、voice 的 voice_options、subagents 的 list_subagents），内容一样，只是换成读文件。
// 大而杂、要挑重点、要算或要拼图的照旧走工具（案例走 case.read，本片状态走 workspace.read）。
//   AGENT_ENV_FILE=… AGENT_RUN_DIR=… AGENT_FILM_DIR=… node runtime/data-map.mjs      （编排器开工和续跑时各跑一次）
import fs from 'node:fs';
import path from 'node:path';
import {callTool} from '../tools/lib/mcp.mjs';

const film = process.env.AGENT_FILM_DIR || process.env.AGENT_RUN_DIR;
if (!film) { console.error('要 AGENT_FILM_DIR'); process.exit(1); }
const dir = path.join(film, '资料');
fs.mkdirSync(dir, {recursive:true});
const ITEMS = [
  ['产品资料.md', 'product', 'get_brief', '产品资料：事实清单（F 编号）、受众说法、表达规矩、素材说明、私有外观清单（外观素材：哪几件有参考图）'],
  ['表现手段.md', 'means', 'list_means', '能用的画面和包装手段：各自能做什么、不能做什么'],
  ['包装说明.md', 'packaging', 'packaging_guide', '包装能用的标签、样式表、坐标规则、读速'],
  ['配音音色.md', 'voice', 'voice_options', '能用的配音音色（换音色时看）'],
  ['子Agent.md', 'subagents', 'list_subagents', '这次能派的子 Agent：做什么、什么时候用、开工带什么、交回什么'],
];
const text = v => (typeof v === 'string' ? v : v?.text ? v.text : JSON.stringify(v, null, 1));
const made = [];
for (const [file, service, tool, what] of ITEMS) {
  try { fs.writeFileSync(path.join(dir, file), `# ${what}\n\n${text(await callTool(service, tool, {}))}\n`); made.push([file, what]); }
  catch (error) { fs.writeFileSync(path.join(dir, file), `# ${what}\n\n（这次没整理出来：${error.message}）\n`); made.push([file, `${what}（这次没整理出来）`]); }
}
const map = ['# 资料地图', '', '只要读一遍的小资料，代码开工时整理好了，用读文件直接读（只读）：', '', ...made.map(([f, w]) => `- \`${path.join(dir, f)}\`：${w}`),
  `- \`${path.join(film, 'state', 'docs')}\`：本片存过的文档（workspace.save_doc 存的、包装策略等），按文件名读`, '',
  '案例的拆解、截图、原片和数走 case.read；本片的总纲、分镜、切镜、配音、额度、预算、交付自查走 workspace.read。'].join('\n');
fs.writeFileSync(path.join(dir, '资料地图.md'), `${map}\n`);
console.log(`资料地图：${made.length} 份，在 ${dir}`);
process.exit(0);
