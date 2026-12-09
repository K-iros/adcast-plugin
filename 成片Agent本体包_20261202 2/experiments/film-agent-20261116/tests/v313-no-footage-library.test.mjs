// v3.1.3：产品资料没挂客户素材库（没有 customerFootage）时，找素材的工具直接说“这次没有客户素材库”，不报代码错误；
// 手段清单、产品资料也照实说没有；纯色底照常能用。中性假数据（假案例、假产品），不调模型、不花钱。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {neutralCase, ROOT} from './fixtures/neutral-case.mjs';

const write = (file, value) => { fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, JSON.stringify(value)); };
/** 起一个工具服务，按顺序调几个工具，返回每次的文字结果。 */
function calls(file, env, list) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, file)], {cwd:ROOT, env, stdio:['pipe', 'pipe', 'inherit']});
    let buf = '', i = 0; const out = [];
    const next = () => { if (i >= list.length) { child.kill(); resolve(out); return; } const [name, args] = list[i]; i += 1; child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:i + 1, method:'tools/call', params:{name, arguments:args}})}\n`); };
    child.stdout.on('data', d => { buf += d; const ls = buf.split('\n'); buf = ls.pop();
      for (const l of ls) { const m = JSON.parse(l); if (m.id === 1) next(); else { out.push((m.result?.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n') || JSON.stringify(m.error || m)); next(); } } });
    child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:1, method:'initialize', params:{protocolVersion:'2025-06-18'}})}\n`);
  });
}
function setup() {
  const c = neutralCase({tag:'v313-nolib'}), run = path.join(c.dir, 'run');
  assert.equal(JSON.parse(fs.readFileSync(path.join(c.dir, 'product.json'), 'utf8')).customerFootage, undefined, '假产品没挂素材库');
  write(path.join(run, 'task.json'), {task:{playbook:'case-0to1', caseId:c.caseId, product:c.productId, steps:[0, 5]}});
  write(path.join(run, 'state', 'shots.json'), {fps:30, shots:[{id:'shot_001', paragraph:1, text:'甲乙丙', startFrame:0, endFrame:60, frames:60, seconds:2}]});
  return {c, env:c.env(run, {AGENT_NAME:'导演'})};
}

test('没挂素材库：分组、列表、搜索都说“这次没有客户素材库”，看素材、用素材报同一句，不是代码错误', async () => {
  const {c, env} = setup();
  try {
    const [groups, list, search, view, use] = await calls('tools/footage.mjs', env, [['footage_groups', {}], ['list_footage', {}], ['search_footage', {query:'产品 特写'}],
      ['view_footage', {clip_id:'x1'}], ['use_footage', {shot_id:'shot_001', clip_id:'x1', why:'试'}]]);
    for (const r of [groups, list, search, view, use]) {
      assert.match(r, /这次没有客户素材库（产品资料里没挂素材库），没有素材可找/u, r);
      assert.doesNotMatch(r, /Cannot read|undefined|TypeError/u, r);
    }
  } finally { c.cleanup(); }
});

test('没挂素材库：纯色底照常能用；手段清单和产品资料照实说没有客户素材库', async () => {
  const {c, env} = setup();
  try {
    const [color] = await calls('tools/footage.mjs', env, [['use_color', {shot_id:'shot_001', color:'#000000', why:'照案例'}]]);
    assert.doesNotMatch(color, /没有客户素材库|Cannot read|TypeError/u, color);
    assert.ok(fs.existsSync(path.join(c.dir, 'run', 'state', 'visuals', 'shot_001.json')), `纯色底落上了：${color}`);
    const [means] = await calls('tools/means.mjs', env, [['list_means', {}]]);
    assert.match(means, /这次没有客户素材库（产品资料里没挂）/u);
    assert.doesNotMatch(means, /客户素材库已接/u);
    const [brief] = await calls('tools/product.mjs', env, [['get_brief', {}]]);
    assert.match(brief, /"客户素材": "这次没有客户素材库/u, brief);
  } finally { c.cleanup(); }
});
