// 单测（v3.2 生成链路包，走真的工具服务）：万相带参考图交的视频下载完剪开头、申请秒数多留、参考图交出去前核一遍（冲突换下一张、缓存）、
// 私有外观按编号带参考图（没参考图的提交前拒）、生图附外观参考图和载体、产品资料列外观素材。
// 用 3050 真的生成库，网络换成假的百炼（tests/fixtures/wan-fetch-mock.mjs），看图核对换成假的（tests/fixtures/ref-check-mock.mjs），生图换成假的。中性假数据，不连网络、不花钱。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {neutralCase} from './fixtures/neutral-case.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MOCK = path.join(ROOT, 'tests/fixtures/wan-fetch-mock.mjs'), CHECK_MOCK = path.join(ROOT, 'tests/fixtures/ref-check-mock.mjs');
const BASE = 'https://ws-mocktest01.cn-beijing.maas.aliyuncs.com/api/v1';
const write = (file, value) => { fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };
const lines = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const ff = args => { const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args]); assert.equal(r.status, 0, String(r.stderr)); };
const frameCount = file => Number(spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', file], {encoding:'utf8'}).stdout.trim());
const makeVideo = (file, ref, refFrames, totalFrames) => ff(['-loop', '1', '-i', ref, '-filter_complex', `[0]scale=1280:720,setsar=1,fps=30,split[a][b];[a]trim=end_frame=${refFrames},setpts=PTS-STARTPTS[x];[b]negate,trim=end_frame=${totalFrames - refFrames},setpts=PTS-STARTPTS[y];[x][y]concat=n=2:v=1[v]`,
  '-map', '[v]', '-frames:v', String(totalFrames), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '30', file]);
const row = (id, text, genre) => ({shotId:id, text, audienceGets:'看懂这一句', caseShot:'s001', plan:{effect:'一眼看懂', device:'比喻', weight:'visual', why:'照案例', elements:[{kind:'视频', layer:'底', genre, content:'测试画面', position:'全屏', role:'讲这一句', origin:'生成', prompt:'测试画面'}]}});

/** 假案例：s001、s003 题材相同（类型甲，有起伏的测试图），本片两镜都引 s001；产品资料登记外观素材 A1（有图）、A2（文件不在）。 */
function setup(tag, extraEnv = {}) {
  const c = neutralCase({tag, hdFrames:true}), dir = c.dir, st = path.join(dir, 'state');
  ff(['-f', 'lavfi', '-i', 'testsrc=s=640x360', '-frames:v', '1', path.join(c.caseDir, 'frames', 'hd', 's001.jpg')]);
  ff(['-f', 'lavfi', '-i', 'smptebars=s=640x360', '-frames:v', '1', path.join(c.caseDir, 'frames', 'hd', 's003.jpg')]);
  const item = path.join(dir, 'assets', 'item.png'); fs.mkdirSync(path.dirname(item), {recursive:true}); ff(['-f', 'lavfi', '-i', 'testsrc2=s=800x600', '-frames:v', '1', item]);
  write(path.join(dir, 'product.json'), {name:'测试产品', product:'一件测试产品', facts:[{id:'F1', text:'一共三样'}], rules:[], appearance:[{id:'A1', what:'测试产品的包装', file:item, note:'测试图'}, {id:'A2', what:'测试门店', file:path.join(dir, 'assets', 'missing.png')}]});
  write(path.join(dir, 'task.json'), {task:{playbook:'case-0to1', caseId:c.caseId, product:c.productId, paid:true, steps:[3, 3], budget:{seedanceYuan:50}}});
  write(path.join(st, 'shots.json'), {fps:30, shots:[{id:'shot_001', paragraph:1, text:'测试口播一句', startFrame:0, endFrame:120, frames:120, seconds:4}, {id:'shot_002', paragraph:1, text:'短的一句', startFrame:120, endFrame:189, frames:69, seconds:2.3}]});
  write(path.join(st, 'docs', 'storyboard.json'), {version:1, shots:{shot_001:row('shot_001', '测试口播一句', '类型甲'), shot_002:row('shot_002', '短的一句', '类型甲')}});
  const settings = path.join(dir, 'seedance-settings.json');
  write(settings, {schemaVersion:'montage.seedance-settings.v1', label:'阿里百炼 · 万相 3.0', model:'wan3.0-video', baseUrl:BASE, pricePerMillionTokens:null});
  const env = {...c.env(dir), SEEDANCE_SETTINGS_FILE:settings, MONTAGE_WAN_VIDEO_API_KEY:'sk-ws-mock-not-real', SEEDANCE_API_KEY:'', NODE_OPTIONS:`--import=${MOCK}`, WAN_MOCK_MODE:'ok',
    WAN_MOCK_LOG:path.join(dir, 'wan-requests.jsonl'), WAN_MOCK_VIDEO:path.join(dir, 'wan-out.mp4'), AGENT_NAME:'导演', AGENT_REF_CHECK_MOCK:CHECK_MOCK, AGENT_REF_CHECK_MOCK_LOG:path.join(dir, 'ref-check.jsonl'), ...extraEnv};
  delete env.AGENT_SEEDANCE_MOCK;
  return {c, dir, st, env, item, requests:() => lines(path.join(dir, 'wan-requests.jsonl')), checks:() => lines(path.join(dir, 'ref-check.jsonl'))};
}
/** 在这条测试的运行目录里先把案例镜头处理成参考图（和工具里同一份缓存），返回文件路径。 */
function processedRef(env, caseShotId) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const {caseStyleRef} = await import(${JSON.stringify(path.join(ROOT, 'tools/lib/style-ref.mjs'))}); console.log(JSON.stringify(caseStyleRef(${JSON.stringify(caseShotId)})));`], {cwd:ROOT, encoding:'utf8', env});
  assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout.trim()).file;
}
/** 起生成工具服务，依次调几个工具（同一进程，后台生成接着跑）。 */
function calls(env, list, file = 'tools/generate.mjs') {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, file)], {cwd:ROOT, env, stdio:['pipe', 'pipe', 'pipe']});
    let buf = '', i = 0, err = ''; const out = [];
    child.stderr.on('data', d => { err += d; });
    const next = () => { if (i >= list.length) { child.kill(); resolve({out, err}); return; } const [name, args] = list[i]; i += 1; child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:i + 1, method:'tools/call', params:{name, arguments:args}})}\n`); };
    child.stdout.on('data', d => { buf += d; const ls = buf.split('\n'); buf = ls.pop();
      for (const l of ls) { const m = JSON.parse(l); if (m.id === 1) next(); else { out.push((m.result?.content || []).filter(x => x.type === 'text').map(x => x.text).join('\n')); next(); } } });
    child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:1, method:'initialize', params:{protocolVersion:'2025-06-18'}})}\n`);
  });
}
const json = t => JSON.parse(t.slice(t.indexOf('{')));

test('万相带参考图：申请秒数多留 10 帧；下载完剪掉开头的参考图帧（原片留 .orig.mp4，记录写跳了几帧）；之后拿到的是剪过的', async () => {
  const {c, st, env, requests} = setup('v32-trim');
  makeVideo(env.WAN_MOCK_VIDEO, processedRef(env, 's001'), 14, 150); // 假百炼返回：开头 14 帧就是交出去的参考图，5 秒
  const {out, err} = await calls(env, [['estimate_generation', {shot_ids:['shot_001']}], ['generate_videos', {items:[{shot_id:'shot_001', prompt:'测试画面：一只手在桌前写字', why:'测试'}]}], ['collect_videos', {wait_seconds:120}]]);
  assert.equal(json(out[0]).镜头[0].生成秒, 5, `4 秒的镜头要剪开头 10 帧，申请 5 秒：${out[0]}`);
  assert.equal(json(out[2]).这次出来的[0]?.结果, '成功', out.join('\n') + err);
  assert.equal(requests().find(r => r.method === 'POST').body.parameters.duration, 5);
  const v = JSON.parse(fs.readFileSync(path.join(st, 'visuals', 'shot_001.json'), 'utf8'));
  assert.deepEqual({frames:v.leadTrim.frames, fixed:v.leadTrim.fixed, extra:v.leadTrim.similarExtra}, {frames:14, fixed:10, extra:4}, JSON.stringify(v.leadTrim));
  assert.ok(fs.existsSync(v.leadTrim.original) && v.leadTrim.original.endsWith('.orig.mp4'));
  assert.equal(frameCount(v.file), 136, '记录里的文件就是剪过的'); assert.equal(frameCount(v.leadTrim.original), 150);
  assert.equal(lines(path.join(st, 'generations.jsonl')).find(g => g.status === 'done').leadTrimFrames, 14);
  assert.deepEqual(lines(path.join(st, 'generations.jsonl')).find(g => g.status === 'submitted').trim, {withRef:true, compare:[processedRef(env, 's001')]}, '交的时候记下要比的参考图（续跑接着查回来也能剪）');
  c.cleanup();
});

test('参考图交出去前核一遍：引的那张和本镜提示词冲突就换同题材的下一张，结果和理由写进生成记录；同一对不重复看', async () => {
  const {c, st, env, requests, checks} = setup('v32-check', {AGENT_REF_CHECK_MOCK_CONFLICT:'s001'});
  makeVideo(env.WAN_MOCK_VIDEO, processedRef(env, 's001'), 14, 150);
  const {out, err} = await calls(env, [['generate_videos', {items:[{shot_id:'shot_001', prompt:'测试画面甲', why:'测试'}]}], ['collect_videos', {wait_seconds:120}]]);
  const got = json(out[1]).这次出来的[0];
  assert.equal(got?.结果, '成功', out.join('\n') + err);
  assert.match(got.参考图, /^s003（.*冲突/u, `换成了同题材的 s003，写明前面那张冲突：${got.参考图}`);
  const sent = lines(path.join(st, 'generations.jsonl')).find(g => g.status === 'submitted');
  assert.equal(sent.caseShotId, 's003');
  assert.deepEqual(sent.styleRefChecks.map(x => [x.caseShotId, x.结果]), [['s001', '冲突'], ['s003', '可用']]);
  assert.match(sent.styleRefChecks[0].理由, /和提示词冲突/u);
  const v = JSON.parse(fs.readFileSync(path.join(st, 'visuals', 'shot_001.json'), 'utf8'));
  assert.equal(v.leadTrim.frames, 10, '交出去的是 s003，开头 14 帧是 s001 的样子：只固定跳 10 帧，不拿没交的那张比');
  assert.equal(requests().filter(r => r.method === 'POST')[0].body.input.media.length, 1, '只附了一张画风参考图');
  assert.equal(checks().length, 2);
  // 同一对（参考图 + 本镜提示词）第二次不再看
  const again = spawnSync(process.execPath, ['--input-type=module', '-e', `const {pickCheckedStyleRef} = await import(${JSON.stringify(path.join(ROOT, 'tools/lib/style-ref.mjs'))}); console.log(JSON.stringify(await pickCheckedStyleRef('shot_001', null, '测试画面甲')));`], {cwd:ROOT, encoding:'utf8', env});
  assert.equal(JSON.parse(again.stdout.trim()).caseShotId, 's003', again.stderr);
  assert.equal(checks().length, 2, '缓存命中，没再调看图模型');
  assert.ok(fs.existsSync(path.join(st, 'ref-check.json')));
  c.cleanup();
});

test('参考图核对：同题材的都冲突就不附（写明理由）；最多看 3 张；处理记录写了“不宜当参考”的直接跳过，不看图', () => {
  const {c, dir, env, checks} = setup('v32-none', {AGENT_REF_CHECK_MOCK_CONFLICT:'s001,s003'});
  const pick = (prompt, extra = {}) => { const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const {pickCheckedStyleRef} = await import(${JSON.stringify(path.join(ROOT, 'tools/lib/style-ref.mjs'))}); console.log(JSON.stringify(await pickCheckedStyleRef('shot_001', null, ${JSON.stringify(prompt)})));`], {cwd:ROOT, encoding:'utf8', env:{...env, ...extra}}); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout.trim()); };
  const none = pick('测试画面乙');
  assert.equal(none.caseShotId, null); assert.match(none.why, /都和本镜提示词冲突.*不附参考图/u);
  assert.equal(checks().length, 2);
  // s001 的处理记录写了不宜当参考：跳过它，不看图，直接看 s003
  const meta = `${processedRef(env, 's001')}.json`, st = JSON.parse(fs.readFileSync(meta, 'utf8'));
  fs.writeFileSync(meta, JSON.stringify({...st, 不宜当参考:'测试原因'}));
  const skip = pick('测试画面丙', {AGENT_REF_CHECK_MOCK_CONFLICT:''});
  assert.equal(skip.caseShotId, 's003'); assert.deepEqual(skip.checks.map(x => [x.caseShotId, x.结果]), [['s001', '跳过'], ['s003', '可用']]);
  assert.match(skip.checks[0].理由, /不宜当参考：测试原因/u);
  assert.equal(checks().length, 3, '跳过的那张没看图');
  fs.writeFileSync(meta, JSON.stringify({...st, 不宜当参考:null}));
  assert.equal(pick('测试画面丙', {AGENT_REF_CHECK_MOCK_CONFLICT:''}).caseShotId, 's001', '“不宜当参考”是 null 的照常用');
  void dir; c.cleanup();
});

