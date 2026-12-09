// 单测（v2.9.46 合成拆解拆准，用户 11/24 定）：元素按在屏时间归镜——在屏的每一镜都记上，后面几镜标“延续自上一镜”；
// 在某一镜里不到 0.2 秒、又贴着切点的不算进这一镜（相邻镜头溢进来的）；字轨里同一个元素被拆成几条的先合并；
// 大字和同一时刻的口播对一下，对不上的标“疑似识别错”，模型看截图的结论（对 / 改 / 没有）由代码用上。中性假数据，不调模型。
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mergeFragments, inShot, keyTextFlags, applyTextChecks, dropDuplicateFixes, sameLine, textKey, describeComposition} from '../tools/lib/case-composition.mjs';
import {neutralCase, neutralShot, ROOT} from './fixtures/neutral-case.mjs';

const shot = (start, end) => ({start, end});

test('归镜：有重叠才算；在这一镜里不到 0.2 秒又贴着切点的不算；镜头中间的短元素、整镜本身很短的照算', () => {
  const s = shot(2, 4);
  assert.equal(inShot({start:1, end:3}, s), true);
  assert.equal(inShot({start:3.9, end:6}, s), false, '镜尾溢进来 0.1 秒');
  assert.equal(inShot({start:1, end:2.1}, s), false, '镜头开头溢进来 0.1 秒');
  assert.equal(inShot({start:3.7, end:6}, s), true, '0.3 秒不算溢入');
  assert.equal(inShot({start:3, end:3.1}, s), true, '镜头中间的短元素照算');
  assert.equal(inShot({start:4, end:5}, s), false, '没有重叠');
  assert.equal(inShot({start:2, end:2.1}, shot(2, 2.15)), true, '整镜不到 0.2 秒不按这条去掉');
});

test('合并碎片：表情包时间重叠、框基本重合算同一张，首尾相接、描述一样也算；不同位置的不并；大字是同一句字才并', () => {
  const box = {x:770, y:372, w:150, h:628};
  const out = mergeFragments([{what:'托腮的学生', start:1, end:3, box}, {what:'右侧托腮的学生', start:2.9, end:5, box:{...box, x:772}}, {what:'举手的小人', start:3, end:4, box:{x:100, y:100, w:200, h:200}},
    {what:'探头贴纸', start:6, end:7}, {what:'探头贴纸', start:7, end:8}], '表情包');
  assert.deepEqual(out.map(t => [t.what, t.start, t.end, t.fragments || 1]), [['托腮的学生', 1, 5, 2], ['举手的小人', 3, 4, 1], ['探头贴纸', 6, 8, 2]]);
  assert.deepEqual(out[0].alsoReadAs, ['右侧托腮的学生']);
  const texts = mergeFragments([{text:'先看结构', start:1, end:2}, {text:'先看 结构', start:2.05, end:3}, {text:'别的字', start:1, end:3}], '大字');
  assert.deepEqual(texts.map(t => [t.text, t.start, t.end]), [['先看结构', 1, 3], ['别的字', 1, 3]]);
});

test('大字对口播：汉字在前后 2 秒口播里找得到的不到一半，标疑似识别错；数字英文不查；没有口播不查', () => {
  const chars = Array.from('先看函数的结构直接确定解法').map((c, i) => ({character:c, startMs:1000 + i * 200, endMs:1200 + i * 200}));
  const flags = keyTextFlags([{text:'先看函数的结构', start:1, end:2}, {text:'无需基础直接结丹', start:2, end:3}, {text:'NO.3', start:1, end:2}], chars);
  assert.deepEqual(flags.map(f => [f.text, f.对上的字]), [['无需基础直接结丹', 0.38]]);
  assert.match(flags[0].口播, /直接确定解法/u);
  assert.deepEqual(keyTextFlags([{text:'无需基础', start:1, end:2}], []), []);
});

test('看截图的结论：对 = 照留并标出来，改 = 换成画面上的字，没有 = 去掉，还没确认 = 照留并标“还没确认”', () => {
  const t = [{text:'甲乙丙', start:1, end:2}, {text:'丁戊己', start:3, end:4}, {text:'庚辛壬', start:5, end:6}, {text:'癸子丑', start:7, end:8}, {text:'口播里有', start:9, end:10}];
  const flags = t.slice(0, 4).map(x => ({key:textKey(x)}));
  const out = applyTextChecks(t, flags, {[textKey(t[0])]:{verdict:'对', text:'甲乙丙'}, [textKey(t[1])]:{verdict:'改', text:'丁戊庚'}, [textKey(t[2])]:{verdict:'没有', text:''}});
  assert.deepEqual(out.map(x => [x.text, x.识别核对?.看截图 || null]), [['甲乙丙', '画面上就是这几个字'], ['丁戊庚', '改了字（字轨读成「丁戊己」）'], ['癸子丑', '还没确认'], ['口播里有', null]]);
  assert.match(describeComposition({effect:'x', device:'比喻', weight:'visual', elements:[{from:1, to:2, layer:'叠层', kind:'大字', content:'丁戊庚', role:'点题', carried:true, 识别核对:out[1].识别核对}]}).元素[0],
    /延续自上一镜.*字轨和口播对不上，看截图：改了字/u);
});

