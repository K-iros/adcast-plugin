// 单测：全片音效规则（v2.8）——同一个音效全片最多 2 次、相邻两处不同；用满了换同类，同类都满就不出声；同一帧同一个音效算一次。
import test from 'node:test';
import assert from 'node:assert/strict';
import {allocateFilmSfx, applyFilmSfxRule, SFX_MAX_USES} from '../tools/lib/sfx-rule.mjs';

const pool = ['a', 'b', 'c'].map(k => ({id:k, key:k}));
const cues = keys => keys.map(k => ({id:k, key:k, candidates:pool}));
const audible = r => r.filter(d => d.action !== 'mute').map(d => d.key);
const check = keys => {
  const counts = {}; for (const k of keys) counts[k] = (counts[k] || 0) + 1;
  assert.ok(Object.values(counts).every(n => n <= SFX_MAX_USES), `有音效超过 ${SFX_MAX_USES} 次：${keys.join(',')}`);
  assert.ok(keys.every((k, i) => i === 0 || k !== keys[i - 1]), `有相邻重复：${keys.join(',')}`);
};

test('能留原音效就留：不超次数、不相邻重复的不改', () => {
  const r = allocateFilmSfx(cues(['a', 'b', 'a', 'b']));
  assert.deepEqual(r.map(d => d.action), ['keep', 'keep', 'keep', 'keep']);
});

test('用满了换同类：每个最多 2 次、相邻不同；同类只有 3 个时最多出 6 声，多的不出声', () => {
  const r = allocateFilmSfx(cues(['a', 'b', 'a', 'b', 'a', 'a', 'a', 'b']));
  check(audible(r));
  assert.equal(audible(r).length, 6);
  assert.equal(r.filter(d => d.action === 'mute').length, 2);
  assert.ok(r.filter(d => d.action === 'mute').every(d => /不出声/u.test(d.reason)));
});

test('同类少时不提前用光：先到先用会多静一处，这时按剩余次数挑', () => {
  // 先到先用：a b a b 都留，后面只剩 c，c 不能连着用 → 只出 5 声；按剩余次数挑能出 6 声
  const r = allocateFilmSfx(cues(['a', 'b', 'a', 'b', 'a', 'a', 'a']));
  check(audible(r));
  assert.equal(audible(r).length, 6);
});

test('同类只有一个：相邻的那处不出声（不出声的那处不算“相邻”）', () => {
  const one = [{id:'a', key:'a'}];
  const r = allocateFilmSfx([{id:'a', key:'a', candidates:one}, {id:'a', key:'a', candidates:one}, {id:'x', key:'x', candidates:[]}, {id:'a', key:'a', candidates:one}]);
  assert.deepEqual(r.map(d => d.action), ['keep', 'mute', 'keep', 'keep']);
  check(audible(r));
});

// ---- 在合并稿上执行 ----
const lib = {
  catalog:{soundEffects:['s1', 's2', 's3', 's4'].map(id => ({id, uri:`/${id}.wav`})), assets:[], stickers:[{id:'st1', emotion:'肯定', entrySoundEffectId:'s4'}],
    registry:{soundEffectIds:['s1', 's2', 's3', 's4'], atomTags:{soundEffects:{s1:['正常'], s2:['正常'], s3:['正常'], s4:['肯定']}}}},
  TEXT_SOUND_EMOTIONS:['正常', '肯定'],
  selectTextEmotionSound:({registry, emotions}) => { const ids = registry.soundEffectIds.filter(id => (registry.atomTags.soundEffects[id] || []).includes(emotions[0])).sort(); return {id:ids[0] || null, candidateIds:ids}; },
};
const text = (id, frame, sound) => ({id, type:'text', startFrame:frame, endFrame:frame + 30, soundEffectId:sound});
const shot = (n, startFrame, elements) => ({runId:`p__shot_00${n}`, shotId:`shot_00${n}`, order:n, startFrame, authoring:{shotId:`shot_00${n}`, elements}, authoringSha256:'old'});

test('合并稿：同一帧同一个音效算一次；不出声的贴纸不算；改过的镜头重算校验值', () => {
  const merged = {projectId:'p', contentShots:[
    shot(1, 0, [text('text_001', 0, 's1'), text('text_002', 0, 's1'), {id:'emotion_001', type:'sticker', stickerId:'st1', startFrame:10, endFrame:40, soundEffectId:null}]),
    shot(2, 100, [text('text_001', 0, 's1')]),
    shot(3, 200, [text('text_001', 0, 's1')]),
  ]};
  merged.timelineItems = merged.contentShots.map(c => ({kind:'content', ...c}));
  const r = applyFilmSfxRule(merged, lib);
  assert.equal(r.改前.共几处, 3, '同一帧的两处 s1 算一次，静音贴纸不算');
  assert.equal(r.改前.相邻重复, 2);
  assert.equal(r.改后.相邻重复, 0);
  assert.deepEqual(r.改后.超过2次的, []);
  const [a, b] = merged.contentShots[0].authoring.elements;
  assert.equal(a.soundEffectId, b.soundEffectId, '同一帧的两处跟着一起换');
  assert.notEqual(merged.contentShots[1].authoring.elements[0].soundEffectId, a.soundEffectId);
  const changed = merged.contentShots.filter(c => c.authoringSha256 !== 'old').map(c => c.shotId);
  assert.ok(changed.length >= 1);
  for (const c of merged.contentShots) if (c.authoringSha256 === 'old') assert.ok(!r.改动.some(x => x.镜 === c.shotId));
  assert.equal(merged.timelineItems.find(t => t.runId === 'p__shot_002').authoring, merged.contentShots[1].authoring, 'timelineItems 指向改过的镜头');
});
