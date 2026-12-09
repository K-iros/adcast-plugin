// 单测（v2.9.40 案例工具读法，按 11/23 案例拆解产物使用审计改）：同一件事只给一份。
// 覆盖：case_paragraph 每镜只给镜头号、口播、画面类型、一句效果（有合成拆解的不给画面），“提示”整次只一次，代表镜头只列镜头号和做法；
// 导演默认只要段落层；蓝图里存的数、画风说明、镜头库照抄的字段不读（数从代码量的参照数取）；case_overview 的画面占比只用代码量的数，
// 打法不再并列、讲述只在总纲缺“讲述口吻”时兜底，切镜规律接在分镜与画面总纲的“切镜”后面；空的包装卡不带。中性假数据，不连网络、不花钱。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {caseOutlineBlocks, rhythmText} from '../tools/lib/outline-blocks.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const write = (file, value) => { fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };

function setup({narration = '', visualTypes = null} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-case-read-')), caseId = `c-neutral-${process.pid}-${Math.random().toString(36).slice(2, 7)}`;
  const shot = (id, paragraph, start, end, visualSystem) => ({id, paragraph, start, end, seconds:end - start, asr:`${id}的口播`, sameVisualAsPrevious:false, visualSystem,
    coreMeaning:`${id}的意思`, mappingStrategy:`${id}的映射`, picture:`${id}的画面描述`, whyItWorks:`${id}为什么有效`, renderRoute:'素材', keyText:[], otherPackaging:'', hd:`frames/hd/${id}.jpg`});
  fs.mkdirSync(path.join(dir, 'case', 'frames', 'hd'), {recursive:true});
  for (const id of ['s001', 's002', 's003', 's004']) spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=320x180', '-frames:v', '1', path.join(dir, 'case', 'frames', 'hd', `${id}.jpg`)]);
  write(path.join(dir, 'case', 'case.json'), {title:'测试案例', duration:8, spokenCharsPerSecond:5,
    shots:[shot('s001', 'p01', 0, 2, '类型甲'), shot('s002', 'p01', 2, 3, '类型乙'), shot('s003', 'p02', 3, 6, '类型甲'), shot('s004', 'p02', 6, 8, '类型乙')],
    composition:[{name:'类型甲', whatItLooksLike:'甲的样子', usedFor:'甲用在', sharePercent:99, avgPictureSeconds:2, keyTextShare:0}, {name:'类型乙', whatItLooksLike:'乙的样子', usedFor:'乙用在', sharePercent:1, avgPictureSeconds:1, keyTextShare:0}],
    caseCard:{playbook:'打法原文', voice:'讲述原文', rhythm:{cutRule:'跟着短句硬切', fastSlow:'证据处放慢'}, packaging:{}, ...(visualTypes ? {visualTypes} : {}),
      paragraphs:[{id:'p01', role:'开场', fromShot:'s001', toShot:'s002', howWritten:'写法甲', sentencePatterns:['句式甲'], whyItWorks:'段为什么有效甲'},
        {id:'p02', role:'收口', fromShot:'s003', toShot:'s004', whyItWorks:'段为什么有效乙'}]}});
  write(path.join(dir, 'case', 'packaging-cards.json'), {s001:{}, s002:{content:'卡内容乙', space:'上方'}});
  const lib = (ids, extra = {}) => ids.map((id, i) => ({asr:`${id}的口播`, meaning:'库里照抄的意思', mapping:'库里照抄的映射', picture:'库里照抄的画面', frame:`frames/small/${id}.jpg`,
    visual:{primary:'类型甲', secondary:i === 0 ? '类型乙' : null, secondaryWhat:i === 0 ? '角落小图' : ''}, role:`节拍${i + 1}`, ...extra}));
  const para = (id, ids, n) => ({id, role:'蓝图里的作用', mainIdea:{beats:[{idea:`主旨${n}`}]}, emotion:'high',
    scriptStrategy:{how:`一句话${n}`, howWritten:'蓝图里照抄的写法', sentencePatterns:['蓝图里照抄的句式'], chars:999, charsPerSecond:88.8, clauseChars:77},
    cutStrategy:{how:`切法${n}`, seconds:66, pictures:55, avgPictureSeconds:44},
    pictureLogic:{content:`画什么${n}`, style:`画风${n}`, rules:[{rule:`做法${n}`, examples:[ids[0]]}], systemShare:{类型甲:0.42}},
    style:{text:'画风说明不该出现', refs:[]}, packagingStrategy:{how:`包装做法${n}`, textPicture:`图文${n}`, newSpotsPer10s:5.55, stickersPer10s:4.44, textShotShare:0.33},
    shotLibrary:lib(ids)});
  write(path.join(dir, 'blueprint.json'), {film:{packagingOutline:{text:'包装方向甲', keyTextPerMinute:9.9, stickersPerMinute:8.8, textShotShare:0.99}, scriptOutline:{structure:'1 开场 → 2 收口', persuasionAndEmotion:'先抓再收', narration, hookCloseRhythm:'开头抓人'},
    pictureOutline:{strategy:'画面总策略甲', structure:[{paragraphs:['p01', 'p02'], pictures:'走法甲'}], mix:'类型甲 六成', cutRule:'硬切，平均每个画面两秒', style:'画风甲'}},
    paragraphs:[para('p01', ['s001', 's002'], '甲'), para('p02', ['s003', 's004'], '乙')]});
  const libDir = path.join(ROOT, 'case-library', caseId);
  write(path.join(libDir, 'composition.json'), {schemaVersion:'test', caseId, shots:{s001:{shotId:'s001', paragraph:'p01', start:0, end:2, effect:'效果甲', device:'比喻', weight:'visual',
    elements:[{id:'b1', kind:'图片', layer:'底', genre:'类型甲', content:'底图甲', position:'全屏', from:0, to:2, role:'讲这一句'}]}}});
  const env = JSON.parse(fs.readFileSync(path.join(ROOT, 'environment.json'), 'utf8'));
  env.cases = {[caseId]:{dir:path.join(dir, 'case'), blueprint:path.join(dir, 'blueprint.json')}};
  write(path.join(dir, 'environment.json'), env);
  write(path.join(dir, 'task.json'), {task:{playbook:'case-0to1', caseId}});
  return {dir, caseId, libDir, cleanup:() => { fs.rmSync(dir, {recursive:true, force:true}); fs.rmSync(libDir, {recursive:true, force:true}); },
    env:agent => ({...process.env, AGENT_ENV_FILE:path.join(dir, 'environment.json'), AGENT_RUN_DIR:dir, AGENT_FILM_DIR:dir, AGENT_NAME:agent})};
}

