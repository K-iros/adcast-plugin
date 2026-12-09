// v3.0.5：20261125-1201 测试片开工就出的三个问题。中性假数据，不连网络、不调模型。
//   1. 导演派的子 Agent 开工自检报看不到 wait_job：代理把自己的设置（统一等待 AGY_PROXY_WAIT=0 等）传给了工具进程，子 Agent 的 agy 和代理跟着继承。
//   2. workspace.read（what=numbers）的 paragraphs 和 outline 的同名不同义，家族只显示了一种写法，导演照着传了段号。
//   3. 资料地图在会话工作目录外，agy 读之前来要权限，适配器一律拒，导演开工 40 秒就交了“环境权限限制”。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {acpServers, permissionOk, toolInventory} from '../brains/antigravity.mjs';
import {family} from '../tools/lib/family.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = tag => fs.mkdtempSync(path.join(os.tmpdir(), `film-agent-v305-${tag}-`));
function server(dir, name, tools) {
  const file = path.join(dir, `srv-${name}.mjs`);
  fs.writeFileSync(file, `import readline from 'node:readline';
const tools = ${JSON.stringify(tools)};
readline.createInterface({input:process.stdin}).on('line', l => { const r = JSON.parse(l); if (r.id !== undefined) process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:r.id, result:r.method === 'tools/list' ? {tools} : {}}) + '\\n'); });`);
  return {name, command:process.execPath, args:[file], env:{}};
}

