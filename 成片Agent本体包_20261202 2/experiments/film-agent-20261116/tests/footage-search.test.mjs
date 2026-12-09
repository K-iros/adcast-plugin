// 单测（v3.3 素材搜索，tools/lib/footage-search.mjs）：分组、列表、搜索的返回和退路。中性假数据，不联网、不调 Codex。
import test from 'node:test';
import assert from 'node:assert/strict';
import {FIELDS_VERSION, TYPES, UNTYPED, searchText, noteOf, recall, readRerank, rowOf, fitBudget, groupsView, listView, searchView, meaningfulName, TOOL_DEFS, OUTPUT_BUDGET} from '../tools/lib/footage-search.mjs';

const clip = (id, name, {kind = 'image', summary, caption = '', fields = null, seconds = null} = {}) => ({clipId:id, originalName:name, kind, width:1280, height:720, durationSeconds:seconds,
  analysis:{summary, segments:[{caption}], ...(fields ? {fields, fieldsVersion:FIELDS_VERSION} : {})}});
const F = (types, subject, domain = '', visibleText = []) => ({types, subject, domain, people:{identity:'无', face:'无人'}, visibleText, uses:['证明效果']});
const LIB = [
  clip('c1', '资料/甲类海报/001.png', {summary:'一张红色成果海报，写着某某 98 分', caption:'红底金字海报，中间是分数', fields:F(['效果或结果证明', '宣传海报物料'], '成果海报', '甲类', ['98分', '报名：甲类'])}),
  clip('c2', '资料/乙类海报/002.png', {summary:'一张蓝色成果海报，写着某某 95 分', caption:'蓝底海报', fields:F(['效果或结果证明'], '成果海报', '乙类', ['95分'])}),
  clip('c3', 'IMG_0001.MOV', {kind:'video', seconds:8, summary:'一个人戴耳机坐在桌前用手写板', caption:'桌前操作手写板，屏幕上是课件', fields:F(['真人使用或操作过程'], '戴耳机操作手写板的人')}),
  clip('c4', 'IMG_0002.jpg', {summary:'聊天记录截图，对方说谢谢', caption:'手机聊天界面，几条感谢留言', fields:F(['用户评价截图'], '聊天感谢截图', '甲类', ['谢谢'])}),
  clip('c5', 'old/5.jpg', {summary:'桌上摆着一瓶透明液体'}), // 老素材，没有字段
];

test('搜的文字：描述 + 每段描述 + 画面文字 + 客户说明（往上找上一级文件夹），不含文件名', () => {
  const t = searchText(LIB[0], {资料:'这批是活动物料'});
  assert.match(t, /红色成果海报/u); assert.match(t, /画面文字：98分/u); assert.match(t, /客户说明：这批是活动物料/u);
  assert.doesNotMatch(t, /001\.png|甲类海报/u);
  assert.equal(noteOf(LIB[0], {'资料/甲类海报':'近', 资料:'远'}), '近');
  assert.equal(noteOf(LIB[2], {资料:'远'}), '');
});

test('文件名打乱不影响召回；kind 是硬条件，type 只往前挪不筛掉', () => {
  const renamed = LIB.map((c, i) => ({...c, originalName:`IMG_${9000 + i}${c.originalName.slice(c.originalName.lastIndexOf('.'))}`}));
  const ids = cs => recall({clips:cs, query:'成果海报 分数'}).map(x => x.id);
  assert.deepEqual(ids(renamed), ids(LIB));
  assert.deepEqual(recall({clips:LIB, query:'海报', kind:'视频'}).map(x => x.id), []);
  const withType = recall({clips:LIB, query:'手写板 海报', type:'效果或结果证明'}).map(x => x.id);
  assert.ok(withType.includes('c3'), '不是这类的也留着');
  assert.ok(withType.indexOf('c1') < withType.indexOf('c3'), '这类往前挪');
  // 类型给错、这一类又很多时，不带类型最像的那几条仍留在候选里
  const many = [...Array.from({length:45}, (_, i) => clip(`p${i}`, `x/${i}.png`, {summary:`海报 ${i}`, fields:F(['效果或结果证明'], '海报')})), clip('target', 'y.png', {summary:'评论区截图 王某 108 个方法', fields:F(['界面截图'], '评论截图')})];
  const vec = id => (id === 'target' ? [0.6, 0.8] : [1, 0]), base = {clips:many, query:'王某 108', qVec:[1, 0], vecOf:vec, type:'效果或结果证明'};
  assert.equal(recall({...base, type:null})[0].id, 'target', '不带类型时它排第一');
  assert.ok(!recall({...base, keepUntyped:0}).some(x => x.id === 'target'), '不补的话会被 45 张同类挤出前 40');
  const got = recall(base).map(x => x.id);
  assert.ok(got.includes('target'), '补进以后留在候选里'); assert.equal(got.length, 41);
});

