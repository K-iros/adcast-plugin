// v3.0.2：整套完整给但合计超过安全线（FULL_SAFE，默认 7200，v3.2 前是 7000）时，只瘦身最大的几个工具（一句话说明 + 完整参数结构，用法由 tool_help 交回）。
// 起因：agy 按会话总量把最大的工具整个丢掉、模型看不见（导演 19 个工具约 11.9k 时丢最大的 3 个）。中性假工具，不连网络。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {toolInventory, acpServers} from '../brains/antigravity.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = tag => fs.mkdtempSync(path.join(os.tmpdir(), `film-agent-selective-${tag}-`));
function server(dir, name, tools) {
  const file = path.join(dir, `srv-${name}.mjs`);
  fs.writeFileSync(file, `import readline from 'node:readline';
const tools = ${JSON.stringify(tools)};
readline.createInterface({input:process.stdin}).on('line', l => { const r = JSON.parse(l); if (r.id !== undefined) process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:r.id, result:r.method === 'tools/list' ? {tools} : {}}) + '\\n'); });`);
  return {name, command:process.execPath, args:[file], env:{}};
}
// 说明是中文的大工具：说明 n 个字，参数里也带说明（瘦身后参数结构要照留、说明去掉）
const big = (name, n) => ({name, description:`${name}：存一份东西。${'甲'.repeat(n)}`, inputSchema:{type:'object', properties:{items:{type:'array', description:'乙'.repeat(40), items:{type:'object', properties:{kind:{type:'string', enum:['甲', '乙'], description:'丙'.repeat(20)}}, required:['kind']}}}, required:['items']}});
const small = name => ({name, description:'小工具', inputSchema:{type:'object'}});

test('合计超过安全线：从最大的开始瘦身，降到线内就停；小工具和没瘦身的服务不动、不加 tool_help', () => {
  const dir = tmp('plan');
  const inv = toolInventory([server(dir, 'workspace', [big('save_a', 3500), big('save_b', 3000), small('read')]), server(dir, 'packaging', [big('save_c', 2500), small('stickers')])], {preferFull:true});
  assert.equal(inv.compact, false, '整套还在完整给的线内（不是全部瘦身）');
  assert.ok(inv.fullTotal > 7200 && inv.fullTotal <= 12000, String(inv.fullTotal));
  assert.deepEqual(inv.compactOnly, {workspace:['save_a']}, '只瘦身最大的一个就降到线内了');
  assert.ok(inv.total <= 7200 && inv.total < inv.fullTotal, String(inv.total));
  assert.ok(inv.names.includes('mcp_workspace_tool_help') && !inv.names.includes('mcp_packaging_tool_help'));
  assert.ok(inv.names.includes('mcp_workspace_save_a') && inv.names.includes('mcp_packaging_save_c'), '瘦身不是丢掉：工具都还在');
  fs.rmSync(dir, {recursive:true, force:true});
});

test('合计在安全线内：整套完整给，不瘦身（子 Agent 的工具表都在这种情况）', () => {
  const dir = tmp('under');
  const inv = toolInventory([server(dir, 'workspace', [big('save_a', 2000), small('read')])], {preferFull:true});
  assert.equal(inv.compact, false); assert.equal(inv.compactOnly, null); assert.equal(inv.total, inv.fullTotal);
  assert.ok(!inv.names.includes('mcp_workspace_tool_help'));
  fs.rmSync(dir, {recursive:true, force:true});
});

test('登记 agy 的服务：只给要瘦身的服务传 AGY_COMPACT_TOOLS；全部瘦身的老做法不传', () => {
  const dir = tmp('acp'), servers = [server(dir, 'workspace', [small('x')]), server(dir, 'packaging', [small('y')])];
  const envOf = (o, i) => Object.fromEntries(acpServers(servers, dir, o)[i].env.map(e => [e.name, e.value]));
  assert.equal(envOf({compact:false, compactOnly:{workspace:['save_a', 'save_b']}}, 0).AGY_COMPACT_TOOLS, 'save_a,save_b');
  assert.equal(envOf({compact:false, compactOnly:{workspace:['save_a']}}, 1).AGY_COMPACT_TOOLS, undefined);
  assert.equal(envOf({compact:true, compactOnly:{workspace:['save_a']}}, 0).AGY_COMPACT_TOOLS, undefined);
  fs.rmSync(dir, {recursive:true, force:true});
});

test('代理按 AGY_COMPACT_TOOLS 只瘦身点名的（不看大小），没点名的大工具照样完整；tool_help 交回完整定义', async () => {
  const dir = tmp('proxy'), a = big('save_a', 3000), b = big('save_b', 3000), srv = server(dir, 'workspace', [a, b, small('read')]);
  const p = spawn(process.execPath, [path.join(ROOT, 'brains/agy-mcp-proxy.mjs'), srv.command, ...srv.args], {env:{...process.env, AGY_PROXY_SERVER:'workspace', AGY_COMPACT_ABOVE:'1000000000', AGY_COMPACT_TOOLS:'save_a', AGY_PROXY_WAIT:'0'}});
  const waiters = new Map(); let buf = '';
  p.stdout.on('data', d => { buf += d; const lines = buf.split('\n'); buf = lines.pop(); for (const l of lines) { const m = JSON.parse(l); waiters.get(m.id)?.(m); } });
  const ask = (id, method, params) => new Promise(resolve => { waiters.set(id, resolve); p.stdin.write(JSON.stringify({jsonrpc:'2.0', id, method, params}) + '\n'); });
  const tools = (await ask(1, 'tools/list', {})).result.tools;
  assert.deepEqual(tools.map(t => t.name), ['save_a', 'save_b', 'read', 'tool_help']);
  assert.match(tools[0].description, /^save_a：存一份东西。（完整说明和每个参数怎么填：先调 tool_help，name 填 save_a）$/u);
  assert.equal(tools[0].inputSchema.properties.items.description, undefined, '参数说明去掉');
  assert.deepEqual(tools[0].inputSchema.properties.items.items.properties.kind.enum, ['甲', '乙'], '参数结构、枚举照留');
  assert.deepEqual(tools[0].inputSchema.required, ['items']);
  assert.deepEqual(tools[1], b, '没点名的大工具完整给');
  const help = await ask(2, 'tools/call', {name:'tool_help', arguments:{name:'save_a'}});
  assert.deepEqual(JSON.parse(help.result.content[0].text), a);
  p.kill(); fs.rmSync(dir, {recursive:true, force:true});
});
