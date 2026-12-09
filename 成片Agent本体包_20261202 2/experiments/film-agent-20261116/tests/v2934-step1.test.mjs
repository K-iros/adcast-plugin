// 单测（v2.9.34 第 1 步不设导演审稿）：写手存稿时代码当场查（段数、事实编号、资料外数字人名、总字数），不过就退回；
// 过了代码按写手实际用到的事实同步总纲（存成新版，by = 代码按脚本同步，第 0 步关口仍按导演那版算）；交付关口第 1 步不要导演的对照自评。中性假数据，不配音。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-step1-')), st = path.join(dir, 'state');
fs.mkdirSync(path.join(st, 'docs'), {recursive:true});
const productFile = path.join(dir, 'product.json');
fs.writeFileSync(productFile, JSON.stringify({name:'测试产品', product:'一门测试课', facts:[{id:'F1', text:'课程一共 12 节'}, {id:'F2', text:'主讲是李明老师'}], rules:[]}));
const envObj = JSON.parse(fs.readFileSync(path.join(ROOT, 'environment.json'), 'utf8'));
envObj.products = {'p-test':{file:productFile}}; envObj.cases = {};
const envFile = path.join(dir, 'environment.json'); fs.writeFileSync(envFile, JSON.stringify(envObj));
fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', product:'p-test', targetSeconds:20, steps:[0, 2]}}));
const outlineV1 = {version:1, at:'2026-01-01T00:00:00.000Z', by:'导演', directorAt:'2026-01-01T00:00:00.000Z', film:{creativeStrategy:'一句打法'},
  paragraphs:[{no:1, role:'开场', mainIdea:'抓人', caseParagraphs:['p01'], facts:['F1']}, {no:2, role:'收口', mainIdea:'行动', caseParagraphs:['p02'], facts:[]}]};
fs.writeFileSync(path.join(st, 'docs', 'outline.json'), JSON.stringify(outlineV1));
process.env.AGENT_ENV_FILE = envFile; process.env.AGENT_RUN_DIR = dir; process.env.AGENT_FILM_DIR = dir;
const C = await import('../tools/lib/script-check.mjs');
const D = await import('../tools/lib/delivery.mjs');

// 目标 20 秒，没有案例时按每秒 6.3 字：约 126 字，113–139 字以外只标出来
const words = n => '这是一句测试口播'.repeat(Math.ceil(n / 8)).slice(0, n);
const good = [`课程一共十二节，${words(60)}`, words(60)];

test('存稿只核对段数；总字数偏离只标出来、不退回（v2.9.37）', () => {
  assert.deepEqual(C.charTarget(), {seconds:20, cps:6.3, target:126, lo:113, hi:139});
  assert.deepEqual(C.scriptProblems({texts:good}), []);
  assert.match(C.scriptProblems({texts:[words(40), words(40), words(46)]}).join(), /总纲定了 2 段.*你交了 3 段/u);
  assert.deepEqual(C.scriptProblems({texts:[words(40), words(40)]}), [], '字数少不退回');
  assert.match(C.scriptNotes({texts:[words(40), words(40)]}).join(), /总字数 80，目标约 126.*偏出 10% 以上/u);
  assert.deepEqual(C.scriptNotes({texts:good}), []);
});

test('代码不查事实：资料外的数字、人名和对不上的事实编号都不退回；资料里没有的编号不同步进总纲（v2.9.37）', () => {
  const texts = [`课程一共十二节，例题算到99，张三也这么做，${words(50)}`, words(60)];
  assert.deepEqual(C.scriptProblems({texts}), []);
});

function writerSave(args) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, 'tools/shots.mjs')], {cwd:ROOT, env:{...process.env, AGENT_NAME:'script-writer#01'}, stdio:['pipe', 'pipe', 'inherit']});
    let buf = '';
    child.stdout.on('data', d => { buf += d; for (const line of buf.split('\n').slice(0, -1)) { const m = JSON.parse(line); if (m.id === 1) child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:2, method:'tools/call', params:{name:'set_script', arguments:args}})}\n`); if (m.id === 2) { child.kill(); resolve(m.result); } } buf = buf.split('\n').at(-1); });
    child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:1, method:'initialize', params:{protocolVersion:'2025-06-18'}})}\n`);
  });
}
const text = r => (r.content || []).map(c => c.text).join('\n');

test('写手存稿：不过当场退回、不存；过了存稿，代码按实际用到的事实同步总纲（新版不经导演）', async () => {
  const bad = await writerSave({paragraphs:[words(40), words(40), words(46)], facts:[[], [], []]});
  assert.ok(bad.isError); assert.match(text(bad), /脚本没存，改好再存/u);
  assert.ok(!fs.existsSync(path.join(st, 'script.json')));
  const ok = await writerSave({paragraphs:good, facts:[['F1'], ['F2', 'F9']]});
  assert.ok(!ok.isError, text(ok)); assert.match(text(ok), /代码按脚本同步成第 2 版（第 2 段的事实）/u);
  const script = JSON.parse(fs.readFileSync(path.join(st, 'script.json'), 'utf8')), outline = JSON.parse(fs.readFileSync(path.join(st, 'docs', 'outline.json'), 'utf8'));
  assert.equal(script.checks.passed, true); assert.equal(script.outlineVersion, 2, '脚本依据同步后的那版，不算过期');
  assert.equal(outline.by, '代码按脚本同步'); assert.equal(outline.paragraphs[0].facts.join(), 'F1');
  assert.equal(outline.directorAt, outlineV1.at, '第 0 步按导演那版算');
  assert.equal(D.lastProductAt(0), outlineV1.at);
  assert.deepEqual(outline.paragraphs[1].facts, ['F2'], '资料里没有的 F9 不同步进总纲');
  assert.match(C.scriptSummary(), /2 段.*存稿时的代码检查：段数和总纲一致.*第 2 版.*这次不配音.*直接切镜/su);
});