/** 起 case 工具服务，按顺序调几个工具，返回每次的文字结果（JSON 解析好的）。 */
function calls(env, list) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, 'tools/case.mjs')], {cwd:ROOT, env, stdio:['pipe', 'pipe', 'inherit']});
    let buf = '', i = 0; const out = [];
    const next = () => { if (i >= list.length) { child.kill(); resolve(out); return; } const [name, args] = list[i]; i += 1; child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:i + 1, method:'tools/call', params:{name, arguments:args}})}\n`); };
    child.stdout.on('data', d => { buf += d; const ls = buf.split('\n'); buf = ls.pop();
      for (const l of ls) { const m = JSON.parse(l); if (m.id === 1) next(); else { const parts = (m.result?.content || []).filter(c => c.type === 'text').map(c => c.text), t = parts.join('\n'); let j = null; try { j = JSON.parse(parts[0]); } catch {} out.push({text:t, json:j}); next(); } } });
    child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:1, method:'initialize', params:{protocolVersion:'2025-06-18'}})}\n`);
  });
}

test('case_paragraph：每镜只给镜头号、口播、画面类型、一句效果；有合成拆解的不给画面；代表镜头只列镜头号；数从代码量的参照数取，蓝图里存的数和画风说明不读', async () => {
  const s = setup();
  try {
    const [one] = await calls(s.env('storyboard-artist#01'), [['case_paragraph', {paragraph_id:'p01', frames:false}]]);
    const p = one.json;
    assert.deepEqual(p.镜头.map(x => Object.keys(x)), [['id', '口播', '画面类型', '效果'], ['id', '口播', '画面类型', '意思', '画面']], one.text);
    assert.equal(p.镜头[0].效果, '效果甲');
    assert.equal(p.镜头范围, 's001–s002（2 镜）');
    assert.deepEqual(p.有代表性的镜头, [{做法:'做法甲', 例子镜头:['s001']}]);
    assert.equal(p.怎么写.写法, '写法甲', '写法、句式从案例卡取');
    assert.deepEqual(p.怎么写.句式, ['句式甲']);
    assert.equal(p.作用, '开场');
    assert.equal(p.这段的数.秒, 3); assert.equal(p.这段的数.镜头数, 2);
    assert.deepEqual(p.这段的数.画面题材组成, {类型甲:0.67, 类型乙:0.33}, '代码按秒量');
    for (const word of ['999', '88.8', '55', '5.55', '4.44', '0.42', 'systemShare', '画风说明不该出现', '库里照抄', '蓝图里照抄', '蓝图里的作用', 'frames/small']) assert.ok(!one.text.includes(word), `不该带：${word}`);
    assert.equal((one.text.match(/"提示"/gu) || []).length, 1);
  } finally { s.cleanup(); }
});

