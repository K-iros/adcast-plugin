// 单测：整段一次判大字（v2.9.7，tools/lib/text-judge.mjs judgeShots）。用假判定（AGENT_JUDGE_MOCK），不调 Codex。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

test('整段判大字：几镜一次判完，按镜交回；判过的走缓存；结果和逐镜判一致', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-judge-'));
  fs.mkdirSync(path.join(dir, 'state'), {recursive:true});
  process.env.AGENT_RUN_DIR = dir; process.env.AGENT_FILM_DIR = dir; process.env.AGENT_JUDGE_MOCK = path.join(ROOT, 'tests/fixtures/judge-mock.mjs');
  const {judgeShots, judgeTexts} = await import('../tools/lib/text-judge.mjs');
  const list = [{shotId:'shot_001', shotText:'遇到陌生题就慌', texts:[{text:'陌生题', asr_phrase:'陌生题'}, {text:'陌生', asr_phrase:'陌生'}]}, {shotId:'shot_002', shotText:'换个问法就卡住', texts:[{text:'换问法', asr_phrase:'换个问法'}]}];
  const got = await judgeShots(list);
  assert.deepEqual(Object.keys(got), ['shot_001', 'shot_002']);
  assert.equal(got.shot_001.items.length, 2); assert.equal(got.shot_001.items[1].是关键, false, '假判定把“陌生”判成不是关键');
  assert.equal(got.shot_002.items[0].是关键, true);
  const cache = JSON.parse(fs.readFileSync(path.join(dir, 'state', 'text-judge.json'), 'utf8'));
  assert.equal(Object.keys(cache).length, 3, '每处一条缓存');
  const one = await judgeTexts(list[0]);
  assert.deepEqual(one.items.map(x => [x.text, x.是关键]), got.shot_001.items.map(x => [x.text, x.是关键]), '和逐镜判走同一个缓存');
  fs.rmSync(dir, {recursive:true, force:true});
});
