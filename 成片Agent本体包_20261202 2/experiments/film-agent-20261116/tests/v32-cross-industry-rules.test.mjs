// 单测（v3.2 跨行业通用的说明与规则）：
// 1. agy 关口只给装配表登记了 webSearch 的角色（写手）放开自带的网页搜索，每次搜的词记进本片 state/web-searches.jsonl；别的角色、别的自带工具照旧拦。
// 2. 写手用到的公开知识用 workspace.record_knowledge 记，代码写成本片文档「公开知识」（11/26 起不走 record 的 kind，导演的工具定义里不带这几个参数）。
// 3. 发给生成模型的规则：分镜写明脸是重点的照写的拍，没写的照旧“人物不露正脸”（原话不变，11/26 定）；不放例子；给 Agent 看的说明分两类证据、露脸按目的、审片查替身。
// 4. 知识检查：一句话里只有某一个行业的专属词就报，多行业并列不报。中性假数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {decide, searchQuery} from '../brains/agy-gate.mjs';
import {prepareWorkspace, permissionOk, webSearchOn} from '../brains/antigravity.mjs';
import {singleIndustryHits, INDUSTRY_WORDS} from '../scripts/check-knowledge.mjs';
import {neutralCase, ROOT} from './fixtures/neutral-case.mjs';

const env = JSON.parse(fs.readFileSync(path.join(ROOT, 'environment.json'), 'utf8'));
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const tmp = tag => fs.mkdtempSync(path.join(os.tmpdir(), `film-agent-v32-${tag}-`));

test('关口：网页搜索只在配置开了 webSearch 时放行；打开网页、终端、子 Agent 照旧拦', () => {
  const on = {servers:['shots', 'workspace'], webSearch:true}, off = {servers:['shots', 'workspace']};
  assert.deepEqual(decide({toolCall:{name:'search_web', args:{query:'芦荟 成分 作用'}}}, on), {ok:true, search:true});
  const denied = decide({toolCall:{name:'search_web', args:{query:'x'}}}, off);
  assert.equal(denied.ok, false); assert.match(denied.why, /网页搜索这次关了/u);
  for (const name of ['read_url_content', 'open_browser_url', 'run_command', 'write_to_file', 'invoke_subagent']) assert.equal(decide({toolCall:{name, args:{}}}, on).ok, false, name);
  assert.equal(decide({toolCall:{name:'mcp_shots_set_script', args:{}}}, on).ok, true);
  assert.equal(searchQuery({Query:' 氨基酸 表活 原理 '}), '氨基酸 表活 原理');
  assert.equal(searchQuery({other:1}), null);
});

test('关口脚本：放行的搜索把搜的词记进本片 state/web-searches.jsonl；没开的拒、不记', () => {
  const dir = tmp('hook'), log = path.join(dir, 'film', 'state', 'web-searches.jsonl');
  const run = cfg => { const file = path.join(dir, `cfg-${Math.random().toString(36).slice(2)}.json`); fs.writeFileSync(file, JSON.stringify(cfg));
    const r = spawnSync(process.execPath, [path.join(ROOT, 'brains/agy-gate.mjs'), file], {input:JSON.stringify({toolCall:{name:'search_web', args:{query:'维生素C 抗氧化 原理'}}}), encoding:'utf8'});
    return JSON.parse(r.stdout); };
  assert.deepEqual(run({servers:[], webSearch:true, searchLog:log, agent:'script-writer#01', log:path.join(dir, 'gate.jsonl')}), {decision:'allow'});
  const rows = fs.readFileSync(log, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(rows.length, 1); assert.equal(rows[0].query, '维生素C 抗氧化 原理'); assert.equal(rows[0].agent, 'script-writer#01');
  assert.equal(run({servers:[], searchLog:log}).decision, 'deny');
  assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 1, '拒掉的不记');
  fs.rmSync(dir, {recursive:true, force:true});
});