test('向量：有就和字词两路合并；描述里没有字面重合也能靠意思召回', () => {
  const vec = {c1:[1, 0], c2:[1, 0], c3:[0, 1], c4:[0, 1], c5:[0, 1]};
  const got = recall({clips:LIB, query:'坐在电脑前讲课的场景', qVec:[0, 1], vecOf:id => vec[id]}).map(x => x.id);
  assert.equal(got[0], 'c3');
});

test('核对重排：编号要在候选里、不重复，理由截短；一个都没有又说没有才算“库里可能没有”', () => {
  const r = readRerank(['a', 'b', 'c'], {top:[{编号:'c2', 理由:'对上了'}, {编号:'c9', 理由:'不存在'}, {编号:'c2', 理由:'重复'}, {编号:'x1', 理由:'乱写'}], 库里可能没有:false});
  assert.deepEqual(r.order, ['b']); assert.equal(r.why.get('b'), '对上了'); assert.equal(r.none, false);
  assert.equal(readRerank(['a'], {top:[], 库里可能没有:true}).none, true);
  assert.throws(() => readRerank(['a'], {top:'乱'}), /格式不对/u);
});

test('search：重排的顺序和理由用上；没重排、没向量时照样给结果并写明；挑不出提示库里可能没有', async () => {
  const rerank = async ({prompt}) => { assert.match(prompt, /需求：/u); assert.doesNotMatch(prompt, /IMG_0001|001\.png/u, '候选里不给文件名'); return {top:[{编号:'c2', 理由:'第二个更对'}, {编号:'c1', 理由:'也行'}], 库里可能没有:false}; };
  const embed = async texts => texts.map(() => [1, 0]);
  const a = await searchView(LIB, {query:'成果海报'}, {rerank, embed, smallLibrary:0});
  assert.equal(a.素材[0].为什么在前面, '第二个更对'); assert.ok(!a.说明);
  const b = await searchView(LIB, {query:'成果海报'}, {rerank:async () => { throw new Error('断了'); }, embed:async () => { throw new Error('没网'); }, smallLibrary:0});
  assert.ok(b.素材.length > 0); assert.match(b.说明, /向量服务连不上/u); assert.match(b.说明, /没重排/u);
  const c = await searchView(LIB, {query:'成果海报'}, {rerank:async () => ({top:[], 库里可能没有:true}), embed, smallLibrary:0});
  assert.match(c.提示, /库里可能没有/u);
  const d = await searchView(LIB, {query:'完全不相干的东西 xyz'}, {});
  assert.match(d.提示, /不一定是库里没有/u, '没给向量服务：只按字词，不说库里可能没有（11/30 起）');
  await assert.rejects(() => searchView(LIB, {query:' '}, {}), /query/u);
  await assert.rejects(() => searchView(LIB, {query:'海报', type:'乱写'}, {}), /type/u);
});

test('入库预先算好的向量直接用，只给没有的算', async () => {
  const seen = [];
  await searchView(LIB, {query:'海报'}, {vectors:{c1:[1, 0], c2:[1, 0], c3:[0, 1], c4:[0, 1]}, embed:async texts => { seen.push(...texts); return texts.map(() => [1, 0]); }});
  assert.equal(seen.length, 2, '只算 c5 和问题');
});