test('私有外观：点名有参考图的编号就当商品参考图带上（排在画风参考图前面），提示词加“自己的产品照参考图画”；点名没参考图的提交前就拒、不花钱', async () => {
  const {c, st, env, requests, item} = setup('v32-appearance');
  makeVideo(env.WAN_MOCK_VIDEO, processedRef(env, 's001'), 2, 150);
  const {out, err} = await calls(env, [['generate_videos', {items:[{shot_id:'shot_001', prompt:'测试画面：桌上放着本品', appearance:['A1'], why:'测试'}, {shot_id:'shot_002', prompt:'测试画面：门店外景', appearance:['A2'], why:'测试'}]}], ['collect_videos', {wait_seconds:120}]]);
  const sub = json(out[0]);
  assert.deepEqual(sub.已提交, ['shot_001'], out.join('\n') + err);
  assert.match(sub.被拒[0].原因, /没提交、没花钱[\s\S]*A2[\s\S]*找不到[\s\S]*大字或数据卡/u);
  const posts = requests().filter(r => r.method === 'POST');
  assert.equal(posts.length, 1, '没参考图的那镜没交');
  const media = posts[0].body.input.media;
  assert.equal(media.length, 2, '商品参考图 + 画风参考图');
  assert.equal(media[0].url, `data:image/png;base64,${fs.readFileSync(item).toString('base64')}`, '第一张是外观素材原图');
  assert.match(posts[0].body.input.prompt, /附的外观参考图是本片自己的产品/u);
  assert.match(posts[0].body.input.prompt, /商品参考图约束/u, '3050 生成库按商品参考图处理');
  assert.equal(json(out[1]).这次出来的[0]?.外观素材?.[0], 'A1', out[1]);
  const v = JSON.parse(fs.readFileSync(path.join(st, 'visuals', 'shot_001.json'), 'utf8'));
  assert.deepEqual(v.appearance, [{id:'A1', what:'测试产品的包装'}]);
  assert.equal(lines(path.join(st, 'generations.jsonl')).find(g => g.status === 'submitted').appearance[0], 'A1');
  c.cleanup();
});

