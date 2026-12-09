// 单测（v3.0.3）：生成视频换成阿里百炼万相 3.0 后，成片 Agent 的生成工具走的是万相这条路。
// 用 3050 真的生成库（seedance-video.mjs、wan-video.mjs），只把网络换成假的百炼（tests/fixtures/wan-fetch-mock.mjs，不认识的地址一律报错），
// Key 用环境变量给的假 Key，设置用临时文件（不读、不改真的设置）。不连网络、不花钱。中性假案例。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {neutralCase} from './fixtures/neutral-case.mjs';
import {classifyRefusal} from '../tools/lib/seedance-rescue.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MOCK = path.join(ROOT, 'tests/fixtures/wan-fetch-mock.mjs');
const BASE = 'https://ws-mocktest01.cn-beijing.maas.aliyuncs.com/api/v1';
const write = (file, value) => { fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };
const lines = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);

function setup(tag, mode) {
  const c = neutralCase({tag}), dir = c.dir, st = path.join(dir, 'state'), video = path.join(dir, 'clip.mp4');
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=320x180:d=1', '-r', '30', video]);
  // 案例镜头的截图（选参考图要用）：中性灰图
  fs.mkdirSync(path.join(dir, 'case', 'frames', 'hd'), {recursive:true});
  spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=640x360:d=1', '-frames:v', '1', path.join(dir, 'case', 'frames', 'hd', 's001.jpg')]);
  write(path.join(dir, 'task.json'), {task:{playbook:'case-0to1', caseId:c.caseId, paid:true, steps:[3, 3], budget:{seedanceYuan:20}}});
  write(path.join(st, 'shots.json'), {fps:30, shots:[{id:'shot_001', paragraph:1, text:'测试口播一句', startFrame:0, endFrame:120, frames:120, seconds:4}, {id:'shot_002', paragraph:1, text:'短的一句', startFrame:120, endFrame:189, frames:69, seconds:2.3}]});
  // 分镜（花钱前关口要这一镜有完整分镜）：直接写文件，不走存分镜（存分镜会触发“过关即交”自动生成）
  write(path.join(st, 'docs', 'storyboard.json'), {version:1, shots:{shot_001:{shotId:'shot_001', text:'测试口播一句', audienceGets:'看懂这一句', caseShot:'s001',
    plan:{effect:'一眼看懂', device:'比喻', weight:'visual', why:'照案例', elements:[{kind:'视频', layer:'底', genre:'类型甲', content:'一只手在桌前写字', position:'全屏', role:'讲这一句', origin:'生成', prompt:'暖光书桌前写字'}]}},
    shot_002:{shotId:'shot_002', text:'短的一句', audienceGets:'看懂这一句', caseShot:'s001',
    plan:{effect:'一眼看懂', device:'比喻', weight:'visual', why:'照案例', elements:[{kind:'视频', layer:'底', genre:'类型甲', content:'一只手翻书', position:'全屏', role:'讲这一句', origin:'生成', prompt:'暖光书桌前翻书'}]}}}});
  const settings = path.join(dir, 'seedance-settings.json');
  write(settings, {schemaVersion:'montage.seedance-settings.v1', label:'阿里百炼 · 万相 3.0', model:'wan3.0-video', baseUrl:BASE, pricePerMillionTokens:null});
  const env = {...c.env(dir), SEEDANCE_SETTINGS_FILE:settings, MONTAGE_WAN_VIDEO_API_KEY:'sk-ws-mock-not-real', SEEDANCE_API_KEY:'',
    NODE_OPTIONS:`--import=${MOCK}`, WAN_MOCK_MODE:mode, WAN_MOCK_LOG:path.join(dir, 'wan-requests.jsonl'), WAN_MOCK_VIDEO:video, AGENT_NAME:'导演'};
  delete env.AGENT_SEEDANCE_MOCK;
  return {c, dir, st, env, requests:() => lines(path.join(dir, 'wan-requests.jsonl'))};
}
/** 起生成工具服务，依次调几个工具（同一进程，后台生成接着跑）。 */
function calls(env, list) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, 'tools/generate.mjs')], {cwd:ROOT, env, stdio:['pipe', 'pipe', 'pipe']});
    let buf = '', i = 0, err = ''; const out = [];
    child.stderr.on('data', d => { err += d; });
    const next = () => { if (i >= list.length) { child.kill(); resolve({out, err}); return; } const [name, args] = list[i]; i += 1; child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:i + 1, method:'tools/call', params:{name, arguments:args}})}\n`); };
    child.stdout.on('data', d => { buf += d; const ls = buf.split('\n'); buf = ls.pop();
      for (const l of ls) { const m = JSON.parse(l); if (m.id === 1) next(); else { out.push((m.result?.content || []).filter(x => x.type === 'text').map(x => x.text).join('\n')); next(); } } });
    child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:1, method:'initialize', params:{protocolVersion:'2025-06-18'}})}\n`);
  });
}

