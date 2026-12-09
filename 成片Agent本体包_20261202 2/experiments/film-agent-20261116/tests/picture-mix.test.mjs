// 单测（v2.9.21）：全片画面占比——总纲“画面组合”那行、各段 visualMix、分镜实际，同一个口径对一次，只提示不拦。
// 口径和拆解端一样：每镜一个主画面类型（第一个画面底的题材），按整镜秒数算。不调模型、不花钱。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {parseMixLine, outlineMixLine, weightedMix, outlineMixHints, actualMix, filmMixTable} from '../tools/lib/picture-mix.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ENV = JSON.parse(fs.readFileSync(path.join(ROOT, 'environment.json'), 'utf8'));
const FILM = {pictureAndStoryboard:{strategy:'甲', structure:[{paragraphs:[1, 2], pictures:'乙'}], mix:'梗图 70% / 实拍 30%', cutRule:'丙', style:'丁'}};
const PARAS = [{no:1, visualMix:[{genre:'梗图', share:0.8}, {genre:'实拍', share:0.2}]}, {no:2, visualMix:[{genre:'梗图', share:0.4}, {genre:'实拍', share:0.6}]}];
const row = (genre, ...more) => ({plan:{elements:[{layer:'底', kind:'图片', genre}, ...more.map(g => ({layer:'底', kind:'图片', genre:g, at:'换'}))]}});

test('画面组合那行拆成类型和占比；文字版从“画面组合：”那行取', () => {
  assert.deepEqual(parseMixLine('黑底梗图 71% / 数字凭证12%、实拍物证 9%'), [{name:'黑底梗图', share:0.71}, {name:'数字凭证', share:0.12}, {name:'实拍物证', share:0.09}]);
  assert.equal(outlineMixLine(FILM), '梗图 70% / 实拍 30%');
  assert.equal(outlineMixLine({pictureAndStoryboard:'画面总策略：甲\n画面组合：梗图 70% / 实拍 30%'}), '梗图 70% / 实拍 30%');
});

test('存总纲：各段 visualMix 按秒数加权和画面组合那行差 5 个点以上提示，叫法对不上也提示；对得上不提示', () => {
  // 第 1 段 30 秒、第 2 段 10 秒：梗图 = (0.8×30 + 0.4×10) / 40 = 70%，正好对上
  assert.deepEqual(outlineMixHints(FILM, PARAS, p => (p.no === 1 ? 30 : 10)), []);
  // 两段一样长：梗图 60%，比 70% 少 10 个点
  const h = outlineMixHints(FILM, PARAS, () => 10);
  assert.equal(h.length, 1); assert.match(h[0], /「梗图」画面组合写 70%，各段 visualMix 按秒数加权是 60%，差 10 个点/u); assert.match(h[0], /只提示，不拦/u);
  const names = outlineMixHints({pictureAndStoryboard:{...FILM.pictureAndStoryboard, mix:'黑底梗图 70% / 实拍 30%'}}, PARAS, () => 10);
  assert.match(names[0], /「黑底梗图」70%，各段 visualMix 里没有这个叫法/u); assert.match(names[0], /有「梗图」（加权 60%），画面组合那行没写/u);
  assert.deepEqual(weightedMix(PARAS, () => 0), {}, '没有秒数就不比');
});