test('装配：只有登记了 webSearch:true 的写手会话开搜索，导演、分镜画师、审片不开；权限请求照同一个判断', () => {
  assert.equal(env.subagents['script-writer'].webSearch, true);
  for (const [name, a] of Object.entries(env.subagents)) if (name !== 'script-writer' && a && typeof a === 'object') assert.ok(!a.webSearch, `${name} 不开搜索`);
  const dir = tmp('ws'), envFile = path.join(dir, 'environment.json'), film = path.join(dir, 'film');
  fs.writeFileSync(envFile, JSON.stringify({subagents:{'script-writer':{webSearch:true}, 'storyboard-artist':{}}}));
  const servers = who => [{name:'workspace', env:{AGENT_NAME:who, AGENT_ENV_FILE:envFile, AGENT_FILM_DIR:film}}];
  assert.equal(webSearchOn(servers('script-writer#01')), true);
  assert.equal(webSearchOn(servers('storyboard-artist#02')), false);
  assert.equal(webSearchOn(servers('导演'), '导演'), false);
  assert.equal(webSearchOn([{name:'workspace', env:{AGENT_NAME:'script-writer#01'}}]), false, '没有装配表就不开');
  const cfgOf = (who, tag) => JSON.parse(fs.readFileSync(prepareWorkspace({workspace:path.join(dir, tag, 'workspace'), runDir:path.join(dir, tag), servers:servers(who)}), 'utf8'));
  const writer = cfgOf('script-writer#01', 'w'), artist = cfgOf('storyboard-artist#02', 'a');
  assert.equal(writer.webSearch, true); assert.equal(writer.searchLog, path.join(film, 'state', 'web-searches.jsonl'));
  assert.ok(!artist.webSearch && !artist.searchLog);
  assert.equal(permissionOk({name:'search_web', args:{query:'x'}}, ['workspace'], writer), true);
  assert.equal(permissionOk({name:'search_web', args:{query:'x'}}, ['workspace'], artist), false);
  assert.equal(permissionOk({name:'read_url_content', args:{}}, ['workspace'], writer), false);
  fs.rmSync(dir, {recursive:true, force:true});
});

function calls(envVars, list) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, 'tools/workspace.mjs')], {cwd:ROOT, env:envVars, stdio:['pipe', 'pipe', 'inherit']});
    let buf = '', i = 0; const out = [];
    const next = () => { if (i >= list.length) { child.kill(); resolve(out); return; } const [name, args] = list[i]; i += 1; child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:i + 1, method:'tools/call', params:{name, arguments:args}})}\n`); };
    child.stdout.on('data', d => { buf += d; const ls = buf.split('\n'); buf = ls.pop();
      for (const l of ls) { const m = JSON.parse(l); if (m.id === 1) next(); else { out.push({error:Boolean(m.result?.isError || m.error), text:(m.result?.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n') || m.error?.message || ''}); next(); } } });
    child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:1, method:'initialize', params:{protocolVersion:'2025-06-18'}})}\n`);
  });
}