test('万相：交到百炼地址（异步头、万相 Key、请求体转成万相格式）→ 按任务号查 → 下载；账本按万相每秒 0.6 元预估、按返回的计费秒数结算', async () => {
  const {c, st, env, requests} = setup('wan-ok', 'ok');
  const {out, err} = await calls(env, [['estimate_generation', {shot_ids:['shot_001', 'shot_002']}], ['generate_videos', {items:[{shot_id:'shot_001', prompt:'暖光书桌前，一只手握笔在纸上快速写字，俯拍近景', why:'测试'}, {shot_id:'shot_002', prompt:'暖光书桌前，一只手翻书，俯拍近景', why:'测试'}]}], ['collect_videos', {wait_seconds:120}], ['collect_videos', {wait_seconds:120}]]);
  const est = JSON.parse(out[0].slice(out[0].indexOf('{')));
  const rowsOf = v => (Array.isArray(v) ? v : Object.values(v).find(Array.isArray));
  // v3.2：带参考图交的要剪开头 10 帧，申请时算进去：4 秒的镜头要 5 秒；申请仍至少 4 秒（万相能收 2 秒，11/26 定先照旧），2.3 秒的镜头要 4 秒
  assert.deepEqual(rowsOf(est).map(r => [r.shot, r.生成秒, r.约元]), [['shot_001', 5, 3], ['shot_002', 4, 2.4]], `万相按秒 0.6 元；申请至少 4 秒、带参考图多留 10 帧：${out[0]}`);
  const came = [out[2], out[3]].flatMap(t => JSON.parse(t.slice(t.indexOf('{'))).这次出来的 || []); // 出来一镜收一镜，收两次
  assert.deepEqual(came.map(x => [x.shot, x.结果]).sort(), [['shot_001', '成功'], ['shot_002', '成功']], out.join('\n') + err);
  const reqs = requests();
  const submits = reqs.filter(r => r.method === 'POST');
  assert.deepEqual(submits.map(r => r.body.parameters.duration).sort(), [4, 5], '申请至少 4 秒；带参考图的多留开头 10 帧');
  const submit = submits.find(r => /写字/u.test(r.body.input.prompt));
  assert.equal(submit.url, `${BASE}/services/aigc/video-generation/video-synthesis`);
  assert.equal(submit.auth, '假 Key', '用的是万相的 Key');
  assert.equal(submit.async, 'enable');
  assert.equal(submit.body.model, 'wan3.0-video');
  assert.match(submit.body.input.prompt, /暖光书桌前/u);
  assert.ok(submit.body.input.media?.length, '带了案例参考图');
  for (const m of submit.body.input.media) { assert.equal(m.type, 'reference_image'); assert.match(m.url, /^data:image\/(?:jpeg|png);base64,/u, '参考图以 base64 交（万相 3.0 图片支持）'); }
  assert.deepEqual(submit.body.parameters, {resolution:'720P', ratio:'16:9', duration:5, audio:false, watermark:false, prompt_extend:false}, '无声、16:9、不加水印、不让平台改写提示词');
  assert.ok(reqs.some(r => r.method === 'GET' && /\/tasks\/wan-task-\d$/u.test(r.url) && r.url.startsWith(BASE) && r.auth === '假 Key'), '按任务号去百炼查');
  assert.ok(reqs.some(r => r.url.includes('dashscope-result-bj')), '下载了结果视频');
  assert.ok(!reqs.some(r => /volces|ark\./u.test(r.url)), '没有请求发往 Seedance');
  const entries = JSON.parse(fs.readFileSync(path.join(st, 'ledger.json'), 'utf8')).entries;
  assert.deepEqual(entries.map(e => [e.model, e.estimateYuan, e.actualYuan, e.status]).sort((a, b) => a[1] - b[1]), [['wan3.0-video', 2.4, 2.4, 'done'], ['wan3.0-video', 3, 2.4, 'done']], '按估的秒数预扣，按返回的计费秒数（假百炼回 4 秒）结算');
  const sent = lines(path.join(st, 'generations.jsonl')).find(g => g.status === 'submitted' && g.shotId === 'shot_001');
  assert.deepEqual({model:sent.model, baseUrl:sent.baseUrl, remote:/^wan-task-\d$/u.test(sent.remoteTaskId)}, {model:'wan3.0-video', baseUrl:BASE, remote:true});
  const visual = JSON.parse(fs.readFileSync(path.join(st, 'visuals', 'shot_001.json'), 'utf8'));
  assert.ok(fs.existsSync(visual.file)); assert.equal(visual.yuan, 2.4);
  c.cleanup();
});

