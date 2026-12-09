import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultPrompt, promptValidation, validateBaseTags, validateFit } from '../lib/adcast-director.mjs';
import { VIDEO_MODEL_CANDIDATES, within } from '../lib/adcast-paths.mjs';
import { kindForName } from '../lib/adcast-media.mjs';

const catalog = {
  base: {
    gender: ['女', '男'],
    age_band: ['18-24', '25-30', '31-35'],
    role: ['职场白领', '学生', '教师'],
    body: ['偏瘦', '匀称'],
    hair: ['黑长直', '短发'],
    face_vibe: ['清秀', '成熟稳重'],
    makeup: ['素颜感', '淡妆'],
    marks: ['戴眼镜', '酒窝'],
  },
  fit: {
    category: ['AI工具', '教育培训'],
    platform: ['B站', '抖音'],
    content_form: ['口播种草', '口播测评'],
    selling_point: ['省时效率', '专业可信'],
  },
};

test('video model candidates include the probed happywan model', () => {
  const values = VIDEO_MODEL_CANDIDATES.map((item) => item.value);
  assert.ok(values.includes('wan3.0-video'));
  assert.ok(values.includes('happywan'));
});

test('promptValidation requires half-body and three-view clauses', () => {
  const good = '参考图人物。横屏 3:2 角色设定图：左侧主视半身正面像，右侧正面、侧面、背面三视图。';
  const v = promptValidation(good);
  assert.equal(v.ok, true);
  assert.equal(v.hasHalfBody, true);
  assert.equal(v.hasThreeView, true);
  assert.equal(v.strictIdentity, false);
  assert.deepEqual(v.missing, []);

  const strict = promptValidation('严格保持五官完全一致，不换脸；半身、三视图、正面、侧面、背面。');
  assert.equal(strict.ok, false);
  assert.ok(strict.missing.includes('允许适当改变'));

  const bad = promptValidation('一个人的正面照');
  assert.equal(bad.ok, false);
  assert.ok(bad.missing.includes('半身'));
  assert.ok(bad.missing.includes('三视图'));
});

test('defaultPrompt contains the required structure and passes validation', () => {
  const text = defaultPrompt({
    tags: { gender: '女', age_band: '25-30', role: '职场白领' },
    product: { name: '测试工具', scene: '办公室' },
    size: '1536*1024',
  });
  assert.match(text, /半身/);
  assert.match(text, /三视图/);
  assert.match(text, /正面/);
  assert.match(text, /侧面/);
  assert.match(text, /背面/);
  assert.match(text, /横屏 3:2/);
  assert.match(text, /适当调整/);
  assert.match(text, /表情自然平常/);
  assert.doesNotMatch(text, /严格保持/);
  assert.equal(promptValidation(text).ok, true);
});

test('validateBaseTags drops unknown labels and reports missing anchors', () => {
  const ok = validateBaseTags({
    gender: '女',
    age_band: '25-30',
    role: '职场白领',
    hair: '不存在的发型',
    marks: ['戴眼镜', '酒窝'],
  }, catalog);
  assert.equal(ok.complete, true);
  assert.equal(ok.tags.gender, '女');
  assert.equal(ok.tags.age_band, '25-30');
  assert.equal(ok.tags.role, '职场白领');
  assert.equal(ok.tags.hair, undefined);
  assert.deepEqual(ok.tags.marks, ['戴眼镜', '酒窝']);
  assert.ok(ok.warnings.some((w) => w.includes('不存在的发型')));

  const missing = validateBaseTags({ gender: '女' }, catalog);
  assert.equal(missing.complete, false);
  assert.ok(missing.missing.includes('age_band'));
  assert.ok(missing.missing.includes('role'));
});

test('validateFit accepts only catalog labels', () => {
  const ok = validateFit({ category: 'AI工具', platform: 'B站', content_form: '不存在' }, catalog);
  assert.equal(ok.fit.category, 'AI工具');
  assert.equal(ok.fit.platform, 'B站');
  assert.equal(ok.fit.content_form, undefined);
  assert.ok(ok.warnings.some((w) => w.includes('不存在')));
});

test('within blocks path traversal', () => {
  assert.throws(() => within('/tmp/root', '../escape'), /路径越界/);
  assert.throws(() => within('/tmp/root', '/etc/passwd'), /路径越界/);
  const ok = within('/tmp/root', 'a/b.png');
  assert.ok(ok.replace(/\\/g, '/').endsWith('a/b.png'));
});

test('kindForName recognizes supported media', () => {
  assert.equal(kindForName('ref.JPG'), 'image');
  assert.equal(kindForName('clip.mp4'), 'video');
  assert.equal(kindForName('notes.txt'), null);
});
