// v3.0：工具家族合并、统一等待、agy 自带 skill 和读文件、几条确定性工作归代码。测试数据用中性的假文字。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENV = JSON.parse(fs.readFileSync(path.join(ROOT, 'environment.json'), 'utf8'));
const tmp = name => fs.mkdtempSync(path.join(os.tmpdir(), `v30-${name}-`));

test('家族工具：说明由老工具拼出（每种读法一句、参数取老工具的），按 what 分派，日志记老工具名', async () => {
  const {family} = await import('../tools/lib/family.mjs');
  const local = [
    {name:'old_a', description:'甲', inputSchema:{type:'object', properties:{x:{type:'string', description:'甲的参数'}}, required:['x']}, run:args => ({用的:'a', ...args})},
    {name:'old_b', description:'乙', inputSchema:{type:'object', properties:{y:{type:'integer'}}}, run:args => ({用的:'b', ...args})},
  ];
  const f = await family({name:'read', local, intro:'读东西。', routes:{a:{service:'self', tool:'old_a', say:'读甲。'}, b:{service:'self', tool:'old_b', say:'读乙。'}}});
  assert.match(f.description, /- what=a：读甲。\n- what=b：读乙。/u);
  assert.equal(f.inputSchema.properties.what.enum.join(','), 'a,b');
  assert.match(f.inputSchema.properties.x.description, /^（a 用，必填）甲的参数/u, '哪种读法用、哪种必填写在参数说明里');
  assert.equal(f.logAs({what:'b'}), 'old_b');
  assert.deepEqual(await f.run({what:'a', x:'1', y:2}), {用的:'a', x:'1'}, '只把这种读法的参数传下去');
  await assert.rejects(() => f.run({what:'c'}), /what 只能是：a、b/u);
});

test('装配：导演只挂家族工具；不再挂 skills、means、product、planner、ledger、images；统一等待一直在；没跑脚本分镜时不挂 shots', async () => {
  const {toolsForTask} = await import('../runtime/assemble.mjs');
  const full = toolsForTask(ENV, {playbook:'case-0to1', steps:[0, 5]});
  for (const gone of ['skills', 'means', 'product', 'planner', 'ledger', 'images']) assert.ok(!full.names.includes(gone), gone);
  assert.ok(full.names.includes('subagents'));
  assert.deepEqual(ENV.tools.case.expose, ['read']);
  assert.deepEqual(ENV.tools.compare.expose, ['compare']);
  assert.deepEqual(ENV.tools.subagents.expose, ['start', 'wait']);
  const late = toolsForTask(ENV, {playbook:'case-0to1', steps:[3, 3], review:false});
  assert.ok(!late.names.includes('shots'), '只跑第 3 步不挂 shots（切镜从 workspace.read 读）');
  assert.deepEqual(late.expose.subagents, ['wait'], '没有子 Agent 时只开放 wait');
  assert.deepEqual(ENV.subagents['storyboard-artist'].expose.footage, ['find'], '分镜画师只能找素材，不能落画面');
});

// v3.0.2：agy 还会按会话总量丢掉最大的工具，整套给但超过安全线（v3.2 起 7200）时只瘦身最大的几个（tool_help 交回完整用法），其余照样完整给
// v3.0.5：完整定义超过 1.2 万也先只瘦身最大的几个（不再整套瘦身），所以只看实际给的
test('工具定义总量：导演实际给的不超过安全线 7200（超了只瘦身最大的几个，不整套瘦身）；没有 wait_job', async () => {
  const run = tmp('budget');
  fs.writeFileSync(path.join(run, 'task.json'), JSON.stringify({playbook:'case-0to1', caseId:Object.keys(ENV.cases)[0], product:Object.keys(ENV.products)[0], steps:[0, 5], targetSeconds:120}));
  const out = spawnSync(process.execPath, ['scripts/tool-budget.mjs', path.join(run, 'task.json'), '--run-dir', run], {cwd:ROOT, encoding:'utf8', timeout:240_000});
  const line = out.stdout.split('\n').find(l => l.startsWith('导演'));
  assert.ok(line, out.stdout + out.stderr);
  assert.match(line, /不压缩、整套完整给|超过安全线，只瘦身最大的 \d+ 个/u, line);
  const total = Number(line.match(/完整定义合计 (\d+)/u)[1]), given = Number(line.match(/实际给 (\d+)/u)[1]);
  assert.ok(total > 0, `导演 ${total}`);
  assert.ok(given <= 7200, `导演实际给 ${given}`);
  const names = out.stdout.split('\n')[out.stdout.split('\n').findIndex(l => l.startsWith('导演')) + 1];
  assert.doesNotMatch(names, /mcp_[a-z]+_wait_job/u, names);
  fs.rmSync(run, {recursive:true, force:true});
});