test('返回控制在字数预算内：太长先去画面文字、再缩摘要、再少给', () => {
  const long = Array.from({length:20}, (_, i) => clip(`x${i}`, `IMG_${i}.png`, {summary:'很长的描述'.repeat(40), fields:F(['产品展示'], '产品', '', ['字'.repeat(80)])}));
  const full = {找到:20, 素材:long.map(c => rowOf(c, {why:'理由'}))};
  assert.ok(JSON.stringify(fitBudget(full)).length <= OUTPUT_BUDGET, '默认预算');
  const out = fitBudget(full, 1500);
  assert.ok(JSON.stringify(out).length <= 1500); assert.match(out.说明, /去掉了画面文字/u); assert.ok(out.素材.length >= 1 && !out.素材[0].画面文字);
});

test('groups：带这一类的都算（一个素材可算进几组，写明）、视频先举例；没字段的归“还没整理类型”；像人起的文件夹名才列出来', () => {
  const g = groupsView(LIB, {资料:'活动物料'});
  assert.deepEqual(g.组.map(x => [x.类型, x.个数]), [['真人使用或操作过程', 1], ['效果或结果证明', 2], ['用户评价截图', 1], ['宣传海报物料', 1], [UNTYPED, 1]]);
  assert.equal(g.组.find(x => x.类型 === '效果或结果证明').个数, listView(LIB, {type:'效果或结果证明'}).共, '概况和按类型列的个数一致');
  assert.match(g.说明, /好几类/u);
  assert.match(g.提示, /1 个素材还没整理类型/u);
  assert.ok(g.客户自己的文件夹.some(x => /资料\/甲类海报/u.test(x)));
  assert.equal(meaningfulName('IMG_0001'), false); assert.equal(meaningfulName('2026_04_13'), false); assert.equal(meaningfulName('d0eda7af73d24490a8d3cd2e1f6e02e1'), false); assert.equal(meaningfulName('带看课'), true);
  const big = groupsView(Array.from({length:25}, (_, i) => clip(`b${i}`, `IMG_${i}.png`, {summary:'s', fields:F(['产品展示'], '瓶子', i % 2 ? '甲' : '乙')})));
  assert.match(big.组[0].按领域品类, /甲 12|乙 13/u);
});

test('list：按类型、领域、图片/视频、客户文件夹列；老的“（根目录）”还认', () => {
  assert.deepEqual(listView(LIB, {type:'效果或结果证明'}).素材.map(r => r.clip), ['c1', 'c2']);
  assert.deepEqual(listView(LIB, {type:'宣传海报物料'}).素材.map(r => r.clip), ['c1'], '第二个类型也算');
  assert.deepEqual(listView(LIB, {domain:'甲类'}).素材.map(r => r.clip), ['c1', 'c4']);
  assert.deepEqual(listView(LIB, {kind:'视频'}).素材.map(r => r.clip), ['c3']);
  assert.deepEqual(listView(LIB, {group:'资料'}).素材.map(r => r.clip), ['c1', 'c2']);
  assert.deepEqual(listView(LIB, {group:'（根目录）'}).素材.map(r => r.clip), ['c3', 'c4']);
  assert.deepEqual(listView(LIB, {type:UNTYPED}).素材.map(r => r.clip), ['c5']);
  assert.throws(() => listView(LIB, {type:'乱写'}), /type 要是这几个之一/u); assert.throws(() => listView(LIB, {kind:'音频'}), /kind/u);
});

test('每条可以加代码核对的字段（extra），放在文件名前；list 和 search 都带', async () => {
  const extra = c => (c.clipId === 'c1' ? {对得上的事实:['F1']} : {});
  const l = listView(LIB, {type:'效果或结果证明'}, {extra});
  assert.deepEqual(l.素材[0].对得上的事实, ['F1']); assert.deepEqual(Object.keys(l.素材[0]).slice(-2), ['对得上的事实', '文件']);
  const s = await searchView(LIB, {query:'红色成果海报'}, {extra});
  assert.deepEqual(s.素材.find(r => r.clip === 'c1').对得上的事实, ['F1']);
});

