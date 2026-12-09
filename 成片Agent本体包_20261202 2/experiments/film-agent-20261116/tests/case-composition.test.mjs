// 单测：案例合成拆解（v2.8）里代码填的部分和代码核对规则，不调模型。中性假数据（tests/fixtures/neutral-case.mjs 搭的假案例），不读登记的真实案例。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import {neutralCase, neutralShot, ROOT} from './fixtures/neutral-case.mjs';
import {wordAt, boxOfKeyText, segmentKind, mergeShot, attachSfx, describeComposition, ELEMENT_FILTERS, codeFill, SOLID_SHARE} from '../tools/lib/case-composition.mjs';

const chars = Array.from('甲乙丙丁戊己').map((character, i) => ({character, startMs:i * 200, endMs:(i + 1) * 200}));
test('口播字：取覆盖这一秒的那个字起的几个字；落在字之间取后面最近的', () => {
  assert.equal(wordAt(chars, 0.25), '乙丙丁戊');
  assert.equal(wordAt(chars, 0.7, 2), '丁戊');
  assert.equal(wordAt([], 1), '');
});
test('keyText 的框是 [左, 上, 右, 下]，换成 x、y、w、h', () => {
  assert.deepEqual(boxOfKeyText([244, 359, 757, 652]), {x:244, y:359, w:513, h:293});
  assert.equal(boxOfKeyText(null), null);
});
test('画面段种类：纯色先判；外圈基本不动判图片；局部在动也算视频', () => {
  assert.equal(segmentKind({solidShare:SOLID_SHARE + 0.01, edgeMotion:0, edgeChanged:0}), '纯色底');
  assert.equal(segmentKind({solidShare:0.5, edgeMotion:0.03, edgeChanged:0}), '图片');
  assert.equal(segmentKind({solidShare:0.5, edgeMotion:1.6, edgeChanged:0.003}), '图片', '轻推拉的静图：平均差不小，但没有明显变化的像素');
  assert.equal(segmentKind({solidShare:0.5, edgeMotion:0.36, edgeChanged:0.01}), '图片', '外圈几乎不动时放宽');
  assert.equal(segmentKind({solidShare:0.5, edgeMotion:1.5, edgeChanged:0.022}), '视频', '录屏角落有人像窗口：局部在动');
  assert.equal(segmentKind({solidShare:0.1, edgeMotion:20, edgeChanged:0.4}), '视频');
});

// 一镜：两个画面段（第 2 段在 10.4 秒换了），代码填一处大字
const base = {shotId:'x001', paragraph:'p01', start:10, end:11, asr:'测试口播', weight:'shared', weightReason:'理由',
  segments:[{from:10, to:10.4, kind:'视频', edgeMotion:20, edgeChanged:0.3, solidShare:0.1, color:'#333333'}, {from:10.4, to:11, kind:'纯色底', edgeMotion:0, edgeChanged:0, solidShare:0.95, color:'#000000'}],
  cuts:[{second:10.4, kind:'硬切'}], codeElements:[{id:'t1', kind:'大字', layer:'叠层', content:'先看这里', position:'位置区中中', box:{x:200, y:300, w:600, h:200}, at:'先看', from:10.5, to:11, sound:false, source:'code'}], multi:false};
const model = extra => ({shotId:'x001', effect:'先看到场景，再被黑底大字叫停', device:'反差', cuts:[{second:10.4, what:'换底'}],
  bases:[{from:10, genre:'课堂', content:'教室里写题', position:'中景', role:'交代处境'}, {from:10.4, genre:'纯黑底', content:'纯黑', position:'铺满', role:'让大字跳出来'}],
  overlays:[], roles:[{id:'t1', role:'叫停'}], ...extra});