test('结果信箱：投进去、收走（收过的挪进 done）；在途的图进程没了算丢了，只报一次', async () => {
  const {post, unread, take, inflight, markRunning, clearRunning} = await import('../tools/lib/inbox.mjs');
  const st = path.join(tmp('inbox'), 'state');
  fs.mkdirSync(st, {recursive:true});
  post({kind:'image', id:'k1', shot:'shot_001', text:{结果:'成功'}}, st);
  post({kind:'call', id:'job-1', tool:'x.y', text:'做完了'}, st);
  const got = unread(st);
  assert.deepEqual(got.map(g => g.kind), ['image', 'call']);
  take(got, st);
  assert.equal(unread(st).length, 0);
  fs.writeFileSync(path.join(st, 'image-jobs.json'), JSON.stringify({a:{shotId:'shot_002', status:'running', pid:process.pid}, b:{shotId:'shot_003', status:'queued', pid:999999}}));
  markRunning({id:'job-2', tool:'build_film', server:'compose'}, st);
  const f1 = inflight(st), f2 = inflight(st);
  assert.deepEqual(f1.图.map(x => x.shot), ['shot_002']);
  assert.deepEqual(f1.丢了的图.map(x => x.shot), ['shot_003']);
  assert.equal(f2.丢了的图.length, 0, '丢了的只报一次');
  assert.equal(f1.长调用[0].工具, 'compose.build_film');
  clearRunning('job-2', st);
  assert.equal(inflight(st).长调用.length, 0);
});