test('重排规则：没写人名不算对不上（和挑素材的规矩一致）', async () => {
  const {RERANK_RULES} = await import('../tools/lib/footage-search.mjs');
  assert.match(RERANK_RULES, /没写人名、看不出是谁，不算对不上/u); assert.match(RERANK_RULES, /明确写着别的人、别的领域才不要/u);
});

test('拿不准的保持原来做法：多数素材还没整理类型时按客户文件夹分组；list 默认 60 条，放不下写明从哪往下看；摘要给 150 字', () => {
  const old = Array.from({length:6}, (_, i) => clip(`o${i}`, i < 4 ? `甲组/${i}.png` : `${i}.png`, {summary:'描述'.repeat(5)}));
  const g = groupsView([...old, LIB[0]], {甲组:'说明甲'}, {extra:c => (c.clipId === 'o0' ? {对得上的事实:['F1']} : {})});
  assert.deepEqual(g.组.map(x => [x.组, x.文件数]), [['甲组', 4], ['（根目录）', 2], ['资料', 1]]);
  assert.equal(g.组[0].客户说明, '说明甲'); assert.deepEqual(g.组[0].举例[0].对得上的事实, ['F1']); assert.match(g.提示, /还没整理类型/u);
  const many = Array.from({length:70}, (_, i) => clip(`m${i}`, `组/${i}.png`, {summary:'长描述'.repeat(60)}));
  const l = listView(many);
  assert.equal(l.共, 70); assert.ok(l.素材.length < 60); assert.match(l.说明, new RegExp(`offset=${l.素材.length}`, 'u'));
  assert.equal(listView(many, {offset:l.素材.length}).从, l.素材.length);
  assert.equal(rowOf(clip('s', 'a.png', {summary:'字'.repeat(149)})).摘要.length, 149, '150 字以内不截');
});

test('工具定义：list 和 search 的 type 样子一样（家族工具同名参数要一致）；词表是通用叫法', () => {
  assert.deepEqual(TOOL_DEFS.list_footage.inputSchema.properties.type, TOOL_DEFS.search_footage.inputSchema.properties.type);
  assert.ok(TYPES.includes('效果或结果证明')); assert.ok(!TYPES.some(t => /成绩|学科/u.test(t)));
});

// ===== v2：库级索引、代码快路、合批重排（11/30） =====
import {libraryIndex, readQuery, marksOf, routeOf, searchMany, fitBudgetMany, numbersIn, hasNumber, withLane, RerankTimeout, SEARCH_BUDGET_MS} from '../tools/lib/footage-search.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const F2 = (types, subject, {domain = '', visibleText = [], names = []} = {}) => ({...F(types, subject, domain, visibleText), names, proof:'', look:{shot:'近景', burnedText:false, watermark:false, background:'干净'}, keyMoments:[]});
const BIG = [
  clip('p1', 'a/1.png', {summary:'讲师简介页，写着甲老师', fields:F2(['人物或机构介绍'], '简介页', {domain:'甲类', visibleText:['甲老师', '满分 150'], names:[{text:'甲老师', kind:'人名', where:'标题'}]})}),
  clip('p2', 'a/2.png', {summary:'讲师简介页，写着乙老师', fields:F2(['人物或机构介绍'], '简介页', {domain:'乙类', visibleText:['乙老师'], names:[{text:'乙老师', kind:'人名', where:'标题'}]})}),
  clip('p3', 'b/3.png', {summary:'成果海报，分数 140', fields:F2(['效果或结果证明'], '成果海报', {domain:'甲类', visibleText:['140分']})}),
  clip('p4', 'b/4.mp4', {kind:'video', seconds:6, summary:'有人在桌前讲解', fields:F2(['人物讲解出镜'], '讲解的人', {domain:'甲类'})}),
  ...Array.from({length:12}, (_, i) => clip(`z${i}`, `z/${i}.png`, {summary:`无关的风景图 ${i}`, fields:F2(['场景环境'], '风景')})),
];

