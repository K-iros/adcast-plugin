// 单测（v2.9.43 画面类型说明的新位置）：说明从 case.json caseCard.visualTypes 取，旧案例按 composition 兜底；每类的数按每镜和代码量的画面切点现算。中性假数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import {caseVisualTypes, visualTypeNumbers} from '../tools/lib/visual-types.mjs';

const shot = (id, start, end, type, extra = {}) => ({id, start, end, seconds:end - start, visualSystem:type, keyText:[], ...extra});
const CASE = {shots:[shot('s001', 0, 2, '类型甲', {keyText:[{text:'大字'}]}), shot('s002', 2, 4, '类型甲', {sameVisualAsPrevious:true}), shot('s003', 4, 5, '类型乙')]};

test('visualTypes 优先；没有就按 composition 的名字、样子、用在哪兜底；代表镜头写成镜头号；读不到不报错', () => {
  const vt = caseVisualTypes({caseCard:{visualTypes:[{name:'类型甲', whatItLooksLike:'甲', usedFor:'用', whyItWorks:'好', referenceShots:['s001', {id:'s002'}, {shotId:'s003'}], styleText:'风'}]}, composition:[{name:'旧类型'}]});
  assert.deepEqual(vt, [{name:'类型甲', whatItLooksLike:'甲', usedFor:'用', whyItWorks:'好', referenceShots:['s001', 's002', 's003'], styleText:'风'}]);
  assert.deepEqual(caseVisualTypes({composition:[{name:'旧类型', whatItLooksLike:'旧样子', usedFor:'旧用在', sharePercent:62}]}).map(x => [x.name, x.whatItLooksLike, x.whyItWorks]), [['旧类型', '旧样子', '']]);
  assert.deepEqual(caseVisualTypes({}), []);
  assert.deepEqual(caseVisualTypes(null), []);
});

test('每类的数：有画面切点按切点数画面，没有就按“和上一镜同画面”；有大字的镜头占比按每镜的上屏大字', () => {
  assert.deepEqual(visualTypeNumbers(CASE), {类型甲:{平均每画面秒:4, 有大字的镜头占比:0.5}, 类型乙:{平均每画面秒:1, 有大字的镜头占比:0}});
  assert.deepEqual(visualTypeNumbers(CASE, [1, 2, 3, 4]).类型甲, {平均每画面秒:1, 有大字的镜头占比:0.5}, '0、1、2、3 秒起的 4 个画面都在类型甲');
  assert.deepEqual(visualTypeNumbers({}), {});
});

test('量画面段（measureSegments）不再往案例的 composition-work 写 segments.json：说明写到临时目录，量完就删', async () => {
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path'), {spawnSync} = await import('node:child_process');
  const {measureSegments} = await import('../tools/lib/case-composition.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-segments-')), frames = path.join(dir, 'frames'), work = path.join(dir, 'composition-work');
  fs.mkdirSync(frames);
  for (let i = 1; i <= 12; i += 1) spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=64x36', '-frames:v', '1', path.join(frames, `f${String(i).padStart(5, '0')}.jpg`)]);
  // 临时目录指到这条测试自己的目录里数：别的测试文件并行跑时也会在系统临时目录建 case-segments-，数全局的会偶发对不上（11/24）
  const tmp = path.join(dir, 'tmp'), oldTmp = process.env.TMPDIR;
  fs.mkdirSync(tmp);
  process.env.TMPDIR = tmp;
  try {
    const segs = measureSegments({work, frames}, [{id:'s001', start:0, end:1}], [{seconds:0.5}]);
    assert.deepEqual(segs.map(g => [g.id, g.from, g.to]), [['s001#0', 0, 0.5], ['s001#1', 0.5, 1]]);
    assert.ok(!fs.existsSync(work), '案例的 composition-work 一个文件都没写');
    assert.deepEqual(fs.readdirSync(tmp).filter(f => f.startsWith('case-segments-')), [], '临时目录量完就删');
  } finally { if (oldTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = oldTmp; fs.rmSync(dir, {recursive:true, force:true}); }
});
