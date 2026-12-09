// v3.0：几条确定性工作归代码（不上字的镜头映射代码补、收工自评顺带记一轮）。中性假数据，不调模型、不花钱。
import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {neutralCase, ROOT} from './fixtures/neutral-case.mjs';

const fx = neutralCase({tag:'v30-steps', labels:{s001:{visualRole:'visual', mode:'character', texts:[]}}});
after(() => fx.cleanup());
const write = (file, value) => { fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, JSON.stringify(value)); };
write(path.join(fx.dir, 'packaging-refs', 'taxonomy.json'), {layers:{textPictureMode:{values:[{id:'card', label:'纯字卡'}, {id:'character', label:'人物演字点题'}]}, visualRole:{values:[{id:'packaging', label:'字为主'}, {id:'shared', label:'图文共担'}, {id:'visual', label:'画面为主'}]},
  textUse:{values:[{id:'conclusion', label:'结论'}]}, priority:{values:[{id:'peak', label:'重拍'}]}}});
write(path.join(fx.dir, 'packaging-refs', 'work', 'features.json'), [{id:'s001', paragraph:'p01', start:0, seconds:2, hasText:false, mode:'character', visualRole:'visual', uses:[]}]);
const call = (dir, file, tool, args, extra = {}) => spawnSync(process.execPath, ['scripts/mcp-call.mjs', `tools/${file}.mjs`, tool, JSON.stringify(args)], {cwd:ROOT, encoding:'utf8', timeout:120_000, env:{...fx.env(dir), ...extra}});

function run() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v30-steps-')), st = path.join(dir, 'state');
  write(path.join(dir, 'task.json'), {task:{playbook:'case-0to1', caseId:fx.caseId, product:fx.productId, steps:[4, 4]}});
  const text = '甲乙丙丁戊己庚辛';
  write(path.join(st, 'shots.json'), {fps:30, shots:[{id:'shot_001', paragraph:1, text, startFrame:0, endFrame:60, frames:60, seconds:2}]});
  write(path.join(st, 'alignment', 'shot_001.json'), {totalFrames:60, characters:Array.from(text).map((c, i) => ({index:i, character:c, startFrame:i * 7, endFrame:i * 7 + 6, startSeconds:i * 7 / 30, endSeconds:(i * 7 + 6) / 30}))});
  write(path.join(st, 'docs', 'storyboard.json'), {version:1, shots:{shot_001:{shotId:'shot_001', text, audienceGets:'甲', caseShot:'s001', plan:{effect:'甲', device:'甲', weight:'shared', why:'甲',
    elements:[{kind:'视频', layer:'底', genre:'类型甲', content:'甲的画面'}, {kind:'大字', layer:'叠层', content:'一句结论'}]}}}});
  return {dir, st};
}

test('不上字的镜头（packaging.save 的 no_text）：映射代码照分镜补（表意权重取分镜 weight、参考镜头取分镜引的、配合方式取案例标注），分镜要担的大字按这句原因记成没放', () => {
  const {dir, st} = run();
  const r = call(dir, 'packaging', 'save', {no_text:[{shot_id:'shot_001', why:'照案例这段不上字'}]}, {AGENT_NAME:'导演'});
  assert.match(r.stdout, /其中 1 镜不上字，映射代码补/u, r.stdout + r.stderr);
  assert.ok(fs.existsSync(path.join(st, 'packaging', 'shot_001.json')), r.stdout + r.stderr);
  const p = JSON.parse(fs.readFileSync(path.join(st, 'packaging', 'shot_001.json'), 'utf8'));
  assert.deepEqual(p.input.mapping, {visual_role:'shared', mode:'character', case_shot:'s001', learned:'不上字：照案例这段不上字', auto:true});
  assert.deepEqual(p.input.skipped, [{kind:'大字', element:'一句结论', why:'照案例这段不上字'}]);
  assert.deepEqual(p.input.texts, []);
  fs.rmSync(dir, {recursive:true, force:true});
});

test('收工自评顺带记一轮（workspace.record kind=review 带 round_name）：rounds.jsonl 里和单独记一轮同一个格式', () => {
  const {dir, st} = run();
  const r = call(dir, 'workspace', 'record', {kind:'review', step:4, round:1, gaps:[], outline_check:'和包装总纲对得上', round_name:'4-包装', decisions:['甲'], next:'合成'});
  assert.match(r.stdout, /已记第 4 步第 1 轮/u, r.stdout + r.stderr);
  const rounds = fs.readFileSync(path.join(st, 'rounds.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(rounds.length, 1);
  assert.deepEqual({round:rounds[0].round, thinking:rounds[0].thinking, decisions:rounds[0].decisions, next:rounds[0].next}, {round:'4-包装', thinking:'和包装总纲对得上', decisions:['甲'], next:'合成'});
  call(dir, 'workspace', 'record', {kind:'review', step:4, round:2, gaps:[], outline_check:'对得上'});
  assert.equal(fs.readFileSync(path.join(st, 'rounds.jsonl'), 'utf8').trim().split('\n').length, 1, '不给 round_name 就只记自评');
  const calls = fs.existsSync(path.join(dir, 'calls.jsonl')) ? fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)) : [];
  assert.ok(calls.every(c => c.tool === 'record_review' && c.via === 'record'), '日志记老工具名，另记 via 家族名');
  fs.rmSync(dir, {recursive:true, force:true});
});