test('v2 索引和标记：写着要找的名字、画面上同类的别的名字、画面上有要的数字、领域对不上，都由代码核', () => {
  const idx = libraryIndex(BIG), qi = readQuery('甲老师 讲解 140 甲类', idx);
  assert.deepEqual(qi.names.map(x => x.text), ['甲老师']); assert.deepEqual(qi.numbers, ['140']); assert.deepEqual(qi.domains, ['甲类']);
  assert.equal(marksOf(BIG[0], qi).写着, '甲老师');
  assert.equal(marksOf(BIG[1], qi).画面上的名字, '乙老师'); assert.equal(marksOf(BIG[1], qi).领域, '乙类');
  assert.equal(marksOf(BIG[2], qi).画面有数字, '140');
  assert.deepEqual(numbersIn('2024 年 3 位 98.5 分'), ['2024', '98.5']);
  const qi2 = readQuery('甲老', idx), qi3 = readQuery('甲老师课', idx);
  assert.deepEqual(qi2.names, [], '两个字的词不反向认，免得“数学”这种词认成名字');
  assert.deepEqual(qi3.names.map(x => x.hit), ['甲老师'], '问题里写了库里的名字');
  const long = libraryIndex([clip('q1', 'x.png', {summary:'简介', fields:F2(['人物或机构介绍'], '简介', {names:[{text:'数学甲某某老师', kind:'人名', where:'标题'}]})})]);
  assert.deepEqual(readQuery('甲某某', long).names.map(x => x.hit), ['甲某某'], '问题里的名字是库里长写法的一部分也认');
  assert.equal(readQuery('甲某某', long).rest, '');
});

test('v2 代码快路：编号文件名原样、只写图片或视频、只写名字或数字都不调重排；小库全给', async () => {
  let calls = 0; const rerank = async () => { calls++; return {top:[], 库里可能没有:true}; };
  const idx = libraryIndex(BIG);
  assert.deepEqual(routeOf(BIG, 'b/3.png', readQuery('b/3.png', idx)).ids, ['p3']);
  assert.deepEqual(routeOf(BIG, '3.png', readQuery('3.png', idx)).ids, ['p3', 'z3'], '只给文件名、不同文件夹里同名的都给');
  assert.deepEqual(routeOf(BIG, 'mp4', readQuery('mp4', idx)).ids, ['p4']);
  const named = [...BIG, ...['n1', 'n2'].map(id => clip(id, `n/${id}.png`, {summary:'海报，署名甲老师', fields:F2(['宣传海报物料'], '海报', {visibleText:['甲老师'], names:[{text:'甲老师', kind:'人名', where:'署名'}]})}))];
  const byName = await searchView(named, {query:'甲老师'}, {rerank});
  assert.deepEqual(byName.素材.map(r => r.clip), ['p1', 'n1', 'n2'], '写着名字的够 3 个照旧走快路'); assert.equal(byName.找法, '按画面上写着的名字或数字'); assert.match(byName.提示, /没写名字的同一个人找不到/u);
  const num = await searchView(BIG, {query:'140 分'}, {rerank});
  assert.equal(num.素材[0].clip, 'p3'); assert.equal(num.找法, '按画面上写着的名字或数字');
  const none = await searchView(BIG, {query:'99'}, {rerank});
  assert.equal(none.素材.length, 0); assert.match(none.提示, /画面上没有写着「99」/u);
  const small = await searchView(BIG.slice(0, 4), {query:'讲解的人'}, {rerank});
  assert.equal(small.找法, '小库全给'); assert.equal(small.素材.length, 4);
  assert.equal(calls, 0);
});

