// 单测（v2.9.28）：包装师开工一次给全——导演的策略文档按段分了小标题就只带通用部分和本段那一节。中性的假数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ownSection, callTool} from '../tools/lib/kickoff.mjs';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

const DOC = ['# 本片包装策略', '', '## 总体', '统一风格，少用花字。', '', '## 分段', '### 第 1 段（开头）', '第一段放两处字。', '### 第 2 段（中段）', '第二段放一张贴纸。', '### 第 3 段（结尾）', '第三段不放。', '## 附：检查清单', '对照案例。'].join('\n');
test('按段写了小标题：只留开头的通用部分和本段那一节', () => {
  const s = ownSection(DOC, 2);
  assert.match(s, /统一风格/u); assert.match(s, /第二段放一张贴纸/u);
  assert.doesNotMatch(s, /第一段放两处字/u); assert.doesNotMatch(s, /第三段不放/u);
  assert.match(s, /其余各段的策略见/u);
});
test('没按段分、或者只有一段：整篇照给', () => {
  const plain = '# 策略\n全片统一风格。';
  assert.equal(ownSection(plain, 2), plain);
  assert.equal(ownSection('# 策略\n### 第 1 段\n只有一段', 1), '# 策略\n### 第 1 段\n只有一段');
});

test('预取调工具不继承调用方工具服务的开放限定（不然一个工具都不开放）', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-kick-')); fs.mkdirSync(path.join(dir, 'state', 'docs'), {recursive:true});
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify({task:{playbook:'case-0to1'}}));
  fs.writeFileSync(path.join(dir, 'state', 'docs', 'note.md'), '一份文档');
  const old = process.env.AGENT_EXPOSE; process.env.AGENT_EXPOSE = 'start_subagents';
  try {
    const r = await callTool({root:ROOT, envFile:path.join(ROOT, 'environment.json'), filmDir:dir, file:'workspace', tool:'read_doc', args:{name:'note'}, saveDir:path.join(dir, 'k')});
    assert.ok(!r.error, r.error); assert.match(r.text, /一份文档/u);
  } finally { if (old === undefined) delete process.env.AGENT_EXPOSE; else process.env.AGENT_EXPOSE = old; fs.rmSync(dir, {recursive:true, force:true}); }
});

test('包装师预取案例参考镜头按配合方式取（v2.9.35，case_packaging_refs 的 mode 必填）：对应段里有字镜头最常见的两种，权重对得上的多算一份；对应段没有就按全片', async () => {
  const {refModes} = await import('../tools/lib/kickoff.mjs');
  const f = (id, paragraph, mode, visualRole, hasText = true) => [id, {id, paragraph, mode, visualRole, hasText}];
  const refs = {byShot:Object.fromEntries([f('a', 'q1', 'card', 'packaging'), f('b', 'q1', 'backdrop', 'shared'), f('c', 'q1', 'backdrop', 'visual'), f('d', 'q1', 'annotate', 'shared'), f('e', 'q2', 'card', 'packaging'), f('g', 'q1', 'walkthrough', 'shared', false)])};
  assert.deepEqual(refModes(refs, ['q1'], []), ['backdrop', 'card']);
  assert.deepEqual(refModes(refs, ['q1'], ['shared']), ['backdrop', 'annotate'], '权重和本段一样的多算一份');
  assert.deepEqual(refModes(refs, ['q9'], []), ['card', 'backdrop'], '对应段没有有字镜头就按全片数');
  assert.deepEqual(refModes(null, ['q1'], []), []);
});