test('万相：中断后续查——按交任务时记下的模型和地址、用万相 Key 接着查回来，不重交', () => {
  const {c, st, env, requests} = setup('wan-recover', 'ok');
  write(path.join(st, 'generation-jobs.json'), {shot_001:{status:'running', isRedo:false, submittedAt:Date.now(), finishedAt:null, collected:false, error:null}});
  write(path.join(st, 'ledger.json'), {entries:[{id:'sd-1', shotId:'shot_001', seconds:4, model:'wan3.0-video', estimateYuan:2.4, status:'reserved', at:new Date().toISOString()}]});
  write(path.join(st, 'generations.jsonl'), JSON.stringify({shotId:'shot_001', prompt:'测试画面', duration:4, why:'测试', ledgerId:'sd-1', model:'wan3.0-video', baseUrl:BASE, remoteTaskId:'wan-task-1', status:'submitted'}) + '\n');
  const r = spawnSync(process.execPath, ['scripts/mcp-call.mjs', 'tools/generate.mjs', 'collect_videos', '{"wait_seconds":60}'], {cwd:ROOT, encoding:'utf8', timeout:120_000, env});
  assert.match(r.stdout, /续跑/u, r.stdout + r.stderr);
  const reqs = requests();
  assert.ok(!reqs.some(x => x.method === 'POST'), '没有重交');
  assert.ok(reqs.some(x => x.url === `${BASE}/tasks/wan-task-1` && x.auth === '假 Key'));
  const [entry] = JSON.parse(fs.readFileSync(path.join(st, 'ledger.json'), 'utf8')).entries;
  assert.deepEqual({status:entry.status, actual:entry.actualYuan}, {status:'done', actual:2.4});
  c.cleanup();
});

test('万相：查任务时报 DataInspectionFailed（输出不合规）——错误码带上、按已失败记账、交回导演', async () => {
  const {c, st, env} = setup('wan-inspect', 'task-inspect');
  const {out, err} = await calls(env, [['generate_videos', {items:[{shot_id:'shot_001', prompt:'暖光书桌前写字', why:'测试'}]}], ['collect_videos', {wait_seconds:90}]]);
  assert.match(out[1], /失败[\s\S]*DataInspectionFailed/u, out.join('\n') + err);
  const [entry] = JSON.parse(fs.readFileSync(path.join(st, 'ledger.json'), 'utf8')).entries;
  assert.equal(entry.status, 'failed');
  c.cleanup();
});

test('万相：交任务就报欠费——不当限流干等，直接交回并写明要去控制台处理', async () => {
  const {c, env} = setup('wan-arrearage', 'submit-arrearage');
  const {out, err} = await calls(env, [['generate_videos', {items:[{shot_id:'shot_001', prompt:'暖光书桌前写字', why:'测试'}]}], ['collect_videos', {wait_seconds:60}]]);
  assert.match(out[1], /欠费[\s\S]*控制台处理/u, out.join('\n') + err);
  c.cleanup();
});

test('拒绝码分类：万相（百炼）的码和 Seedance 的都认', () => {
  const k = m => classifyRefusal(m)?.kind ?? null;
  // 万相
  assert.equal(k('SEEDANCE_API_400:IPInfringementSuspect:Input data is suspected of being involved in IP infringement.'), 'copyright');
  assert.equal(classifyRefusal('IPInfringementSuspect：Input data is suspected of being involved in IP infringement.').input, true);
  assert.equal(k('SEEDANCE_API_400:DataInspectionFailed:Input image data may contain inappropriate content.'), 'reference-image');
  assert.equal(k('DataInspectionFailed：Output data may contain inappropriate content.'), null, '输出不合规交回导演改描写');
  assert.equal(k('SEEDANCE_API_400:DataInspectionFailed:Input data may contain inappropriate content.'), null, '说不清是文字还是图的，交回导演');
  assert.equal(k('SEEDANCE_API_429:Throttling.RateQuota:Requests rate limit exceeded, please try again later.'), 'rate-limit');
  assert.equal(k('SEEDANCE_API_429:Throttling.Concurrency:Too many concurrent requests.'), 'rate-limit');
  assert.equal(k('SEEDANCE_API_503:ServiceUnavailable:Too many requests. Your requests are being throttled due to system capacity limits.'), 'rate-limit');
  assert.equal(k('SEEDANCE_API_403:Arrearage:Access denied, please make sure your account is in good standing.'), 'billing');
  assert.equal(k('SEEDANCE_API_429:BudgetLimitExceeded:The budget configured in Budget Management has been exhausted.'), 'billing');
  assert.equal(k('SEEDANCE_API_429:PrepaidBillOverdue:The prepaid bill is overdue.'), 'billing');
  assert.equal(k('SEEDANCE_API_403:AllocationQuota.FreeTierOnly:The free tier of the model has been exhausted.'), 'billing');
  assert.equal(k('SEEDANCE_API_429:Throttling.AllocationQuota:Free allocated quota exceeded.'), 'billing');
  assert.equal(k('SEEDANCE_API_429:Throttling.AllocationQuota:Allocated quota exceeded, please increase your quota limit.'), 'rate-limit');
  assert.equal(k('InternalError.Timeout：An internal timeout error has occured during execution'), null);
  // Seedance 照旧
  assert.equal(k('SEEDANCE_API_429:TooManyRequests'), 'rate-limit');
  assert.equal(k('OutputVideoSensitiveContentDetected.PolicyViolation：The request failed because the output video may be related to copyright restrictions.'), 'copyright');
});