test('v2 数字：画面文字、名字和对画面的描述里写着的都认（不看客户说明）；整个数对得上才算', async () => {
  const lib = [...BIG,
    clip('d1', 'd/1.png', {summary:'喜报，数学成绩 140 分', caption:'红底成绩表', fields:F2(['效果或结果证明'], '喜报', {visibleText:['喜报']})}),
    clip('d2', 'd/2.png', {summary:'在读学员 1400 人，均分 140.5', fields:F2(['宣传海报物料'], '海报', {visibleText:['2140']})}),
    clip('d3', '客户/3.png', {summary:'教室一角', fields:F2(['场景环境'], '教室')})];
  const qi = readQuery('140', libraryIndex(lib));
  assert.equal(marksOf(lib.find(c => c.clipId === 'd1'), qi).画面有数字, '140', '只写在描述里的分数也认');
  assert.equal(marksOf(lib.find(c => c.clipId === 'd2'), qi).画面有数字, undefined, '1400、140.5、2140 都不是 140');
  const r = await searchView(lib, {query:'140'}, {notes:{客户:'均分 140'}});
  assert.deepEqual(r.素材.map(x => x.clip), ['p3', 'd1'], '客户说明里的数字不算画面上的');
  assert.equal(hasNumber('满分150，均分98.5', '98.5'), true); assert.equal(hasNumber('第 2024 届', '202'), false);
});

test('v2 名字：画面上写着的不到 3 个时，写着的排最前，其余接着召回加重排；重排说没有时写明', async () => {
  let prompts = [];
  const rerank = async ({prompt}) => { prompts.push(prompt); return {top:[{编号:'c2', 理由:'也是讲师简介'}], 库里可能没有:false}; };
  const r = await searchView(BIG, {query:'甲老师'}, {rerank});
  assert.equal(prompts.length, 1, '不到 3 个就接着重排');
  assert.equal(r.素材[0].clip, 'p1'); assert.equal(r.素材[0].写着, '甲老师'); assert.ok(r.素材.length > 1, '不只给 1 条');
  assert.equal(r.素材[1].为什么在前面, '也是讲师简介'); assert.equal(r.找法, '画面上写着这个名字的排最前，其余按意思找'); assert.equal(r.提示, undefined);
  assert.match(prompts[0], /^需求：甲老师/u); assert.ok(prompts[0].indexOf('甲老师') < prompts[0].indexOf('乙老师'), '写着名字的也给重排看，放在候选最前');
  const none = await searchView(BIG, {query:'甲老师'}, {rerank:async () => ({top:[], 库里可能没有:true})});
  assert.equal(none.素材[0].clip, 'p1'); assert.match(none.提示, /写着这个名字的就最前面这几个/u); assert.doesNotMatch(none.提示, /考虑生成/u);
  const down = await searchView(BIG, {query:'甲老师'}, {rerank:async () => { throw new Error('x'); }});
  assert.equal(down.素材[0].clip, 'p1'); assert.match(down.说明, /没重排/u);
  const many = await searchMany(BIG, ['甲老师', '140'], {rerank:async ({prompt}) => ({results:[{需求编号:'q1', top:[{编号:'c3', 理由:'像'}], 库里可能没有:false}]})});
  assert.equal(many.结果[0].素材[0].clip, 'p1'); assert.equal(many.结果[1].找法, '按画面上写着的名字或数字', '只写数字的照旧走快路');
});

test('v2 合批：几条需求一次重排、各自核编号；有一条没交回就按召回顺序给并写明；召回有把握时跳过重排', async () => {
  let calls = 0;
  const rerank = async ({prompt, schema}) => { calls++; assert.ok(schema.properties.results); assert.match(prompt, /"需求编号":"q2"/u);
    return {results:[{需求编号:'q1', top:[{编号:'c1', 理由:'对'}], 库里可能没有:false}]}; };
  const r = await searchMany(BIG, ['简介页 讲师', '成果海报 分数'], {rerank});
  assert.equal(calls, 1); assert.equal(r.结果.length, 2); assert.ok(r.结果[0].素材[0].为什么在前面); assert.match(r.说明, /按召回顺序/u);
  assert.ok(r.结果.every(x => x.素材.length <= 6), '合批每条默认给 6 个');
  let called = false;
  const s = await searchView(BIG, {query:'风景图'}, {rerank:async () => { called = true; return {top:[], 库里可能没有:true}; }, confident:() => true});
  assert.equal(s.找法, '召回有把握'); assert.equal(called, false);
});

