// v3.1.1：packaging.save 一镜最多 2 张贴纸（sticker 给数组，老的单个对象照收）；两张不同、各自锚点框声音，框和大字走同一套错开检查；
// 全片贴纸频率（约不超过 1/3 镜头）照旧按有贴纸的镜头数算。导演说明加“等画师时不写还在画师手上的段落”一句。
// 中性假数据（假案例、假镜头），贴纸从元素库现选（不写死编号），不调模型、不花钱、不连 3050 服务。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {neutralCase, ROOT} from './fixtures/neutral-case.mjs';

const write = (file, value) => { fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, JSON.stringify(value)); };
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

/** 起一个工具服务，按顺序调几个工具，返回每次的文字结果。 */
function calls(file, env, list) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [path.join(ROOT, file)], {cwd:ROOT, env, stdio:['pipe', 'pipe', 'inherit']});
    let buf = '', i = 0; const out = [];
    const next = () => { if (i >= list.length) { child.kill(); resolve(out); return; } const [name, args] = list[i]; i += 1; child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:i + 1, method:'tools/call', params:{name, arguments:args}})}\n`); };
    child.stdout.on('data', d => { buf += d; const ls = buf.split('\n'); buf = ls.pop();
      for (const l of ls) { const m = JSON.parse(l); if (m.id === 1) next(); else { out.push((m.result?.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n') || JSON.stringify(m.error || m)); next(); } } });
    child.stdin.write(`${JSON.stringify({jsonrpc:'2.0', id:1, method:'initialize', params:{protocolVersion:'2025-06-18'}})}\n`);
  });
}

/** 元素库里能选的贴纸最多的那种情绪（至少 3 张），不写死编号。 */
function richEmotion() {
  const env = readJson(path.join(ROOT, 'environment.json')), root = path.resolve(ROOT, env.studio.root);
  const pool = (readJson(path.join(root, 'atom-library', 'compiled-catalog.v1.json')).stickers || []).filter(a => a.selectable !== false && !a.replacedBy && a.emotion);
  const by = new Map(); for (const a of pool) by.set(a.emotion, (by.get(a.emotion) || 0) + 1);
  const [emotion, n] = [...by.entries()].sort((a, b) => b[1] - a[1])[0] || [];
  assert.ok(n >= 3, '元素库要有一种情绪至少 3 张能选的贴纸');
  return emotion;
}

function setup() {
  const c = neutralCase({tag:'v311-stickers', labels:{s001:{visualRole:'visual', mode:'card', texts:[{text:'大字', use:'conclusion', beat:'peak'}]}}});
  const refs = path.join(c.dir, 'packaging-refs');
  write(path.join(refs, 'taxonomy.json'), {layers:{textPictureMode:{values:[{id:'card', label:'纯字卡'}]}, visualRole:{values:[{id:'visual', label:'画面为主'}, {id:'packaging', label:'字为主'}]},
    textUse:{values:[{id:'conclusion', label:'结论'}]}, priority:{values:[{id:'peak', label:'重拍'}]}}});
  write(path.join(refs, 'work', 'features.json'), [{id:'s001', paragraph:'p01', start:0, seconds:2, hasText:true, mode:'card', visualRole:'visual', uses:['conclusion']}]);
  const run = path.join(c.dir, 'run'), st = path.join(run, 'state');
  write(path.join(run, 'task.json'), {task:{playbook:'case-0to1', caseId:c.caseId, product:c.productId, steps:[4, 4]}});
  const texts = ['甲乙丙丁戊己庚辛', '子丑寅卯辰巳午未', '一二三四五六七八'];
  write(path.join(st, 'shots.json'), {fps:30, shots:texts.map((text, i) => ({id:`shot_00${i + 1}`, paragraph:1, text, startFrame:i * 90, endFrame:(i + 1) * 90, frames:90, seconds:3}))});
  texts.forEach((text, i) => write(path.join(st, 'alignment', `shot_00${i + 1}.json`), {totalFrames:90, characters:Array.from(text).map((character, k) => ({character, startFrame:k * 10, endFrame:k * 10 + 10}))}));
  return {c, run, st, env:c.env(run, {AGENT_NAME:'packaging-artist#01'})};
}
const mapping = {visual_role:'visual', mode:'card', case_shot:'s001', learned:'照案例这一镜放表情包，不上字'};
const box = (x, y) => ({x, y, w:260, h:260});

test('一镜两张贴纸：两张不同、元素号 emotion_001/002、声音各自给；超过 2 张、两张同一张都拒；老的单个对象照收；频率按有贴纸的镜头数算', async () => {
  const {c, st, env} = setup(), emotion = richEmotion();
  try {
    const [refs] = await calls('tools/case.mjs', env, [['case_packaging_refs', {mode:'card'}]]);
    assert.match(refs, /"镜": "s001"/u, refs);
    const [two, three, legacy, stats] = await calls('tools/packaging.mjs', env, [
      ['save', {shots:[{shot_id:'shot_001', texts:[], mapping, sticker:[{emotion, box:box(100, 150), at:'甲乙'}, {emotion, box:box(600, 150), at:'庚辛', sound:true}]}]}],
      ['save', {shots:[{shot_id:'shot_002', texts:[], mapping, sticker:[{emotion, box:box(80, 100)}, {emotion, box:box(380, 100)}, {emotion, box:box(680, 100)}]}]}],
      ['save', {shots:[{shot_id:'shot_003', texts:[], mapping, sticker:{emotion, box:box(300, 200)}}]}],
      ['packaging_stats', {}]]);
    const p1 = readJson(path.join(st, 'packaging', 'shot_001.json')), s1 = p1.resolved.elements.filter(e => e.type === 'sticker');
    assert.deepEqual(s1.map(e => e.id), ['emotion_001', 'emotion_002'], two);
    assert.notEqual(s1[0].stickerId, s1[1].stickerId, '一镜两张要不同');
    assert.ok(s1[1].startFrame > s1[0].startFrame, '各自按 at 锚点出现');
    assert.deepEqual(p1.resolved.stickerSound, ['emotion_002'], '只有要了声音的那张带音效');
    assert.deepEqual(Object.keys(p1.resolved.emotions).sort(), ['emotion_001', 'emotion_002'], '两张都写情绪（3050 合并按情绪选图）');
    assert.match(three, /一镜最多 2 张贴纸，这次给了 3 张/u, three);
    assert.ok(!fs.existsSync(path.join(st, 'packaging', 'shot_002.json')), '超过 2 张不存');
    const p3 = readJson(path.join(st, 'packaging', 'shot_003.json'));
    assert.equal(p3.resolved.elements.filter(e => e.type === 'sticker').length, 1, `老的单个对象照收：${legacy}`);
    assert.match(stats, /"有贴纸的镜头": "2\/3/u, `频率按有贴纸的镜头算（3 张贴纸、2 镜）：${stats}`);
    const [dup] = await calls('tools/packaging.mjs', env, [['save', {shots:[{shot_id:'shot_003', texts:[], mapping, sticker:[{sticker_id:s1[0].stickerId, box:box(100, 150)}, {sticker_id:s1[0].stickerId, box:box(600, 150)}]}]}]]);
    assert.match(dup, /一镜两张要不同/u, dup);
  } finally { c.cleanup(); }
});

test('两张贴纸的框和大字走同一套错开检查：两张叠在一起时第二张在自己的框里错开（或记成错不开），不会原样重叠', async () => {
  const {c, st, env} = setup(), emotion = richEmotion();
  try {
    await calls('tools/case.mjs', env, [['case_packaging_refs', {mode:'card'}]]);
    const [r] = await calls('tools/packaging.mjs', env, [['save', {shots:[{shot_id:'shot_001', texts:[], mapping, sticker:[{emotion, box:{x:300, y:200, w:300, h:300}}, {emotion, box:{x:320, y:220, w:420, h:420}}]}]}]]);
    const file = path.join(st, 'packaging', 'shot_001.json');
    if (fs.existsSync(file)) {
      const [a, b] = readJson(file).resolved.elements.filter(e => e.type === 'sticker').map(e => e.box);
      const overlap = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
      assert.equal(overlap, 0, `存下来的两张不重叠：${r}`);
    } else assert.match(r, /错不开|重叠|3050 会拒/u, r);
  } finally { c.cleanup(); }
});

test('参数说明只写一处：save 的 sticker 是最多 2 项的数组，“一镜最多 2 张”只在这个参数里；导演说明有等画师那一句', () => {
  const src = fs.readFileSync(path.join(ROOT, 'tools', 'packaging.mjs'), 'utf8');
  assert.equal(src.match(/'[^'\n]*一镜最多 2 张[^'\n]*'/gu)?.length, 1, '工具说明里只在 sticker 参数写一处（代码注释不算）');
  assert.match(src, /sticker:\{type:'array', maxItems:2, description:'贴纸，可选：一镜最多 2 张、两张不同；全片贴纸频率（约不超过 1\/3 镜头）按有贴纸的镜头算'/u);
  const director = fs.readFileSync(path.join(ROOT, 'roles', 'director.md'), 'utf8');
  assert.equal(director.match(/等画师时可以做已交回段落的画面和包装准备，但不写、不存还在画师手上的段落。/gu)?.length, 1);
});
