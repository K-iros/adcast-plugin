// 单测（v2.9.16、v2.9.17）：全片总纲按块，拆解和生成同一套。案例只给脚本、画面两块的短版（没有就说没有，不拿原字段拼）；本片老版本总纲也能读；
// 存总纲按块查（少了要的块拒绝；脚本总纲、分镜与画面总纲按项写、超字数退回并说清哪一项太长）；第 1 步起记自评要写 outline_check（代码只查写没写）；对照工具最上面带总纲这一块。不调模型、不花钱。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {caseOutlineBlocks, ourOutlineBlocks, blocksMarkdown, blocksObject, filmProblems, filmHints, itemCounts} from '../tools/lib/outline-blocks.mjs';

const SCRIPT = {structure:'1 钩子 → 2 痛点 → 3 方法 → 4 收口', persuasionAndEmotion:'先戳痛再给解法，情绪先压后扬', narration:'过来人对学生说，毒舌热心', hookCloseRhythm:'开头反常识狠话，结尾引导评论区，前快后稳'};
const PICTURE = {strategy:'黑底居中梗图当主骨架，证据用真实素材', structure:[{paragraphs:[1], pictures:'梗图放大情绪'}, {paragraphs:[2], pictures:'实拍和截图做证据'}], mix:'梗图六成、实拍两成、截图两成', cutRule:'按意群硬切，平均每个画面约两秒', style:'粗粝手工感，高反差'};

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const ENV = JSON.parse(fs.readFileSync(path.join(ROOT, 'environment.json'), 'utf8'));