test('生图：外观参考图按编号附上（排在画风参考图前面）、字的载体照调用方写；点名没参考图的不画', () => {
  const {c, dir, env, item, checks} = setup('v32-image');
  const items = [{shot_id:'shot_001', prompt:'测试画面：桌上放着本品', exact_text:['测试字'], text_carrier:'一块测试展板', appearance:['A1'], why:'测试'}, {shot_id:'shot_002', prompt:'测试画面', appearance:['A9'], why:'测试'}];
  const r = spawnSync(process.execPath, ['scripts/mcp-call.mjs', 'tools/images.mjs', 'generate_images', JSON.stringify({items}), '--then', 'collect_images', '{"wait_seconds":60}'], {cwd:ROOT, encoding:'utf8', timeout:120_000,
    env:{...env, AGENT_IMAGE_MOCK:path.join(ROOT, 'tests/fixtures/image-mock-refs.mjs'), AGENT_IMAGE_MOCK_TEXT:'right'}});
  assert.match(r.stdout, /"已交": 1/u, r.stdout + r.stderr); assert.match(r.stdout, /A9[\s\S]*没有参考图|没有外观素材 A9/u);
  const runs = path.join(dir, 'tmp', 'images'), sub = fs.readdirSync(runs).find(d => d.startsWith('shot_001-'));
  const refs = JSON.parse(fs.readFileSync(path.join(runs, sub, 'refs.json'), 'utf8')), prompt = fs.readFileSync(path.join(runs, sub, 'prompt.txt'), 'utf8');
  assert.equal(refs[0], item, '第一张是外观素材'); assert.equal(refs.length, 2, '外观 + 画风参考');
  assert.match(prompt, /字写在一块测试展板上/u); assert.match(prompt, /第 1 张是外观参考（A1：测试产品的包装）/u);
  const rec = lines(path.join(dir, 'state', 'images.jsonl'))[0];
  assert.deepEqual(rec.appearance, [{id:'A1', what:'测试产品的包装'}]);
  assert.equal(checks().length, 0, '生图不做看图核对（11/26：Codex 生图不照搬参考图里的东西），照旧按题材挑');
  assert.equal(rec.styleRefChecks, undefined);
  c.cleanup();
});