test('统一等待：信箱里有结果就交回，并列出还在跑的；什么都没在跑就直接说', async () => {
  const run = tmp('wait');
  fs.mkdirSync(path.join(run, 'state'), {recursive:true});
  fs.writeFileSync(path.join(run, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', caseId:Object.keys(ENV.cases)[0], product:Object.keys(ENV.products)[0], steps:[0, 5]}}));
  const call = args => spawnSync(process.execPath, ['scripts/mcp-call.mjs', 'tools/subagents.mjs', 'wait', JSON.stringify(args)], {cwd:ROOT, encoding:'utf8', timeout:60_000, env:{...process.env, AGENT_RUN_DIR:run, AGENT_FILM_DIR:run}}).stdout;
  assert.match(call({timeout_sec:5}), /没有在跑的事/u);
  const {post} = await import('../tools/lib/inbox.mjs');
  post({kind:'video', id:'shot_004', shot:'shot_004', text:{shot:'shot_004', 结果:'成功'}}, path.join(run, 'state'));
  const out = call({timeout_sec:5});
  assert.match(out, /出来的结果/u); assert.match(out, /"种类": "视频"/u); assert.match(out, /shot_004/u);
  assert.match(call({timeout_sec:5}), /没有在跑的事/u, '交回过的不再交');
  fs.rmSync(run, {recursive:true, force:true});
});

test('代理（统一等待时）：超时的长调用先交回“还在跑”、提示用 subagents.wait 收，做完结果投进信箱；工具表里不加 wait_job', async () => {
  const dir = tmp('proxy'), st = path.join(dir, 'state'), tool = path.join(dir, 'slow.mjs');
  fs.mkdirSync(st, {recursive:true});
  fs.writeFileSync(tool, `import readline from 'node:readline';
readline.createInterface({input:process.stdin}).on('line', l => { const m = JSON.parse(l);
  if (m.method === 'tools/list') process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:m.id, result:{tools:[{name:'slow', description:'慢', inputSchema:{type:'object', properties:{}}}]}}) + '\\n');
  if (m.method === 'tools/call') setTimeout(() => process.stdout.write(JSON.stringify({jsonrpc:'2.0', id:m.id, result:{content:[{type:'text', text:'慢活做完'}]}}) + '\\n'), 2500); });`);
  const child = spawn(process.execPath, [path.join(ROOT, 'brains', 'agy-mcp-proxy.mjs'), process.execPath, tool], {env:{...process.env, AGY_PROXY_LIMIT_SEC:'1', AGY_PROXY_WAIT:'0', AGY_PROXY_SERVER:'x', AGENT_FILM_DIR:dir, AGY_PROXY_DIR:dir}, stdio:['pipe', 'pipe', 'inherit']});
  const lines = []; let buf = '';
  child.stdout.on('data', d => { buf += d; const p = buf.split('\n'); buf = p.pop(); lines.push(...p.filter(Boolean).map(l => JSON.parse(l))); });
  child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:1, method:'tools/list', params:{}})}\n${JSON.stringify({jsonrpc:'2.0', id:2, method:'tools/call', params:{name:'slow', arguments:{}}})}\n`);
  await new Promise(r => setTimeout(r, 4000));
  child.kill();
  assert.deepEqual(lines.find(l => l.id === 1).result.tools.map(t => t.name), ['slow'], '不加 wait_job');
  assert.match(lines.find(l => l.id === 2).result.content[0].text, /subagents\.wait/u);
  const {unread} = await import('../tools/lib/inbox.mjs');
  const mail = unread(st);
  assert.equal(mail.length, 1); assert.equal(mail[0].tool, 'x.slow'); assert.match(mail[0].text, /慢活做完/u);
  assert.equal(fs.readdirSync(path.join(st, 'inbox', 'running')).length, 0, '做完从在途里清掉');
  fs.rmSync(dir, {recursive:true, force:true});
});

test('关口：资料地图、本片文档、步骤 skill 能读（只读）也能列目录；别处不行；读 skill 记下是哪一份', async () => {
  const {decide} = await import('../brains/agy-gate.mjs');
  const cfg = {servers:['case'], readable:['/r/ws/.agents/skills', '/r/film/资料', '/r/film/state/docs'], skills:'/r/ws/.agents/skills', agyHome:'/h/agy'};
  assert.deepEqual(decide({toolCall:{name:'read_file', args:{AbsolutePath:'/r/ws/.agents/skills/storyboard/SKILL.md'}}}, cfg), {ok:true, skill:'storyboard'});
  assert.equal(decide({toolCall:{name:'read_file', args:{AbsolutePath:'/r/film/资料/产品资料.md'}}}, cfg).ok, true);
  assert.equal(decide({toolCall:{name:'list_dir', args:{DirectoryPath:'/r/film/state/docs'}}}, cfg).ok, true);
  assert.equal(decide({toolCall:{name:'read_file', args:{AbsolutePath:'/r/film/state/shots.json'}}}, cfg).ok, false);
  assert.equal(decide({toolCall:{name:'list_dir', args:{DirectoryPath:'/r/film'}}}, cfg).ok, false);
  assert.equal(decide({toolCall:{name:'write_to_file', args:{TargetFile:'/r/film/资料/x.md'}}}, cfg).ok, false, '只读');
});

test('agy 自带 skill：写进工作区 .agents/skills/<名>/SKILL.md（带 name、description）；超过 24KB 按小节拆进 references/', async () => {
  const {installSkills, SKILL_MAX} = await import('../brains/antigravity.mjs');
  const ws = tmp('skills'), big = Array.from({length:6}, (_, i) => `## 第 ${i + 1} 节\n\n${'字'.repeat(2400)}\n`).join('\n');
  installSkills(ws, [{name:'small', title:'小', when:'第 1 步', body:'## 做法\n\n一句'}, {name:'big', title:'大', when:'第 2 步', body:big}]);
  const s = fs.readFileSync(path.join(ws, '.agents', 'skills', 'small', 'SKILL.md'), 'utf8');
  assert.match(s, /^---\nname: small\ndescription: 小。第 1 步\n---/u);
  const b = fs.readFileSync(path.join(ws, '.agents', 'skills', 'big', 'SKILL.md'), 'utf8');
  assert.ok(Buffer.byteLength(b) <= SKILL_MAX, `${Buffer.byteLength(b)}`);
  assert.match(b, /references\/part-2\.md/u);
  assert.ok(fs.existsSync(path.join(ws, '.agents', 'skills', 'big', 'references', 'part-2.md')));
  fs.rmSync(ws, {recursive:true, force:true});
});