test('代码填（假案例）：同一张表情包的碎片并成一处、在屏的每一镜都记、后面几镜标延续；镜边溢入不算；只在上一镜记过才算延续；识别错的按结论改', () => {
  const box = {x:700, y:300, w:200, h:600};
  const c = neutralCase({tag:'attribution', shots:[neutralShot('s001', 'p01', 0, 2, '类型甲'), neutralShot('s002', 'p01', 2, 4, '类型甲'), neutralShot('s003', 'p02', 4, 6, '类型乙')],
    timeline:{texts:[{text:'延续的字', start:1, end:5, position:'上中'}, {text:'读错的字', start:4.3, end:5.5, position:'中'}], stickers:[{what:'托腮的学生', start:1, end:3}, {what:'右侧托腮的学生', start:2.9, end:4.6}, {what:'举手的小人', start:3.9, end:5.5}]},
    stickerSizes:{rows:[{start:1, what:'托腮的学生', box}, {start:2.9, what:'右侧托腮的学生', box}, {start:3.9, what:'举手的小人', box:{x:100, y:100, w:200, h:200}}]},
    asr:{characters:Array.from('延续的字这里一直在说别的事情口播里没有那几个').map((ch, i) => ({character:ch, startMs:i * 250, endMs:i * 250 + 200}))},
    frames10fps:dir => spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=160x90:r=10:d=6', '-start_number', '1', `${dir}/f%05d.jpg`])});
  const run = checks => spawnSync(process.execPath, ['--input-type=module', '-e', `import {codeFill} from './tools/lib/case-composition.mjs'; const r = codeFill(${JSON.stringify(c.caseId)}, {textChecks:${JSON.stringify(checks)}}); console.log(JSON.stringify({shots:r.shots, flags:r.textFlags, merged:r.merged, spills:r.spills}));`],
    {cwd:ROOT, encoding:'utf8', env:{...process.env, AGENT_ENV_FILE:c.envFile}});
  try {
    const r = run(null);
    assert.equal(r.status, 0, r.stderr);
    const {shots, flags, merged, spills} = JSON.parse(r.stdout), els = id => shots[id].codeElements.map(e => [e.kind, e.content, e.from, e.to, Boolean(e.carried)]);
    assert.deepEqual(merged, {大字:0, 表情包:1});
    assert.deepEqual(els('s001'), [['大字', '延续的字', 1, 2, false], ['表情包', '托腮的学生', 1, 2, false]]);
    assert.deepEqual(els('s002'), [['大字', '延续的字', 2, 4, true], ['表情包', '托腮的学生', 2, 4, true]], '学生只算一张，延续；举手的小人只溢进来 0.1 秒，不算');
    assert.deepEqual(els('s003'), [['大字', '延续的字', 4, 5, true], ['大字', '读错的字', 4.3, 5.5, false], ['表情包', '托腮的学生', 4, 4.6, true], ['表情包', '举手的小人', 4, 5.5, false]],
      '举手的小人在 s003 才算出现：上一镜没记，不标延续');
    assert.ok(spills.some(x => /s002 表情包「举手的小人」只在这一镜 0\.1 秒/u.test(x)), spills.join('；'));
    assert.deepEqual(flags.map(f => f.text), ['读错的字']);
    assert.equal(shots.s003.codeElements[1].识别核对.看截图, '还没确认');
    const fixed = JSON.parse(run({[flags[0].key]:{verdict:'改', text:'看清的字'}}).stdout);
    assert.equal(fixed.shots.s003.codeElements[1].content, '看清的字');
    const gone = JSON.parse(run({[flags[0].key]:{verdict:'没有', text:''}}).stdout);
    assert.ok(!gone.shots.s003.codeElements.some(e => e.kind === '大字' && /读错|看清/u.test(e.content)), '画面上没有的去掉');
  } finally { c.cleanup(); }
});

test('改出来的字其实是同时在屏的别处大字（读错、读半截、读重）：去掉；单独一处的改字照留；问模型时带上同时在屏的别处大字', () => {
  assert.equal(sameLine('这里典型的极值点偏移模型', '这题典型的极值点偏移模型'), true);
  assert.equal(sameLine('看清的字', '先看函数的结构'), false);
  const others = [{text:'先看函数式的结构', start:135, end:143.5}, {text:'轻松拿满分', start:142.8, end:143.9}, {text:'这题典型的极值点偏移模型', start:126.5, end:131.2}];
  const fixed = [{text:'先看函数式的结构 轻松拿满分', readAs:'甲乙丙丁', start:143, end:143.9}, {text:'这里典型的极值点偏移模型', readAs:'这里典型的复合函数构造', start:126.4, end:127}, {text:'看清的字', readAs:'读错的字', start:142, end:143}];
  assert.deepEqual(dropDuplicateFixes([...others, ...fixed]).map(t => t.text), [...others.map(t => t.text), '看清的字']);
  const flags = keyTextFlags([{text:'无需基础直接结丹', start:143, end:143.9}, ...others], Array.from('先看函数式的结构轻松拿满分').map((c, i) => ({character:c, startMs:141000 + i * 200, endMs:141200 + i * 200})));
  assert.deepEqual(flags[0].同时在屏的别处大字, ['先看函数式的结构', '轻松拿满分']);
});