test('看图核对限时：一镜剩下的时间不够看一次，就按判不成处理、照旧附这一张，不调看图模型；缓存键带判定说明的版本', () => {
  const {c, env, checks} = setup('v32-budget', {AGENT_REF_CHECK_MOCK_CONFLICT:'s001'});
  const code = `const RC = await import(${JSON.stringify(path.join(ROOT, 'tools/lib/ref-check.mjs'))}), SR = await import(${JSON.stringify(path.join(ROOT, 'tools/lib/style-ref.mjs'))});
    const r = await RC.pickChecked({candidates:[{caseShotId:'s001', why:'引的那张'}, {caseShotId:'s003', why:'下一张'}], process:SR.caseStyleRef, prompt:'测试画面', shotId:'shot_001', use:'画风参考图', budgetMs:0});
    const f = SR.caseStyleRef('s001').file;
    console.log(JSON.stringify({r, tag:RC.RULES_TAG, key:RC.cacheKey(f, '测试画面'), timeout:RC.CALL_TIMEOUT_MS, budget:RC.PICK_BUDGET_MS}));`;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', code], {cwd:ROOT, encoding:'utf8', env});
  const v = JSON.parse(out.stdout.trim().split('\n').at(-1) || '{}');
  assert.equal(v.r?.ref?.caseShotId, 's001', out.stderr);
  assert.deepEqual(v.r.checks.map(x => x.结果), ['没判成']); assert.match(v.r.checks[0].理由, /超过 0 秒，照旧附/u);
  assert.equal(checks().length, 0, '没调看图模型');
  assert.ok(v.key.endsWith(`:${v.tag}`), '缓存键带判定说明的版本：说明改了旧判断不再用');
  assert.equal(v.timeout, 90_000); assert.equal(v.budget, 120_000);
  c.cleanup();
});