test('案例总纲：新短字段直接用；脚本和画面没有短版就说没有，不拿说服路线、切镜这些原字段拼', () => {
  const fresh = caseOutlineBlocks({film:{creativeStrategy:'打法甲', scriptOutline:SCRIPT, pictureOutline:PICTURE, packagingOutline:{text:'包装丁'}, music:{bgm:{present:false}}}});
  const by = Object.fromEntries(fresh.map(b => [b.key, b]));
  assert.equal(by.creativeStrategy.内容, '打法甲');
  assert.match(by.script.内容, /^结构：1 钩子 → 2 痛点/u); assert.match(by.script.内容, /\n讲述口吻：过来人/u);
  assert.match(by.pictureAndStoryboard.内容, /按结构的画面走法：第 1 段：梗图放大情绪；第 2 段：实拍/u);
  const real = caseOutlineBlocks({film:{scriptOutline:SCRIPT, pictureOutline:{strategy:'甲', structure:[{paragraphs:['p01', 'p02'], pictures:'梗图演痛点'}], mix:'黑底梗图 71% / 数字凭证 29%', cutRule:'硬切，平均每个画面 2.6 秒', style:'粗粝'}}}).find(b => b.key === 'pictureAndStoryboard').内容;
  assert.match(real, /按结构的画面走法：p01、p02：梗图演痛点/u); assert.match(real, /画面组合：黑底梗图 71%/u);
  assert.equal(by.packaging.内容, '包装丁'); assert.equal(by.music.内容, '没有配乐'); assert.equal(by.script.来源, '案例总纲');
  const old = Object.fromEntries(caseOutlineBlocks({film:{persuasionRoute:[{step:'痛点', paragraphIds:['p01']}], narration:{text:'对观众说'}, cutRule:{text:'一句一切'}}, playbook:'打法戊'}).map(b => [b.key, b]));
  assert.equal(old.creativeStrategy.内容, '打法戊');
  assert.equal(old.script.来源, '缺短版'); assert.doesNotMatch(old.script.内容, /痛点|对观众说/u);
  assert.equal(old.pictureAndStoryboard.来源, '缺短版'); assert.doesNotMatch(old.pictureAndStoryboard.内容, /一句一切/u);
});
test('本片总纲：按项的块一项一行；老版本的说服路线、讲述、表现策略不再拼进块里，照实说没写（v2.9.19）', () => {
  const now = Object.fromEntries(ourOutlineBlocks({creativeStrategy:'甲', script:SCRIPT, pictureAndStoryboard:PICTURE, packaging:'丁', truthRules:['不编数字']}).map(r => [r.key, r.内容]));
  assert.equal(now.truthRules, '不编数字'); assert.equal(now.script.split('\n').length, 4); assert.equal(now.pictureAndStoryboard.split('\n').length, 5);
  const old = Object.fromEntries(ourOutlineBlocks({persuasionRoute:'痛点 → 方法', narration:'对学生说', expression:'漫画代入为主'}).map(r => [r.key, r.内容]));
  assert.equal(old.script, '（没写）'); assert.equal(old.pictureAndStoryboard, '（没写）'); assert.equal(old.creativeStrategy, '（没写）');
  const md = blocksMarkdown({creativeStrategy:'甲', packaging:'丁', script:SCRIPT}, ['packaging', 'script']);
  assert.match(md, /包装总纲\*\*：丁/u); assert.match(md, /- \*\*脚本总纲\*\*\n  - 结构：/u); assert.doesNotMatch(md, /全片创意策略/u);
  assert.deepEqual(blocksObject({creativeStrategy:'甲', packaging:'丁'}, ['creativeStrategy', 'packaging']), {全片创意策略:'甲', 包装总纲:'丁'});
});
test('存总纲按块查：少了要的块报出来；脚本和画面要按项写、超字数退回并说清超多少、哪一项最长；走法每组限字；其他块太长只提示', () => {
  const miss = filmProblems({creativeStrategy:'甲', script:SCRIPT});
  assert.ok(miss.some(x => /分镜与画面总纲/u.test(x)) && miss.some(x => /包装总纲/u.test(x)) && miss.some(x => /真实性底线/u.test(x)));
  const ok = {creativeStrategy:'甲', script:SCRIPT, pictureAndStoryboard:PICTURE, packaging:'丁', truthRules:['戊']};
  const paras = [{no:1}, {no:2}];
  assert.deepEqual(filmProblems(ok, paras), []);
  assert.ok(filmProblems(ok, [{no:1}, {no:2}, {no:3}]).some(x => /盖满全部段（1、2、3），现在是 1、2/u.test(x)));
  assert.ok(filmProblems({...ok, pictureAndStoryboard:{...PICTURE, structure:['一句话']}}).some(x => /每组 \{paragraphs/u.test(x)));
  assert.ok(filmProblems({...ok, script:'一整段'}).some(x => /要按项分开写/u.test(x)));
  assert.ok(filmProblems({...ok, script:{...SCRIPT, narration:''}}).some(x => /少了：讲述口吻/u.test(x)));
  const long = {...SCRIPT, structure:'结'.repeat(230)}, {total} = itemCounts('script', long);
  const p = filmProblems({...ok, script:long}).find(x => /脚本总纲/u.test(x));
  assert.match(p, new RegExp(`${total} 字，上限 200 字，超了 ${total - 200} 字`, 'u')); assert.match(p, /最长的是「结构」/u);
  const g = filmProblems({...ok, pictureAndStoryboard:{...PICTURE, structure:[{paragraphs:[1], pictures:'短句'}, {paragraphs:[2], pictures:'长'.repeat(30)}]}});
  assert.ok(g.some(x => /第 2 组（第 2 段） 30 字，每组不超过 25 字/u.test(x)));
  // 数法和拆解那边一样：去掉空白，段号也算
  assert.equal(itemCounts('pictureAndStoryboard', {structure:[{paragraphs:[1], pictures:'一二 三'}, {paragraphs:[12], pictures:'四五'}]}).items.find(i => i.key === 'structure').n, 8);
  assert.equal(filmHints({music:'字'.repeat(600)}).length, 1);
  assert.equal(filmHints({packaging:'字'.repeat(600)}).length, 0, '包装总纲有硬上限（v2.9.32），超了由 filmProblems 退回，不再只提示');
  assert.equal(filmHints({script:{structure:'字'.repeat(600)}}).length, 0);
});
// 用一条登记了的案例和产品跑真实工具（只读案例，写临时目录）
const caseId = Object.keys(ENV.cases)[0], productId = Object.keys(ENV.products)[0];
function tool(dir, file, name, args) {
  const r = spawnSync(process.execPath, ['scripts/mcp-call.mjs', `tools/${file}.mjs`, name, JSON.stringify(args)], {cwd:ROOT, encoding:'utf8', timeout:120_000, env:{...process.env, AGENT_RUN_DIR:dir, AGENT_FILM_DIR:dir}});
  const t = r.stdout, i = t.indexOf('{'), j = t.lastIndexOf('}');
  let json = null; try { json = i >= 0 ? JSON.parse(t.slice(i, j + 1)) : null; } catch {}
  return {text:t + r.stderr, json};
}

test('工具：存总纲按块、读总纲按块、第 1 步起自评要写 outline_check、对照工具最上面带总纲这一块', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-outline-'));
  fs.mkdirSync(path.join(dir, 'state'), {recursive:true});
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', caseId, product:productId, steps:[0, 2]}}));
  const ov = tool(dir, 'case', 'case_overview', {}).json;
  assert.equal(ov.案例总纲.length, 5);
  const pid = ov.段落 ? (ov.段落[0]?.id || ov.段落[0]?.段) : 'p01';
  const para = {no:1, role:'钩子', mainIdea:'主旨', caseParagraphs:[pid], visualMix:[{genre:'实拍', share:1}], compositionDirection:'视频底为主'};
  const bad = tool(dir, 'workspace', 'save_outline', {why:'初稿', outline:{film:{creativeStrategy:'甲', script:'乙'}, paragraphs:[para]}});
  assert.match(bad.text, /总纲没存/u); assert.match(bad.text, /包装总纲/u);
  const film = {creativeStrategy:'甲打法', script:SCRIPT, pictureAndStoryboard:{...PICTURE, structure:[{paragraphs:[1], pictures:'梗图放大情绪'}]}, packaging:'丁包装', music:'轻配乐', truthRules:['不编数字']};
  const ok = tool(dir, 'workspace', 'save_outline', {why:'初稿', outline:{film, paragraphs:[para]}});
  assert.match(ok.text, /总纲第 1 版/u);
  assert.match(tool(dir, 'workspace', 'read_outline', {}).json.全片总纲.分镜与画面总纲, /^画面总策略：黑底居中/u);
  const tooLong = tool(dir, 'workspace', 'save_outline', {why:'改', outline:{film:{...film, pictureAndStoryboard:{...film.pictureAndStoryboard, strategy:'策'.repeat(420)}}, paragraphs:[para]}});
  assert.match(tooLong.text, /总纲没存/u); assert.match(tooLong.text, /最长的是「画面总策略」/u);
  const co = tool(dir, 'compare', 'compare_outline', {}).json;
  assert.equal(co.全片总纲并排[0].块, '全片创意策略'); assert.equal(co.全片总纲并排[0].本片, '甲打法'); assert.ok(co.全片总纲并排[0].案例);
  fs.writeFileSync(path.join(dir, 'state', 'shots.json'), JSON.stringify({fps:30, shots:[{id:'shot_001', paragraph:1, text:'测试', startFrame:0, endFrame:60, seconds:2}]}));
  const cf = tool(dir, 'compare', 'compare_film', {}).json;
  assert.equal(Object.keys(cf)[0], '总纲这一块'); assert.equal(cf.总纲这一块.包装总纲, '丁包装'); assert.equal(cf.总纲这一块.配乐, '轻配乐');
  const noCheck = tool(dir, 'workspace', 'record_review', {step:2, round:1, gaps:[]});
  assert.match(noCheck.text, /outline_check/u);
  assert.ok(!fs.existsSync(path.join(dir, 'state', 'self-reviews.jsonl')));
  tool(dir, 'workspace', 'record_review', {step:0, round:1, gaps:[]});
  tool(dir, 'workspace', 'record_review', {step:2, round:1, gaps:[], outline_check:'和分镜与画面总纲对得上'});
  const rows = fs.readFileSync(path.join(dir, 'state', 'self-reviews.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(rows.length, 2); assert.equal(rows[1].outlineCheck, '和分镜与画面总纲对得上');
  fs.rmSync(dir, {recursive:true, force:true});
});
