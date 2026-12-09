// v3.2：写手给的念法对照（set_script 的 readings）——少见写法代码不猜，写手给念法，代码照用；试算回每段念法；写法在稿子里找不到就不存；
// 稿子没变、只改了念法，配音也算过期要重配。中性假数据，不调模型、不花钱、不配音。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {neutralCase, ROOT} from './fixtures/neutral-case.mjs';

const write = (file, value) => { fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, JSON.stringify(value)); };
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
  const c = neutralCase({tag:'v32-readings'}), run = path.join(c.dir, 'run');
  write(path.join(run, 'task.json'), {task:{playbook:'case-0to1', caseId:c.caseId, product:c.productId, steps:[1, 1], targetSeconds:10}});
  return {c, run, env:c.env(run, {AGENT_NAME:'导演'})};
}

test('试算：写手给的念法照用（型号这类代码不猜的写法），回每段配音念法；常见单位代码自己念', async () => {
  const {c, env} = setup();
  try {
    const [r] = await calls('tools/shots.mjs', env, [['set_script', {dry_run:true, paragraphs:['新款X5L一共40ml，两瓶装。'], readings:[{display:'X5L', spoken:'叉五艾尔'}]}]]);
    const v = JSON.parse(r);
    assert.equal(v.配音念法[0].念法, '新款叉五艾尔一共四十毫升，两瓶装。', r);
    assert.equal(v.存稿会退回的问题, '没有');
  } finally { c.cleanup(); }
});

test('写法在稿子里找不到：不挡存稿（11/26），那一对丢掉、提示一句，脚本照存', async () => {
  const {c, run, env} = setup();
  try {
    const [dry] = await calls('tools/shots.mjs', env, [['set_script', {dry_run:true, paragraphs:['甲乙丙丁。'], readings:[{display:'X5L', spoken:'叉五艾尔'}]}]]);
    assert.match(dry, /readings 里的「X5L」稿子里找不到，这一对没用上/u, dry);
    assert.match(dry, /"存稿会退回的问题": "没有"/u, dry);
    const [saved] = await calls('tools/shots.mjs', {...env, AGENT_NAME:'script-writer#1'}, [['set_script', {paragraphs:['甲乙丙丁。'], facts:[[]], readings:[{display:'X5L', spoken:'叉五艾尔'}, {display:'丙丁', spoken:'丙丁丁'}]}]]);
    const st = JSON.parse(fs.readFileSync(path.join(run, 'state', 'script.json'), 'utf8'));
    assert.deepEqual(st.paragraphs, ['甲乙丙丁。'], saved);
    assert.deepEqual(st.readings, [{display:'丙丁', spoken:'丙丁丁'}], '找得到的那对存下，找不到的丢掉');
    assert.match(saved, /X5L」稿子里找不到/u);
  } finally { c.cleanup(); }
});

test('配音过期判断：稿子没变、只改了念法，也算对不上要重配；念法一样就对得上', () => {
  const {c, run} = setup();
  try {
    const st = path.join(run, 'state');
    write(path.join(st, 'script.json'), {paragraphs:['新款X5L上市。'], readings:[{display:'X5L', spoken:'叉五艾尔'}]});
    write(path.join(st, 'voice.json'), {scriptParagraphs:['新款X5L上市。'], readings:[{display:'X5L', spoken:'叉五艾尔'}], paragraphs:['新款叉五艾尔上市。']});
    const diff = () => JSON.parse(spawnSync(process.execPath, ['--input-type=module', '-e', `const {voiceScriptDiff} = await import(${JSON.stringify(path.join(ROOT, 'tools/lib/voice-cache.mjs'))}); console.log(JSON.stringify(voiceScriptDiff()));`], {cwd:ROOT, encoding:'utf8', env:c.env(run)}).stdout.trim().split('\n').at(-1));
    assert.equal(diff(), null);
    write(path.join(st, 'script.json'), {paragraphs:['新款X5L上市。'], readings:[{display:'X5L', spoken:'艾克斯五艾尔'}]});
    assert.match(diff()?.说明 || '', /念法（readings）改了/u);
    write(path.join(st, 'script.json'), {paragraphs:['新款X5L上市。']});
    write(path.join(st, 'voice.json'), {scriptParagraphs:['新款X5L上市。'], paragraphs:['新款X5L上市。']});
    assert.equal(diff(), null, '旧记录没有 readings、脚本也没给：照旧对得上');
  } finally { c.cleanup(); }
});