test('产品资料：get_brief 列外观素材（有参考图的编号、是什么；没有的写明）；check_text 只删关于本品的事实性说法', () => {
  const {c, dir, env} = setup('v32-brief');
  const call = (tool, args = '{}') => spawnSync(process.execPath, ['scripts/mcp-call.mjs', 'tools/product.mjs', tool, args], {cwd:ROOT, encoding:'utf8', timeout:60_000, env}).stdout;
  const brief = JSON.parse(call('get_brief'));
  assert.deepEqual(brief.外观素材.有参考图的.map(x => [x.编号, x.是什么]), [['A1', '测试产品的包装']]);
  assert.deepEqual(brief.外观素材.登记了但没有参考图的.map(x => x.编号), ['A2']);
  assert.match(brief.外观素材.规矩, /必须有真实参考才能生成/u);
  write(path.join(dir, 'product.json'), {name:'测试产品', product:'一件测试产品', facts:[{id:'F1', text:'一共三样'}], rules:[]});
  assert.match(JSON.parse(call('get_brief')).外观素材.有参考图的, /^没有/u, '没登记就写明没有');
  const t = JSON.parse(call('check_text', JSON.stringify({text:'测试说法 99 个'})));
  assert.match(t.说明, /是演示内容、痛点展开里的说法就保留；是关于本品的事实性说法（数据、人数、时间、价格、名额这类）就删掉或改成资料里的/u);
  c.cleanup();
});