test('代理不把自己的设置传给工具进程：工具（比如 subagents 服务）看不到 AGY_PROXY_WAIT、AGY_COMPACT_*，别的环境照传', async () => {
  const dir = tmp('env'), file = path.join(dir, 'echo-env.mjs');
  fs.writeFileSync(file, `import readline from 'node:readline';
readline.createInterface({input:process.stdin}).on('line', l => { const r = JSON.parse(l); if (r.id !== undefined) process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:r.id, result:{tools:[{name:'env', description:JSON.stringify({wait:process.env.AGY_PROXY_WAIT ?? null, above:process.env.AGY_COMPACT_ABOVE ?? null, only:process.env.AGY_COMPACT_TOOLS ?? null, mine:process.env.FILM_AGENT_TEST_VAR ?? null}), inputSchema:{type:'object'}}]}}) + '\\n'); });`);
  const p = spawn(process.execPath, [path.join(ROOT, 'brains/agy-mcp-proxy.mjs'), process.execPath, file], {env:{...process.env, AGY_PROXY_WAIT:'0', AGY_COMPACT_ABOVE:'1000000000', AGY_COMPACT_TOOLS:'x', AGY_PROXY_SERVER:'subagents', FILM_AGENT_TEST_VAR:'照传'}});
  const reply = await new Promise(resolve => { let buf = ''; p.stdout.on('data', d => { buf += d; const l = buf.split('\n').find(x => x.includes('"id":1')); if (l) resolve(JSON.parse(l)); }); p.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:1, method:'tools/list', params:{}})}\n`); });
  p.kill();
  const seen = JSON.parse(reply.result.tools.find(t => t.name === 'env').description);
  assert.deepEqual(seen, {wait:null, above:null, only:null, mine:'照传'});
  fs.rmSync(dir, {recursive:true, force:true});
});

test('登记 agy 服务时统一等待写明 0 或 1（不靠继承）：有 subagents.wait 的会话是 0，子 Agent 会话是 1', () => {
  const dir = tmp('acp');
  const envOf = servers => Object.fromEntries(acpServers(servers, dir)[0].env.map(e => [e.name, e.value]));
  assert.equal(envOf([server(dir, 'workspace', []), {...server(dir, 'subagents', []), expose:['start', 'wait']}]).AGY_PROXY_WAIT, '0');
  assert.equal(envOf([server(dir, 'workspace', []), server(dir, 'shots', [])]).AGY_PROXY_WAIT, '1');
  fs.rmSync(dir, {recursive:true, force:true});
});

test('agy 来要权限：登记的 MCP 工具批；read_file / list_dir 照关口批资料地图、本片文档、步骤 skill，别处拒；终端拒', () => {
  const dir = tmp('perm'), film = path.join(dir, 'film'), cfg = {servers:['workspace'], readable:[path.join(dir, 'skills'), path.join(film, '资料'), path.join(film, 'state', 'docs')], images:[]};
  assert.equal(permissionOk({name:'mcp_workspace_read'}, ['workspace'], cfg), true);
  assert.equal(permissionOk({name:'read_file', args:{Path:path.join(film, '资料', '资料地图.md')}}, ['workspace'], cfg), true);
  assert.equal(permissionOk({name:'read_file', rawInput:{Path:path.join(film, 'state', 'docs', 'outline.md')}}, ['workspace'], cfg), true, '只给 rawInput 也认');
  assert.equal(permissionOk({name:'list_dir', args:{DirectoryPath:path.join(film, '资料')}}, ['workspace'], cfg), true);
  assert.equal(permissionOk({name:'read_file', args:{Path:path.join(film, 'state', 'shots.json')}}, ['workspace'], cfg), false, '资料地图、文档以外的不批');
  assert.equal(permissionOk({name:'read_file', args:{Path:'/etc/hosts'}}, ['workspace'], cfg), false);
  assert.equal(permissionOk({name:'run_command', args:{CommandLine:'ls'}}, ['workspace'], cfg), false);
  assert.equal(permissionOk({name:'read_file', args:{Path:path.join(film, '资料', 'a.md')}}, ['workspace'], null), false, '读不到关口设置就不批');
  fs.rmSync(dir, {recursive:true, force:true});
});

test('家族：同名参数样子不一样（类型、结构）建家族时就报错，要用 rename 分开叫；只是说明不一样不算', async () => {
  const local = [
    {name:'a', description:'甲', inputSchema:{type:'object', properties:{items:{type:'array', items:{type:'integer'}, description:'段号'}}}, run:async x => x},
    {name:'b', description:'乙', inputSchema:{type:'object', properties:{items:{type:'array', items:{type:'object', properties:{no:{type:'integer'}}}}}}, run:async x => x},
    {name:'c', description:'丙', inputSchema:{type:'object', properties:{items:{type:'array', items:{type:'integer'}, description:'另一种说法'}}}, run:async x => x},
  ];
  await assert.rejects(family({name:'f', intro:'测试', local, routes:{a:{service:'self', tool:'a', say:'甲'}, b:{service:'self', tool:'b', say:'乙'}}}), /同名参数样子不一样[\s\S]*items/u);
  const ok = await family({name:'f', intro:'测试', local, routes:{a:{service:'self', tool:'a', say:'甲'}, c:{service:'self', tool:'c', say:'丙'}, b:{service:'self', tool:'b', say:'乙', rename:{item_plan:'items'}}}});
  assert.deepEqual(Object.keys(ok.inputSchema.properties).sort(), ['item_plan', 'items', 'what']);
  assert.deepEqual(await ok.run({what:'b', item_plan:[{no:1}]}), {items:[{no:1}]}, '家族的 item_plan 转成老工具的 items');
});

test('工具清单：完整定义超过 1.6 万 × 0.75 也先只瘦身最大的几个；只瘦身降不到安全线才全部瘦身', () => {
  const dir = tmp('inv');
  const big = (name, n) => ({name, description:`${name}：存东西。${'甲'.repeat(n)}`, inputSchema:{type:'object', properties:{items:{type:'array', description:'乙'.repeat(40), items:{type:'object', properties:{kind:{type:'string', enum:['甲', '乙']}}}}}}});
  const inv = toolInventory([server(dir, 'workspace', [big('a', 4500), big('b', 4000), big('c', 3800), {name:'read', description:'读', inputSchema:{type:'object'}}])], {preferFull:true});
  assert.ok(inv.fullTotal > 12000, String(inv.fullTotal));
  assert.equal(inv.compact, false); assert.ok(inv.compactOnly?.workspace?.length >= 1); assert.ok(inv.total <= 7200, String(inv.total));
  const many = Array.from({length:230}, (_, i) => ({name:`t${i}`, description:'这是一个用来把工具表撑大的测试工具，说明写得长一点'.repeat(2), inputSchema:{type:'object'}}));
  assert.equal(toolInventory([server(dir, 'workspace', many)], {preferFull:true}).compact, true, '都是小工具、瘦身降不下来：全部瘦身');
  fs.rmSync(dir, {recursive:true, force:true});
});

test('workspace.read：numbers 的每段对应用 paragraph_plan（对象），outline 的 paragraphs 是段号', async () => {
  const dir = tmp('ws'); fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', steps:[0, 5]}}));
  process.env.AGENT_ENV_FILE ||= path.join(ROOT, 'environment.json'); process.env.AGENT_RUN_DIR = dir; process.env.AGENT_FILM_DIR = dir;
  const {toolsOf} = await import('../tools/lib/mcp.mjs');
  const read = (await toolsOf('workspace')).find(t => t.name === 'read');
  assert.equal(read.inputSchema.properties.paragraphs.items.type, 'integer');
  assert.equal(read.inputSchema.properties.paragraph_plan.items.type, 'object');
  assert.deepEqual(read.inputSchema.properties.paragraph_plan.items.required, ['no', 'caseParagraphs']);
  assert.match(read.inputSchema.properties.paragraph_plan.description, /numbers/u);
  fs.rmSync(dir, {recursive:true, force:true});
});
