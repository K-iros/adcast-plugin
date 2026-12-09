// v3.0.9：续跑按实际产物判哪步没做完。起因 20261125-1237：停的时候分镜只存了一部分段、画面基本没做，
// 可第 2 步最后一版之后对照自评过、第 3 步的检查又合进第 5 步，续跑就从第 4 步接。中性假数据，不调模型、不花钱。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {neutralCase} from './fixtures/neutral-case.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const write = (file, value) => { fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };
const jsonl = (file, rows) => write(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n');
const at = minutes => new Date(Date.UTC(2026, 10, 25, 4, minutes)).toISOString();
const row = (id, text) => ({shotId:id, text, audienceGets:'看懂', caseShot:'s001', plan:{effect:'甲', device:'比喻', weight:'visual', why:'甲', elements:[{kind:'视频', layer:'底', genre:'类型甲', content:'一只手写字', position:'全屏', role:'讲这一句'}]}});

/** 停在第 2 步一半的运行：4 镜两段，只存了第 1 段的分镜；存完对照自评过；派了第 2 段的画师没交回；第 1 段一镜在途生成。 */
function stoppedMidStep2() {
  const fx = neutralCase({tag:'v309'}), dir = fx.dir, st = path.join(dir, 'state');
  write(path.join(dir, 'task.json'), {task:{playbook:'case-0to1', caseId:fx.caseId, steps:[0, 5], paid:true}});
  write(path.join(st, 'docs', 'outline.json'), {version:1, at:at(1), directorAt:at(1), film:{}, paragraphs:[{no:1}, {no:2}]});
  write(path.join(st, 'script.json'), {at:at(2), paragraphs:['甲句', '乙句'], checks:{passed:true}});
  write(path.join(st, 'shots.json'), {fps:30, at:at(3), shots:[1, 2, 3, 4].map(i => ({id:`shot_00${i}`, paragraph:i <= 2 ? 1 : 2, text:`第${i}句`, startFrame:(i - 1) * 60, endFrame:i * 60, frames:60, seconds:2}))});
  write(path.join(st, 'docs', 'storyboard.json'), {version:1, at:at(10), shots:{shot_001:row('shot_001', '第1句'), shot_002:row('shot_002', '第2句')}});
  jsonl(path.join(dir, 'calls.jsonl'), [{at:at(4), server:'compare', tool:'compare_outline'}, {at:at(11), server:'compare', tool:'compare_storyboard'}]);
  jsonl(path.join(st, 'self-reviews.jsonl'), [{at:at(5), step:0, gaps:[], changed:[]}, {at:at(12), step:2, gaps:[], changed:[]}]);
  jsonl(path.join(st, 'subagent-calls.jsonl'), [{at:at(9), name:'storyboard-artist', dir:'01-1-storyboard-artist', event:'start'}, {at:at(10), name:'storyboard-artist', dir:'01-1-storyboard-artist', event:'end'},
    {at:at(9), name:'storyboard-artist', dir:'02-2-storyboard-artist', event:'start'}]);
  write(path.join(st, 'generation-jobs.json'), {shot_001:{status:'running', isRedo:false, submittedAt:Date.now(), collected:false}});
  return fx;
}
const evaluate = fx => {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const d = await import(${JSON.stringify(path.join(ROOT, 'tools/lib/delivery.mjs'))});
const all = [0, 1, 2, 3, 4, 5], first = d.firstOpenStep(all);
console.log(JSON.stringify({old:d.deliveryGaps(all), gaps:d.resumeGaps(all), first, detail:d.resumeDetail(all.filter(s => s >= first))}));`], {cwd:ROOT, encoding:'utf8', env:fx.env(fx.dir)});
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout.trim().split('\n').at(-1));
};

test('第 2 步只存了部分段就停了：只看对照自评会当第 2 步做完，按产物判从第 2 步接', () => {
  const fx = stoppedMidStep2(), v = evaluate(fx);
  assert.ok(!v.old.some(g => /^第 2 步/u.test(g)), `老判断（只看对照自评）当第 2 步做完了：${v.old.join(' / ')}`);
  assert.ok(v.gaps.some(g => /^第 2 步：第 2 段还有 2 镜没有分镜/u.test(g)), v.gaps.join(' / '));
  assert.ok(v.gaps.some(g => /^第 3 步：.*画面还没落/u.test(g)), '第 3 步按产物也没做完（合进第 5 步的检查不再让它漏过去）');
  assert.ok(v.gaps.some(g => /^第 3 步：还有 1 条生成在途（shot_001）/u.test(g)));
  assert.equal(v.first, 2);
  fx.cleanup();
});

test('续跑交代现状：已存全的段不重写、只给没存的段派画师；没交回的画师列出来；在途的生成按任务号接着取、不重交', () => {
  const fx = stoppedMidStep2(), v = evaluate(fx), text = v.detail.join('\n');
  assert.match(text, /第 1 段已存全，不要重写/u);
  assert.match(text, /第 2 段还没有分镜，只给这几段派分镜画师/u);
  assert.match(text, /没交回就停了的分镜画师：02-2-storyboard-artist/u);
  assert.doesNotMatch(text, /01-1-storyboard-artist/u, '交回了的不列');
  assert.match(text, /还在生成的：shot_001——生成工具会按任务号接着取（collect_videos 收），不要重交/u);
  fx.cleanup();
});

test('产物都齐、对照自评也做过的步不算没做完：分镜全存了就不卡第 2 步', () => {
  const fx = stoppedMidStep2(), st = path.join(fx.dir, 'state');
  write(path.join(st, 'docs', 'storyboard.json'), {version:2, at:at(10), shots:Object.fromEntries([1, 2, 3, 4].map(i => [`shot_00${i}`, row(`shot_00${i}`, `第${i}句`)]))});
  const v = evaluate(fx);
  assert.ok(!v.gaps.some(g => /^第 2 步/u.test(g)), v.gaps.join(' / '));
  assert.equal(v.first, 3, '第 2 步齐了，从第 3 步（画面没落、还有在途）接');
  fx.cleanup();
});

test('编排器续跑用的是同一个判断（runtime/run.mjs 调 firstOpenStep，并把现状写进接着做的说明）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'runtime', 'run.mjs'), 'utf8');
  assert.match(src, /firstOpenStep\(allSteps\)/u);
  assert.match(src, /现状:resumeDetail\(steps\)/u);
  assert.match(src, /代码按产物核对的现状/u);
});