test('切镜只给结尾几个字：按原稿切（标点跟着这一镜），段尾没切到就说清还剩什么', async () => {
  const {shotsFromEnds} = await import('../tools/shots.mjs');
  const script = ['甲乙丙，丁戊己！庚辛。', '壬癸。'];
  assert.deepEqual(shotsFromEnds([{paragraph:1, end:'乙丙'}, {paragraph:1, end:'己'}, {paragraph:1, end:'辛'}, {paragraph:2, end:'癸'}], script).map(s => s.text), ['甲乙丙，', '丁戊己！', '庚辛。', '壬癸。']);
  assert.throws(() => shotsFromEnds([{paragraph:1, end:'丙'}], script), /最后一镜没切到段尾：还剩「丁戊己！庚辛。」/u);
  assert.throws(() => shotsFromEnds([{paragraph:1, end:'没有'}], script), /找不到「没有」/u);
  // 配音稿里数字是念法：end 写原样数字也认（11/24 逐项验查出来的：原来只在脚本原稿里找，念法的找不到）
  assert.deepEqual(shotsFromEnds([{paragraph:1, end:'20分'}, {paragraph:1, end:'丙'}], ['提了二十分，甲乙丙。']).map(s => s.text), ['提了二十分，', '甲乙丙。']);
  const given = [{paragraph:1, text:'甲乙丙，丁戊己！庚辛。'}];
  assert.equal(shotsFromEnds(given, script), given, '给 text 的照旧');
});

test('锚点写数字原样或念法都认（分镜的 at、包装的 asr_phrase、合成时的逐字定位）', async () => {
  const {textPhraseIndex} = await import('../tools/lib/storyboard.mjs');
  const {resolveAnchor, setSpokenForm} = await import('../tools/lib/anchor.mjs');
  const {spokenForm} = await import('../tools/lib/spoken.mjs');
  const {phraseIndex} = await import('../tools/lib/studio-check.mjs');
  const said = '二零二四年来了三十二位客人';
  assert.deepEqual(textPhraseIndex(said, '2024年'), {index:0, count:1});
  assert.deepEqual(textPhraseIndex(said, '32位'), {index:7, count:1});
  setSpokenForm(spokenForm);
  assert.equal(resolveAnchor({spoken:said, display:'32位客人', phrase:'32位客人', syncChar:'3'}).index, 7);
  assert.equal(phraseIndex(Array.from(said).map(c => ({character:c})), '32位').index, 7);
});

test('纯色底照分镜自动落：颜色写了 #RRGGBB 或颜色字就照写的，都没写用黑色', async () => {
  const {colorOf} = await import('../tools/lib/auto-place.mjs');
  assert.equal(colorOf({content:'纯色底 #1A2B3C'}), '#1a2b3c');
  assert.equal(colorOf({content:'纯白底，中间放字'}), '#ffffff');
  assert.equal(colorOf({content:'纯色底'}), '#000000');
});

test('写手试算：回每段字数、目标区间和资料外的数字人名，不存不配音；“有位老师”“这么位老师”不当人名', async () => {
  const run = tmp('script');
  fs.mkdirSync(path.join(run, 'state'), {recursive:true});
  fs.writeFileSync(path.join(run, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', caseId:Object.keys(ENV.cases)[0], product:Object.keys(ENV.products)[0], steps:[1, 1], targetSeconds:60}}));
  const r = spawnSync(process.execPath, ['scripts/mcp-call.mjs', 'tools/shots.mjs', 'set_script', JSON.stringify({dry_run:true, paragraphs:['有位老师讲了三句话。', '这么位老师甲乙丙。']})], {cwd:ROOT, encoding:'utf8', timeout:60_000, env:{...process.env, AGENT_RUN_DIR:run, AGENT_FILM_DIR:run, AGENT_NAME:'script-writer'}});
  const v = JSON.parse(r.stdout.slice(r.stdout.indexOf('{'), r.stdout.lastIndexOf('}') + 1));
  assert.equal(v.试算, '没存、没配音');
  assert.deepEqual(v.每段.map(x => x.字数), [9, 8]);
  assert.match(v.目标字数区间, /^\d+–\d+$/u);
  assert.deepEqual(v.资料外的人名, [], JSON.stringify(v.资料外的人名));
  assert.ok(!fs.existsSync(path.join(run, 'state', 'script.json')), '试算不存');
  fs.rmSync(run, {recursive:true, force:true});
});