test('交付关口：写手写脚本时第 1 步不要导演的对照自评，只看存稿过了检查', () => {
  assert.deepEqual(D.deliveryGaps([1]), []);
  const f = path.join(st, 'script.json'), s = JSON.parse(fs.readFileSync(f, 'utf8'));
  fs.writeFileSync(f, JSON.stringify({...s, checks:undefined}));
  assert.match(D.deliveryGaps([1]).join(), /没经过写手存稿时的代码检查/u);
});

test('脚本交给写手写时，导演的工具列表里没有 compare_script（v2.9.39，改成工具限制）；别的身份照常有', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-step1-cmp-'));
  fs.mkdirSync(path.join(d, 'state'), {recursive:true});
  fs.writeFileSync(path.join(d, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', product:'p-test', steps:[0, 2]}}));
  const toolsAs = agent => new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, 'tools/compare.mjs')], {cwd:ROOT, env:{...process.env, AGENT_ENV_FILE:envFile, AGENT_RUN_DIR:d, AGENT_FILM_DIR:d, AGENT_NAME:agent}, stdio:['pipe', 'pipe', 'ignore']});
    let buf = '';
    child.stdout.on('data', x => { buf += x; for (const line of buf.split('\n').slice(0, -1)) { const m = JSON.parse(line); if (m.id === 1) child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:2, method:'tools/list', params:{}})}\n`); if (m.id === 2) { child.kill(); resolve(m.result.tools.map(t => t.name)); } } buf = buf.split('\n').at(-1); });
    child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:1, method:'initialize', params:{protocolVersion:'2025-06-18'}})}\n`);
  });
  const director = await toolsAs('导演'), other = await toolsAs('selftest');
  assert.ok(!director.includes('compare_script'), director.join(','));
  assert.ok(director.includes('compare_storyboard'), '别的对照工具照常给');
  assert.ok(other.includes('compare_script'));
  fs.rmSync(d, {recursive:true, force:true});
});

test('稿子里有数字和字母：后台配好的配音按原稿比对得上，镜头照原稿切能对上念法（v2.9.37）', async () => {
  const V = await import('../tools/lib/voice-cache.mjs'), {spokenForm, matchShotTexts} = await import('../tools/lib/spoken.mjs');
  const script = ['一共12节课，用A方法。', '第二段讲2025年的变化。'];
  const spoken = script.map(spokenForm);
  assert.notEqual(spoken.join(), script.join(), '念法转换真的改了字');
  // 配音记录：paragraphs 是念法（配音、对齐用），scriptParagraphs 是配音用的原稿
  fs.writeFileSync(path.join(st, 'script.json'), JSON.stringify({version:9, paragraphs:script}));
  fs.writeFileSync(path.join(st, 'voice.json'), JSON.stringify({paragraphs:spoken, scriptParagraphs:script}));
  assert.equal(V.voiceScriptDiff(), null); assert.equal(V.voiceMatchesScript(), true);
  // 导演照原稿切镜（数字、字母原样），代码逐镜转成念法对上配音
  const shots = [{paragraph:1, text:'一共12节课，'}, {paragraph:1, text:'用A方法。'}, {paragraph:2, text:'第二段讲2025年的变化。'}];
  assert.deepEqual(matchShotTexts(shots, spoken), []);
  assert.equal(shots.map(x => x.text).join(''), spoken.join(''));
  // 数字被切在两镜中间：说清楚
  assert.match(matchShotTexts([{paragraph:1, text:'一共1'}, {paragraph:1, text:'2节课，用A方法。'}, {paragraph:2, text:script[1]}], spoken).join(), /被切在两镜中间/u);
  // 稿子真改了：说清是哪段、哪几个字
  fs.writeFileSync(path.join(st, 'script.json'), JSON.stringify({version:10, paragraphs:['一共12节课，用A方法。', '第二段讲2026年的变化。']}));
  const d = V.voiceScriptDiff();
  assert.match(d.说明, /第 2 段第 8 个字起不一样/u); assert.match(d.脚本, /2026/u); assert.match(d.配音用的稿子, /2025/u);
  // 旧的配音记录没存原稿：按念法比（兼容）
  fs.writeFileSync(path.join(st, 'script.json'), JSON.stringify({version:9, paragraphs:script}));
  fs.writeFileSync(path.join(st, 'voice.json'), JSON.stringify({paragraphs:spoken}));
  assert.equal(V.voiceMatchesScript(), true);
});

test.after(() => fs.rmSync(dir, {recursive:true, force:true}));
