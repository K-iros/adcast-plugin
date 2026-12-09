// v3.2 跨行业：教育、美妆、日化、App、门店五套假数据，同一批断言每个行业都要过——产品资料读得出、没有素材库照实说、
// 资料里的人名不误报而陌生人名会标、行业常见数字都转成念法、脚本试算能跑且回配音念法。都是编的中性数据，不调模型、不花钱。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {ROOT} from './fixtures/neutral-case.mjs';
import {INDUSTRIES, industryCase} from './fixtures/industries.mjs';
import {spokenWith} from '../tools/lib/spoken.mjs';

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
function setup(name) {
  const c = industryCase(name), run = path.join(c.dir, 'run');
  fs.mkdirSync(path.join(run, 'state'), {recursive:true});
  fs.writeFileSync(path.join(run, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', caseId:c.caseId, product:c.productId, steps:[1, 1], targetSeconds:20}}));
  return {c, env:c.env(run, {AGENT_NAME:'导演'})};
}

for (const name of Object.keys(INDUSTRIES)) {
  test(`${name}：产品资料、人名核对、念法、脚本试算`, async () => {
    const {c, env} = setup(name), ind = INDUSTRIES[name];
    try {
      const suffix = ind.title.slice(2), stranger = `陈东${suffix}`;
      const [brief, known, unknown] = await calls('tools/product.mjs', env, [['get_brief', {}], ['check_text', {text:ind.sample}], ['check_text', {text:`${stranger}也这么说。`}]]);
      const b = JSON.parse(brief);
      assert.equal(b.facts.length, ind.facts.length);
      assert.match(JSON.stringify(b.客户素材), /这次没有客户素材库/u, '没挂素材库照实说');
      assert.deepEqual(JSON.parse(known).资料外的人名, [], `资料里的人不误报：${known}`);
      assert.deepEqual(JSON.parse(unknown).资料外的人名, ['陈东'], `陌生人名要标：${unknown}`);
      // 整句念（时间要有语境；单字母单位按这个行业产品资料里写过的转）
      const units = new Set([...ind.facts.join('\n').matchAll(/\d[ \t]?([gLlmh])(?![A-Za-z²])/gu)].map(m => m[1])), said = spokenWith(ind.sample, [], units);
      assert.doesNotMatch(said, /\d/u, `${ind.sample} 要整句转成念法：${said}`);
      const [dry] = await calls('tools/shots.mjs', env, [['set_script', {dry_run:true, paragraphs:[ind.sample]}]]);
      const d = JSON.parse(dry);
      assert.equal(d.试算, '没存、没配音');
      assert.ok(d.配音念法?.[0]?.念法 && !/\d/u.test(d.配音念法[0].念法), `配音念法不带阿拉伯数字：${JSON.stringify(d.配音念法)}`);
    } finally { c.cleanup(); }
  });
}