test('v2 合批一次最多 5 条，多了分批同时交；有一批失败只那一批按召回顺序给', async () => {
  const sizes = [];
  const rerank = async ({prompt}) => { const n = Number(/^(\d+) 条需求/u.exec(prompt)[1]); sizes.push(n); if (sizes.length === 2) throw new Error('超时');
    return {results:Array.from({length:n}, (_, k) => ({需求编号:`q${k + 1}`, top:[{编号:'c1', 理由:'对'}], 库里可能没有:false}))}; };
  const qs = Array.from({length:7}, (_, i) => `风景图 第${i}张 远山`);
  const r = await searchMany(BIG, qs, {rerank});
  assert.deepEqual([...sizes].sort(), [2, 5]); assert.equal(r.结果.length, 7);
  assert.equal(r.结果.filter(x => x.素材[0]?.为什么在前面).length, 5, '失败的那批 2 条按召回顺序给'); assert.match(r.说明, /按召回顺序/u);
});

test('v2 合批返回超长时去画面文字、缩摘要、每条从后往前少给', () => {
  const row = i => ({clip:`x${i}`, 摘要:'字'.repeat(150), 画面文字:'字'.repeat(50)});
  const big = {结果:Array.from({length:4}, (_, k) => ({需求:`q${k}`, 找到:6, 素材:Array.from({length:6}, (_, i) => row(i))}))};
  const out = fitBudgetMany(big, 3000);
  assert.ok(JSON.stringify(out).length <= 3000 + 200); assert.ok(out.结果.every(r => r.素材.length >= 1)); assert.match(out.说明, /少给/u);
});

test('v2 重排排队：同时最多 lanes 路，失败也放锁；占着锁的进程没了就作废', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-test-')); let now = 0, peak = 0;
  const job = () => withLane(async () => { now++; peak = Math.max(peak, now); await new Promise(r => setTimeout(r, 30)); now--; return 1; }, {lanes:2, dir});
  assert.deepEqual(await Promise.all(Array.from({length:5}, job)), [1, 1, 1, 1, 1]); assert.equal(peak, 2);
  await assert.rejects(() => withLane(async () => { throw new Error('坏了'); }, {lanes:1, dir}), /坏了/u);
  assert.equal(await withLane(async () => 2, {lanes:1, dir}), 2, '失败后锁放掉了');
  fs.writeFileSync(path.join(dir, 'lane-0.lock'), '999999');
  assert.equal(await withLane(async () => 3, {lanes:1, dir}), 3, '进程没了的锁作废');
  // 不传路数时默认 4 路（FOOTAGE_RERANK_LANES 没设）
  const saved = process.env.FOOTAGE_RERANK_LANES; delete process.env.FOOTAGE_RERANK_LANES; now = 0; peak = 0;
  await Promise.all(Array.from({length:8}, () => withLane(async () => { now++; peak = Math.max(peak, now); await new Promise(r => setTimeout(r, 30)); now--; }, {dir})));
  if (saved !== undefined) process.env.FOOTAGE_RERANK_LANES = saved;
  assert.equal(peak, 4, '默认 4 路');
  fs.rmSync(dir, {recursive:true, force:true});
});

test('v2 搜索等待封顶：排队超时、轮到时剩的时间太短都不起 Codex，正常时重排拿到剩下的时间', async () => {
  const sleep = ms => new Promise(r => setTimeout(r, ms)), mk = () => fs.mkdtempSync(path.join(os.tmpdir(), 'lane-cap-'));
  let called = 0;
  // 1. 排队超时：唯一的一路被占 800 毫秒，截止只给 300 毫秒，一直没轮到
  const d1 = mk(), h1 = withLane(async () => { await sleep(800); }, {lanes:1, dir:d1});
  await sleep(10);
  await assert.rejects(() => withLane(async () => { called++; }, {lanes:1, dir:d1, deadline:Date.now() + 300, minMs:100}), e => e instanceof RerankTimeout);
  await h1;
  // 2. 轮到时剩的时间太短：开始等时剩 650（够门槛 200），前一个 400 毫秒后才放，再看时只剩 150
  const d2 = mk(), h2 = withLane(async () => { await sleep(400); }, {lanes:1, dir:d2});
  await sleep(10);
  await assert.rejects(() => withLane(async () => { called++; }, {lanes:1, dir:d2, deadline:Date.now() + 650, minMs:200}), e => e instanceof RerankTimeout);
  await h2; assert.equal(called, 0, '两种都没起重排');
  // 3. 正常：拿到剩下的毫秒数，用完放锁
  const d3 = mk(), left = await withLane(async ms => ms, {lanes:1, dir:d3, deadline:Date.now() + 1000, minMs:100});
  assert.ok(left > 800 && left <= 1000, `剩下 ${left}`);
  assert.equal(await withLane(async () => 'ok', {lanes:1, dir:d3}), 'ok', '锁都放了');
  for (const d of [d1, d2, d3]) fs.rmSync(d, {recursive:true, force:true});
});