test('公开知识笔记：record_knowledge 记进本片文档「公开知识」，同一条再记就换掉；没写出处的记成“没写出处”照存（11/26），空的才报错', async () => {
  const c = neutralCase({tag:'knowledge'}), run = path.join(c.dir, 'run');
  fs.mkdirSync(path.join(run, 'state'), {recursive:true});
  fs.writeFileSync(path.join(run, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', caseId:c.caseId, product:c.productId, steps:[0, 1]}}));
  try {
    const out = await calls(c.env(run, {AGENT_NAME:'script-writer#01'}), [
      ['record_knowledge', {items:[{knowledge:'甲成分能吸住水分', paragraph:2, source:'某百科词条 https://example.org/a'}, {knowledge:'勾股定理：直角三角形两直角边的平方和等于斜边的平方', paragraph:3, source:'常识'}]}],
      ['record_knowledge', {items:[{knowledge:'甲成分能吸住水分', paragraph:4, source:'另一篇综述 https://example.org/b'}]}],
      ['record_knowledge', {items:[{knowledge:'乙成分能锁住水分'}]}],
      ['record_knowledge', {items:[]}],
    ]);
    assert.match(out[0].text, /已记 2 条公开知识/u);
    assert.match(out[1].text, /现有 2 条/u, '同一条知识再记是换掉，不是多一条');
    assert.notEqual(out[2].error, true, out[2].text); assert.equal(out[3].error, true, '空 items 是调用写错，照旧报错');
    const doc = fs.readFileSync(path.join(run, 'state', 'docs', '公开知识.md'), 'utf8');
    assert.match(doc, /第 4 段：甲成分能吸住水分（出处：另一篇综述/u); assert.doesNotMatch(doc, /example\.org\/a/u);
    assert.match(doc, /第 3 段：勾股定理/u); assert.match(doc, /乙成分能锁住水分（出处：没写出处）/u);
    const rows = fs.readFileSync(path.join(run, 'state', 'public-knowledge.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
    assert.equal(rows.length, 3); assert.ok(rows.every(r => r.by === 'script-writer#01'));
  } finally { c.cleanup(); }
});

test('发给生成模型的规则：写明脸是重点的照写的拍，没写的照旧不露正脸（原话）；不举例、不提明星；不画前后对比', () => {
  const pb = env.playbooks['case-0to1'];
  for (const [key, rules] of [['generationRules', pb.generationRules], ['imageRules', pb.imageRules]]) {
    const all = rules.join('\n');
    assert.match(all, /没写的，人物不露正脸：只(拍|画)侧面、侧脸、背面、肩后、下巴或脖子以下、手部或远景，正脸不入(镜|画)/u, `${key} 没写脸是重点的照旧不露正脸（和 v3.1.3.1 原话一样）`);
    assert.doesNotMatch(all, /比如|例如/u, `${key} 不放例子`);
    assert.doesNotMatch(all, /明星/u, `${key} 不提明星字眼`);
    assert.match(all, /看清脸上的哪一处/u); assert.match(all, /前后的对比/u); assert.match(all, /不对应任何具体真人/u);
  }
});

test('给 Agent 看的说明：两类证据、写手查公开知识和念法、画师读笔记、露脸按目的、审片查替身', () => {
  const skill = read('skills/case-0to1/SKILL.md'), sb = read('skills/case-0to1/storyboard.md'), vis = read('skills/case-0to1/visuals.md'), pkg = read('skills/case-0to1/packaging.md');
  const writer = read('roles/subagents/script-writer.md'), reviewer = read('roles/subagents/film-reviewer.md'), script = read('skills/case-0to1/script.md');
  assert.match(skill, /\*\*公开知识\*\*/u); assert.match(skill, /\*\*品牌私有\*\*/u); assert.match(skill, /不能写成“所以本品几分钟见效”/u);
  assert.match(skill, /合规要求/u);
  for (const [name, text] of [['storyboard', sb], ['visuals', vis], ['packaging', pkg]]) assert.match(text, /本片文档「公开知识」[^。]*不自己另查/u, `${name} 读公开知识笔记、不自己查`);
  assert.match(writer, /search_web/u); assert.match(writer, /不搜本品牌、本产品和竞品/u); assert.match(writer, /workspace\.record_knowledge/u);
  assert.match(writer, /readings/u); assert.match(script, /readings 里成对给/u);
  assert.doesNotMatch(writer, /save_doc/u, '写手照旧不开 save_doc');
  assert.doesNotMatch(sb, /这一镜脸是重点，要看清的是___/u, '11/26：不再强制写 note'); assert.match(sb, /提示词写明要看清脸上的哪一处/u); assert.match(sb, /不提明星/u);
  assert.match(reviewer, /冒充本品的数据、证书、效果对比/u); assert.match(reviewer, /替身/u); assert.doesNotMatch(reviewer, /公开知识说得对不对|包装有没有变形/u, '11/26：审片只留两项');
  assert.match(read('tools/shots.mjs'), /是演示内容、痛点展开里的说法就保留；是关于本品的事实性说法（数据、人数、时间、价格、名额这类）就删掉或改成资料里的/u);
});

test('知识检查：一句里只有某一个行业的专属词就报；多行业并列、几个行业共用的词、单个词（代码词表）不报', () => {
  assert.deepEqual(Object.keys(INDUSTRY_WORDS), ['教育', '美妆', '日化', 'App', '门店']);
  const edu = singleIndustryHits('准确的题目、算式写在黑板上，代码逐字核对。');
  assert.equal(edu.length, 1); assert.equal(edu[0].industry, '教育'); assert.deepEqual(edu[0].words.sort(), ['题目', '算式', '黑板'].sort());
  assert.equal(singleIndustryHits('- 讲祛痘时先拍毛孔特写').length, 1, '只有美妆的列表项也报');
  assert.deepEqual(singleIndustryHits('准确的字写在实物上（成分表、瓶身标签、手机屏、黑板这类）。'), [], '多行业并列不报');
  assert.deepEqual(singleIndustryHits('讲述人、讲师、代言人、店员只能用素材'), [], '教育和门店并列不报');
  assert.deepEqual(singleIndustryHits('成分是什么、起什么作用'), [], '成分美妆日化都用，不算单一行业');
  assert.deepEqual(singleIndustryHits('学生'), [], '单个词是代码词表，不是说明');
  assert.equal(singleIndustryHits('第一句只讲画面怎么动。第二句念到成绩时弹出截图。\n第三句讲门店').length, 2, '按句切开分别判');
});
