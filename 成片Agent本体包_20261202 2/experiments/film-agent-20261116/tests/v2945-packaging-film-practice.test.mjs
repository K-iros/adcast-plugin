// 单测（v2.9.45，用户 11/24 定）：梗图为主的案例按图文配合方式找不到同类镜头时，包装映射可以引用“全片包装做法”；找得到同类镜头时照旧要引用镜头。
// case_packaging_refs 一镜都找不到时记一笔，set_packaging 只在这种配合方式确实找不到时认“全片包装做法”。中性假数据，不调模型、不花钱。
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
  const c = neutralCase({tag:'film-practice', labels:{s001:{visualRole:'packaging', mode:'card', texts:[{text:'大字', use:'conclusion', beat:'peak'}]}}});
  const refs = path.join(c.dir, 'packaging-refs');
  write(path.join(refs, 'taxonomy.json'), {layers:{textPictureMode:{values:[{id:'card', label:'纯字卡'}, {id:'character', label:'人物演字点题'}]}, visualRole:{values:[{id:'packaging', label:'字为主'}, {id:'visual', label:'画面为主'}]},
    textUse:{values:[{id:'conclusion', label:'结论'}]}, priority:{values:[{id:'peak', label:'重拍'}]}}});
  write(path.join(refs, 'work', 'features.json'), [{id:'s001', paragraph:'p01', start:0, seconds:2, hasText:true, mode:'card', visualRole:'packaging', uses:['conclusion']}]);
  const run = path.join(c.dir, 'run');
  write(path.join(run, 'task.json'), {task:{playbook:'case-0to1', caseId:c.caseId, product:c.productId, steps:[4, 4]}});
  fs.mkdirSync(path.join(run, 'state'), {recursive:true});
  return {c, run, env:c.env(run, {AGENT_NAME:'packaging-artist#01'})};
}
const pack = (mode, caseShot) => ['set_packaging', {shot_id:'shot_001', texts:[], mapping:{visual_role:'visual', mode, case_shot:caseShot, learned:'照全片做法：只放贴纸不上字'}}];

test('找不到同类镜头前写“全片包装做法”不认；case_packaging_refs 一镜都找不到后，这种配合方式就认；找得到同类镜头的配合方式照旧要引用镜头', async () => {
  const {c, run, env} = setup();
  try {
    const [before] = await calls('tools/packaging.mjs', env, [pack('character', '全片包装做法')]);
    assert.match(before, /「全片包装做法」只在 case\.read（what=packaging_refs） 按这种配合方式（人物演字点题）一镜都找不到时用/u, before);
    const [miss, hit] = await calls('tools/case.mjs', env, [['case_packaging_refs', {mode:'character'}], ['case_packaging_refs', {mode:'card'}]]);
    assert.match(miss, /"同类镜头": \[\]/u, miss);
    assert.match(miss, /mapping\.case_shot 写「全片包装做法」/u);
    assert.match(hit, /"镜": "s001"/u, hit);
    const misses = fs.readFileSync(path.join(run, 'state', 'packaging-refs-misses.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.deepEqual(misses.map(x => x.mode), ['character'], '只记找不到的那种');
    const [after, cardFilm, cardShot] = await calls('tools/packaging.mjs', env, [pack('character', '全片包装做法'), pack('card', '全片包装做法'), pack('card', 's001')]);
    assert.doesNotMatch(after, /包装映射没写齐/u, `找不到同类镜头后认“全片包装做法”：${after}`);
    assert.match(after, /没有镜头 shot_001/u, `过了映射这关，停在下一步（假运行没切镜，没有镜头）：${after}`);
    assert.match(cardFilm, /「全片包装做法」只在 case\.read（what=packaging_refs） 按这种配合方式（纯字卡）一镜都找不到时用/u, '找得到同类镜头的配合方式照旧要引用镜头');
    assert.doesNotMatch(cardShot, /包装映射没写齐/u, `引用看过的镜头照旧能过：${cardShot}`);
    assert.match(cardShot, /没有镜头 shot_001/u, cardShot);
  } finally { c.cleanup(); }
});