test('v2 搜索等待封顶：重排拿到截止时刻；超时按召回顺序给并写明', async () => {
  let got = null;
  const a = await searchView(BIG, {query:'风景图 远山'}, {rerank:async ({deadline}) => { got = deadline - Date.now(); return {top:[{编号:'c1', 理由:'对'}], 库里可能没有:false}; }});
  assert.ok(got > SEARCH_BUDGET_MS - 2000 && got <= SEARCH_BUDGET_MS, '截止时刻从这次搜索开始算 30 秒'); assert.ok(a.素材[0].为什么在前面);
  const b = await searchView(BIG, {query:'风景图 远山'}, {rerank:async () => { throw new RerankTimeout('排队等位超时'); }});
  assert.match(b.说明, /等重排超过 30 秒/u); assert.ok(b.素材.length > 0);
  const c = await searchMany(BIG, ['风景图 远山', '成果海报 分数'], {rerank:async () => { throw new RerankTimeout('重排超时'); }});
  assert.match(c.说明, /等重排超过 30 秒/u);
});

test('v2 向量没用上时不说“库里可能没有”，改说按字词没找到、不一定没有；向量正常时说法不变', async () => {
  const none = async () => ({top:[], 库里可能没有:true});
  const down = await searchView(BIG, {query:'风景图 远山'}, {rerank:none, embed:async () => { throw new Error('401'); }});
  assert.match(down.提示, /不一定是库里没有/u); assert.doesNotMatch(down.提示, /库里可能没有/u); assert.match(down.说明, /向量服务连不上/u);
  const many = await searchMany(BIG, ['风景图 远山', '成果海报 分数'], {rerank:async () => ({results:[{需求编号:'q1', top:[], 库里可能没有:true}, {需求编号:'q2', top:[], 库里可能没有:true}]}), embed:async () => { throw new Error('连不上'); }});
  assert.ok(many.结果.every(x => /不一定是库里没有/u.test(x.提示)));
  const small = await searchView(BIG.slice(0, 4), {query:'完全不相干 xyz'}, {embed:async () => { throw new Error('连不上'); }});
  assert.match(small.提示, /不一定是库里没有/u);
  const up = await searchView(BIG, {query:'风景图 远山'}, {rerank:none, embed:async texts => texts.map(() => [1, 0])});
  assert.match(up.提示, /库里可能没有/u);
});

test('素材库还没整理类型时，按类型、领域列出 0 条要写明原因；整理过的库照原样', () => {
  const raw = LIB.map(c => ({...c, analysis:{summary:c.analysis.summary, segments:c.analysis.segments}})); // 字段都没补齐
  const a = listView(raw, {type:'效果或结果证明'});
  assert.equal(a.共, 0); assert.match(a.提示, /还没整理类型/u); assert.match(a.提示, /group/u);
  assert.match(listView(raw, {domain:'甲类'}).提示, /还没整理类型/u);
  assert.equal(listView(raw, {group:'资料'}).提示, undefined, '按文件夹列照常');
  const typed = listView(LIB, {type:'场景环境'});
  assert.equal(typed.共, 0); assert.equal(typed.提示, undefined, '整理过的库列出 0 条就是真没有，不加提示');
});