test('case_paragraph：导演不指定时只给段落层；几段一起看“提示”整次一次；layer=shots 照样能要逐镜', async () => {
  const s = setup();
  try {
    const [director, both, shots] = await calls(s.env('导演'), [['case_paragraph', {paragraph_id:'p01', frames:false}], ['case_paragraph', {paragraph_ids:['p01', 'p02'], frames:false}], ['case_paragraph', {paragraph_id:'p01', frames:false, layer:'shots'}]]);
    assert.ok(!('镜头' in director.json), director.text);
    assert.match(director.json.用法, /段落层/u);
    assert.equal(both.json.段落.length, 2);
    assert.ok(both.json.段落.every(x => !('提示' in x)));
    assert.equal((both.text.match(/"提示"/gu) || []).length, 1);
    assert.equal(shots.json.镜头.length, 2);
  } finally { s.cleanup(); }
});

test('case_shot：有合成拆解的不给画面描述；镜头库只读 case.json 没有的（第二类画面、节拍作用），库里没有 id 的按段内顺序对', async () => {
  const s = setup();
  try {
    const [a, b] = await calls(s.env('storyboard-artist#01'), [['case_shot', {shot_id:'s001'}], ['case_shot', {shot_id:'s002'}]]);
    assert.ok(a.json && b.json, `${a.text}\n${b.text}`);
    assert.ok(!('画面' in a.json)); assert.ok(a.json.合成拆解);
    assert.equal(a.json.第二类画面, '类型乙：角落小图'); assert.equal(a.json.节拍作用, '节拍1');
    assert.equal(a.json.意思, 's001的意思'); assert.equal(a.json.映射, 's001的映射');
    assert.equal(b.json.画面, 's002的画面描述'); assert.equal(b.json.节拍作用, '节拍2');
    for (const t of [a.text, b.text]) assert.ok(!t.includes('库里照抄'), t);
  } finally { s.cleanup(); }
});

test('case_overview：画面占比只用代码量的数；打法不并列；讲述只在总纲缺“讲述口吻”时兜底；切镜规律接在“切镜”后面', async () => {
  const s = setup();
  try {
    const [ov] = await calls(s.env('导演'), [['case_overview', {}]]);
    assert.deepEqual(ov.json.画面组合.map(x => [x.类型, x.时长占比]), [['类型甲', '63%'], ['类型乙', '38%']], ov.text);
    assert.ok(!ov.text.includes('99%'));
    assert.ok(!('打法' in ov.json));
    assert.equal(ov.json.讲述_兜底, '讲述原文');
    const pic = ov.json.案例总纲.find(b => b.块 === '分镜与画面总纲').内容.split('\n');
    const at = pic.findIndex(l => l.startsWith('切镜：'));
    assert.match(pic[at + 1], /^切镜规律（案例卡）：怎么切：跟着短句硬切；快慢：证据处放慢/u);
  } finally { s.cleanup(); }
  const t = setup({narration:'过来人对学生说'});
  try {
    const [ov] = await calls(t.env('导演'), [['case_overview', {}]]);
    assert.ok(!('讲述_兜底' in ov.json), '总纲有讲述口吻就不再给');
  } finally { t.cleanup(); }
});