test('核对通过：底的种类由代码按画面段定，代码填的元素原样留着', () => {
  const {comp, problems} = mergeShot(base, model({}));
  assert.deepEqual(problems, []);
  assert.deepEqual(comp.elements.filter(e => e.layer === '底').map(e => e.kind), ['视频', '纯色底']);
  const t = comp.elements.find(e => e.id === 't1');
  assert.equal(t.content, '先看这里'); assert.equal(t.from, 10.5); assert.equal(t.role, '叫停'); assert.equal(t.source, 'code');
  assert.equal(comp.elements.find(e => e.kind === '纯色底').color, '#000000');
});
test('核对不过：底的个数对不上换底次数、切点没标、代码元素没写作用、叠层框出界', () => {
  assert.ok(mergeShot(base, model({bases:[model({}).bases[0]]})).problems.some(p => /底的个数要等于 1 \+ 换底次数/u.test(p)));
  assert.ok(mergeShot(base, model({cuts:[]})).problems.some(p => /切点 10\.4s 没标/u.test(p)));
  assert.ok(mergeShot(base, model({roles:[]})).problems.some(p => /没写作用/u.test(p)));
  const bad = mergeShot(base, model({overlays:[{kind:'图片', genre:'截图', content:'一张截图', position:'右侧', box:{x:800, y:100, w:400, h:300}, from:10.1, to:10.4, role:'证据'}]}));
  assert.ok(bad.problems.some(p => /框要在 0–1000 里/u.test(p)));
  assert.ok(mergeShot(base, null).problems.length);
});
test('多画面判断对不上只记进备注，不算不过', () => {
  const r = mergeShot({...base, multi:true}, model({}));
  assert.deepEqual(r.problems, []);
  assert.ok(r.notes.some(n => /多画面/u.test(n)));
});
test('音效挂到时间对得上的元素上，优先大字表情包；对不上的记备注', () => {
  const {comp} = mergeShot(base, model({}));
  const left = attachSfx(comp, [{秒:10.55, 声音:{编号:'sfx.a'}}, {秒:10.75, 声音:{类别:'叮'}}]);
  assert.equal(comp.elements.find(e => e.id === 't1').sfx, 'sfx.a');
  assert.equal(left.length, 1);
});
test('好读版和按元素筛', () => {
  const {comp} = mergeShot(base, model({}));
  const d = describeComposition(comp);
  assert.equal(d.看懂的那一招, '反差');
  assert.ok(d.元素.some(x => /［代码填］/u.test(x)));
  assert.equal(ELEMENT_FILTERS.底是纯色(comp), true);
  assert.equal(ELEMENT_FILTERS.一镜里换底(comp), true);
  assert.equal(ELEMENT_FILTERS.有表情包(comp), false);
});
// 假案例：s001 纯黑底（纯色底文字），s002 在动的画面配一处有框的大字，s003 镜头内 5 秒处一切：前半静图、后半纯黑，带一处只读出位置区的大字和一张有框的表情包
const CHARS = Array.from('一二三四五六七八九十甲乙丙丁戊己庚辛壬癸').map((character, i) => ({character, startMs:i * 300, endMs:(i + 1) * 300}));
function compositionCase() {
  return neutralCase({tag:'case-comp',
    shots:[neutralShot('s001', 'p01', 0, 2, '纯色底文字'), neutralShot('s002', 'p01', 2, 4, '类型甲', {keyText:[{text:'先看这里', box:[200, 300, 800, 500]}]}), neutralShot('s003', 'p02', 4, 6, '类型乙')],
    timeline:{texts:[{text:'先看这里', start:2.2, end:3.6, position:'中中', entrance:'弹出'}, {text:'只读出位置', start:4.2, end:4.9, position:'中上'}], stickers:[{what:'举手的小人', start:4.3, end:5.6}]},
    stickerSizes:{rows:[{what:'举手的小人', start:4.3, end:5.6, box:{x:300, y:200, w:300, h:500}}]},
    cuts:{cuts:[{seconds:2, kind:'硬切'}, {seconds:4, kind:'硬切'}, {seconds:5, kind:'叠化'}]}, asr:{characters:CHARS}, labels:{s002:{visualRole:'shared', visualRoleReason:'测试理由'}},
    frames10fps:dir => { // 每 0.1 秒一帧，f00001 = 第 0 秒
      const ff = (...a) => spawnSync('ffmpeg', ['-v', 'error', '-y', ...a]);
      ff('-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=10:d=2', '-start_number', '1', `${dir}/f%05d.jpg`);
      ff('-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=10:d=2,hue=H=t*3', '-start_number', '21', `${dir}/f%05d.jpg`);
      ff('-f', 'lavfi', '-i', 'testsrc=s=320x180:r=10:d=1', '-frames:v', '1', `${dir}/still.jpg`);
      for (let i = 41; i <= 60; i += 1) fs.copyFileSync(i <= 50 ? `${dir}/still.jpg` : `${dir}/f00001.jpg`, `${dir}/f${String(i).padStart(5, '0')}.jpg`);
    }});
}
test('代码填的部分（假案例）：纯黑底判成纯色底、在动的判视频、静图判图片；镜头内切点分段；表情包有框；大字框从 keyText 对上，对不上的只写位置区', () => {
  const c = compositionCase();
  try {
    // env.mjs 载入时就定了装配表，换成假装配表要在子进程里跑
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import {codeFill} from './tools/lib/case-composition.mjs'; console.log(JSON.stringify(codeFill(${JSON.stringify(c.caseId)}).shots));`],
      {cwd:ROOT, encoding:'utf8', env:{...process.env, AGENT_ENV_FILE:c.envFile}});
    assert.equal(r.status, 0, r.stderr);
    const shots = JSON.parse(r.stdout);
    const solid = Object.values(shots).filter(x => x.described.画面类型 === '纯色底文字');
    assert.ok(solid.length > 0 && solid.every(x => x.segments[0].kind === '纯色底'), solid.map(x => `${x.shotId}:${x.segments[0].kind}`).join(' '));
    assert.deepEqual(shots.s002.segments.map(g => g.kind), ['视频']);
    assert.deepEqual(shots.s003.segments.map(g => [g.from, g.to, g.kind]), [[4, 5, '图片'], [5, 6, '纯色底']], '镜头内 5 秒处切开');
    assert.deepEqual(shots.s003.cuts, [{second:5, kind:'叠化'}]);
    assert.equal(shots.s003.segments[1].color, '#000000');
    const st = Object.values(shots).flatMap(x => x.codeElements.filter(e => e.kind === '表情包'));
    assert.ok(st.length > 0 && st.every(e => e.box && e.box.w > 0));
    assert.deepEqual(st.map(e => [e.content, e.box]), [['举手的小人', {x:300, y:200, w:300, h:500}]]);
    const withKey = Object.values(shots).flatMap(x => x.codeElements.filter(e => e.kind === '大字' && e.box));
    assert.ok(withKey.length > 0 && withKey.every(e => e.box.x >= 0 && e.box.x + e.box.w <= 1000));
    const key = shots.s002.codeElements.find(e => e.kind === '大字');
    assert.deepEqual([key.content, key.box, key.from, key.to, key.at], ['先看这里', {x:200, y:300, w:600, h:200}, 2.2, 3.6, wordAt(CHARS, 2.2)]);
    const noBox = shots.s003.codeElements.find(e => e.kind === '大字');
    assert.ok(!noBox.box && /没有量框/u.test(noBox.position), noBox.position);
    assert.equal(shots.s002.weight, 'shared'); assert.equal(shots.s001.weight, null, '没有包装分类标签的镜头不填表意权重');
  } finally { c.cleanup(); }
});