test('分镜实际：每镜一个主画面（第一个底），按整镜秒数；全片表标出偏得最多的段', () => {
  const shots = [{id:'a', paragraph:1, seconds:3}, {id:'b', paragraph:1, seconds:1}, {id:'c', paragraph:2, seconds:2}, {id:'d', paragraph:2, seconds:2}, {id:'e', paragraph:2, seconds:1}];
  const rows = {a:row('梗图', '实拍'), b:row('实拍'), c:row('实拍'), d:row('实拍'), e:{}};
  const a = actualMix(shots, id => rows[id]);
  assert.equal(a.全片.梗图, 3 / 8, '换底的镜头整镜算第一个底'); assert.equal(a.每段[2].实拍, 1); assert.deepEqual(a.missing, ['e']);
  const t = filmMixTable({film:FILM, paragraphs:PARAS, shots, rowOf:id => rows[id]});
  assert.match(t.全片画面占比.实际, /^实拍 63% \/ 梗图 38%$/u);
  assert.equal(t.全片画面占比.总纲画面组合那行, '梗图 70% / 实拍 30%');
  assert.match(t.全片画面占比.和总纲差得最多, /「(梗图|实拍)」(少|多) 33 个点/u);
  // 第 2 段梗图少 40、实拍多 40，一样大，标哪个都对
  assert.match(t.每段[1].偏得最多, /^「(梗图」少|实拍」多) 40 个点$/u);
  assert.equal(t.偏得多的段.length, 1); assert.match(t.偏得多的段[0], /^第 2 段：/u);
  assert.match(t.没算的镜头, /^e（/u); assert.match(t.口径, /第一个画面底的题材/u);
});

test('工具：存总纲时画面组合那行由代码按各段算好填上（v3.0）；compare_storyboard 不给 paragraph 出全片画面占比表', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-mix-')), st = path.join(dir, 'state');
  fs.mkdirSync(path.join(st, 'docs'), {recursive:true});
  const caseId = Object.keys(ENV.cases)[0];
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', caseId, product:Object.keys(ENV.products)[0], steps:[0, 2]}}));
  const call = (file, name, args) => { const r = spawnSync(process.execPath, ['scripts/mcp-call.mjs', `tools/${file}.mjs`, name, JSON.stringify(args)], {cwd:ROOT, encoding:'utf8', timeout:120_000, env:{...process.env, AGENT_RUN_DIR:dir, AGENT_FILM_DIR:dir}});
    const t = r.stdout; try { return JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)); } catch { return {text:t + r.stderr}; } };
  const pid = JSON.parse(fs.readFileSync(path.resolve(ROOT, ENV.cases[caseId].dir, 'case.json'), 'utf8')).caseCard.paragraphs[0].id;
  const para = no => ({no, role:'段', mainIdea:'主旨', caseParagraphs:[pid], compositionDirection:'视频底为主', visualMix:no === 1 ? PARAS[0].visualMix : PARAS[1].visualMix});
  const film = {creativeStrategy:'甲', script:{structure:'1 立威 → 2 收口', persuasionAndEmotion:'乙', narration:'丙', hookCloseRhythm:'丁'},
    pictureAndStoryboard:{...FILM.pictureAndStoryboard, structure:[{paragraphs:[1, 2], pictures:'乙'}], mix:'梗图 75% / 实拍 25%'}, packaging:'戊', truthRules:['不编数字']};
  const saved = call('workspace', 'save_outline', {why:'初稿', outline:{film, paragraphs:[para(1), para(2)]}});
  assert.match(saved.已存, /总纲第 1 版/u);
  // v3.0（D1）：画面组合那行不再只提示对不上，而是代码按各段 visualMix 和秒数算好填上（原来写的照录在返回里）
  assert.match(saved.画面组合 || '', /梗图 60% \/ 实拍 40%（原来写的「梗图 75% \/ 实拍 25%」）/u, JSON.stringify(saved));
  assert.ok(!(saved.提示_不拦 || []).some(x => /画面组合写/u.test(x)), '填好以后两边对得上，不再提示');
  fs.writeFileSync(path.join(st, 'shots.json'), JSON.stringify({fps:30, shots:[{id:'shot_001', paragraph:1, text:'一', startFrame:0, endFrame:90, seconds:3}, {id:'shot_002', paragraph:2, text:'二', startFrame:90, endFrame:150, seconds:2}]}));
  fs.writeFileSync(path.join(st, 'docs', 'storyboard.json'), JSON.stringify({version:1, shots:{shot_001:row('梗图'), shot_002:row('实拍')}}));
  const t = call('compare', 'compare_storyboard', {});
  assert.equal(t.全片画面占比.实际, '梗图 60% / 实拍 40%'); assert.equal(t.每段.length, 2); assert.ok(t.总纲这一块?.分镜与画面总纲);
  fs.rmSync(dir, {recursive:true, force:true});
});