test('case_packaging：空的包装卡不带，有内容的照带', async () => {
  const s = setup();
  try {
    const [pk] = await calls(s.env('packaging-artist#01'), [['case_packaging', {paragraph_id:'p01', samples:0}]]);
    const rows = pk.json.每镜原句到上屏词;
    assert.ok(!('包装卡' in rows.find(r => r.id === 's001')), pk.text);
    assert.deepEqual(rows.find(r => r.id === 's002').包装卡, {内容:'卡内容乙', 位置:'上方'});
  } finally { s.cleanup(); }
});

test('切镜规律：并进分镜与画面总纲的“切镜”；没有短版时也带上；包装说明里不再带', () => {
  assert.equal(rhythmText({cutRule:'甲', fastSlow:'乙'}), '怎么切：甲；快慢：乙');
  const none = caseOutlineBlocks({film:{}, rhythm:{cutRule:'甲'}}).find(b => b.key === 'pictureAndStoryboard');
  assert.equal(none.来源, '缺短版'); assert.match(none.内容, /切镜规律（案例卡）：怎么切：甲/u);
  const noCut = caseOutlineBlocks({film:{pictureOutline:{strategy:'策略'}}, rhythm:'跟着口播切'}).find(b => b.key === 'pictureAndStoryboard');
  assert.match(noCut.内容, /画面总策略：策略\n切镜规律（案例卡）：跟着口播切$/u);
  const code = fs.readFileSync(path.join(ROOT, 'tools/packaging.mjs'), 'utf8');
  assert.match(code, /delete d\.time\.rhythm/u);
  assert.match(fs.readFileSync(path.join(ROOT, 'tools/compare.mjs'), 'utf8'), /rhythm:c\.v\.caseCard\?\.rhythm/u);
});

test('v2.9.43：画面类型说明从 caseCard.visualTypes 取（有就不看 composition），数是代码现算的；包装总纲的密度数从参照数取；段落写法和句式只取案例卡', async () => {
  const s = setup({visualTypes:[{name:'类型甲', whatItLooksLike:'甲的新样子', usedFor:'甲新用在', whyItWorks:'甲为什么好用', referenceShots:['s001'], styleText:'甲的画风'},
    {name:'类型乙', whatItLooksLike:'乙的新样子', usedFor:'乙新用在', whyItWorks:'', referenceShots:[{id:'s002'}], styleText:''}]});
  try {
    const [ov, p02] = await calls(s.env('导演'), [['case_overview', {}], ['case_paragraph', {paragraph_id:'p02', frames:false}]]);
    const a = ov.json.画面组合[0];
    assert.deepEqual([a.类型, a.长什么样, a.用在, a.为什么好用, a.画风, a.代表镜头, a.时长占比, a.平均每画面秒, a.有大字的镜头占比], ['类型甲', '甲的新样子', '甲新用在', '甲为什么好用', '甲的画风', ['s001'], '63%', 2.5, '0%'], ov.text);
    assert.deepEqual(ov.json.画面组合[1].代表镜头, ['s002']);
    assert.ok(!('为什么好用' in ov.json.画面组合[1]), '空的不带');
    assert.ok(!ov.text.includes('甲的样子'), '有 visualTypes 就不读 composition 的说明');
    const pk = ov.json.案例总纲.find(b => b.块 === '包装总纲').内容;
    assert.match(pk, /^包装方向甲/u); assert.doesNotMatch(pk, /9\.9|8\.8|99%/u, pk);
    assert.ok(!('写法' in (p02.json.怎么写 || {})) && !('句式' in (p02.json.怎么写 || {})), p02.text);
    assert.ok(!p02.text.includes('蓝图里照抄'), '案例卡没有写法句式时也不回蓝图找');
  } finally { s.cleanup(); }
});