test('万相：给导演看的手段清单和预算说明按万相写（名字、每秒价格），单段秒数照 3050 生成库，不再写 token 单价', () => {
  const {c, env} = setup('wan-means', 'ok');
  const call = (file, tool) => spawnSync(process.execPath, ['scripts/mcp-call.mjs', file, tool, '{}'], {cwd:ROOT, encoding:'utf8', timeout:120_000, env});
  const means = call('tools/means.mjs', 'list_means').stdout;
  assert.match(means, /万相 生成视频/u, means.slice(0, 600));
  assert.match(means, /单段 2–30 秒/u, '秒数照 3050 生成库按万相收的'); assert.match(means, /约 0\.6 元\/秒（按生成秒数计费）/u); assert.match(means, /万相 单段不超过 30 秒/u);
  assert.doesNotMatch(means, /Seedance 单段/u);
  const budget = call('tools/ledger.mjs', 'budget_status').stdout;
  assert.match(budget, /万相按生成秒数计费，约 0\.60 元\/秒/u, budget);
  c.cleanup();
});

test('万相：中断时在途的叠层视频（任务号记在 jobKey 下），续跑按任务号和记下的模型、地址接着查，不重交', () => {
  const {c, st, env, requests} = setup('wan-recover-layer', 'ok');
  const key = 'shot_001@layer#t1';
  write(path.join(st, 'generation-jobs.json'), {[key]:{status:'running', isRedo:false, submittedAt:Date.now(), finishedAt:null, collected:false, error:null}});
  write(path.join(st, 'ledger.json'), {entries:[{id:'sd-9', shotId:'shot_001', seconds:4, model:'wan3.0-video', estimateYuan:2.4, status:'reserved', at:new Date().toISOString()}]});
  write(path.join(st, 'generations.jsonl'), JSON.stringify({shotId:'shot_001', jobKey:key, asLayer:true, prompt:'叠层画面', duration:4, why:'测试', ledgerId:'sd-9', model:'wan3.0-video', baseUrl:BASE, remoteTaskId:'wan-task-7', status:'submitted'}) + '\n');
  const r = spawnSync(process.execPath, ['scripts/mcp-call.mjs', 'tools/generate.mjs', 'collect_videos', '{"wait_seconds":60}'], {cwd:ROOT, encoding:'utf8', timeout:120_000, env});
  assert.match(r.stdout, /续跑/u, r.stdout + r.stderr);
  const reqs = requests();
  assert.ok(!reqs.some(x => x.method === 'POST'), '没有重交');
  assert.ok(reqs.some(x => x.url === `${BASE}/tasks/wan-task-7` && x.auth === '假 Key'));
  const vids = fs.readdirSync(path.join(st, 'videos')).map(f => JSON.parse(fs.readFileSync(path.join(st, 'videos', f), 'utf8')));
  assert.deepEqual(vids.map(v => [v.jobKey, v.asLayer, v.remoteTaskId]), [[key, true, 'wan-task-7']]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(st, 'ledger.json'), 'utf8')).entries[0].status, 'done');
  c.cleanup();
});

test('单段生成秒数只认 3050 生成库一处：照它的 seedanceTiming 试出范围；库放宽了这里跟着变', async () => {
  const {secondsRange} = await import('../tools/lib/video-model.mjs');
  process.env.AGENT_ENV_FILE ||= path.join(ROOT, 'environment.json');
  const real = await secondsRange();
  const lib = await import(new URL('../../case-driven-studio/pipeline-studio/lib/seedance-video.mjs', import.meta.url).href).catch(() => null);
  if (lib) { assert.doesNotThrow(() => lib.seedanceTiming({timeline:{fps:30, totalFrames:30}}, real.min)); assert.throws(() => lib.seedanceTiming({timeline:{fps:30, totalFrames:30}}, real.min - 1)); }
  assert.ok(real.min >= 1 && real.max >= real.min, JSON.stringify(real));
});
