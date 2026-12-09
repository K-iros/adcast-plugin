import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createFitResolver,
  expectedTagsView,
  recallReferences,
  scoreEntry,
} from '../lib/adcast-recall.mjs';
import { refKind, refId, recommendationReason } from '../lib/adcast-reference.mjs';
import { defaultPrompt, defaultScenePrompt } from '../lib/adcast-director.mjs';

const fitTagIds = {
  category: { AI工具: 'fit_cat_ai_tool', 教育培训: 'fit_cat_education' },
  platform: { B站: 'fit_platform_bilibili', 抖音: 'fit_platform_douyin' },
};

const brief = {
  base_tags: {
    gender: '女',
    age_band: '25-30',
    role: '职场白领',
    marks: ['戴眼镜'],
  },
  fit: { category: 'AI工具', platform: 'B站' },
  search_keywords: ['效率'],
  product_name: 'AI笔记',
};

function entry(id, kind, overrides = {}) {
  return {
    id,
    kind,
    display_name: `${id} 素材`,
    imageRel: `assets/${id}.jpg`,
    created_at: '2026-12-03T10:00:00+08:00',
    base_tags: {
      gender: { tag_id: 'g_f', label: '女' },
      age_band: { tag_id: 'a_2530', label: '25-30' },
      role: { tag_id: 'r_off', label: '职场白领' },
      marks: [{ tag_id: 'm_glasses', label: '戴眼镜' }],
    },
    fit: { category: 'fit_cat_ai_tool', platform: 'fit_platform_bilibili' },
    ...overrides,
  };
}

test('refKind/refId support new kind:id and legacy materialId', () => {
  assert.equal(refKind({ kind: 'material', id: 'M0001' }), 'material');
  assert.equal(refKind({ kind: 'character', id: 'CH0001' }), 'character');
  assert.equal(refKind({ materialId: 'M0001' }), 'material');
  assert.equal(refKind({ id: 'CH0001' }), 'character');
  assert.equal(refKind({ kind: 'character', id: 'M0001' }), 'character');
  assert.equal(refKind(null), 'material');
  assert.equal(refId({ id: 'CH0001', materialId: 'M0001' }), 'CH0001');
  assert.equal(refId({ materialId: 'M0001' }), 'M0001');
  assert.equal(refId(null), '');
});

test('recommendationReason uses the selected card, falling back to legacy primary', () => {
  const rec = {
    cards: [
      { kind: 'character', id: 'CH0001', reason: '命中 男、教师' },
      { kind: 'material', id: 'M0001', reason: '命中 女' },
    ],
  };
  assert.equal(recommendationReason(rec, 'character', 'CH0001'), '命中 男、教师');
  assert.equal(recommendationReason(rec, 'material', 'M0001'), '命中 女');
  assert.equal(recommendationReason({ recommendation: { material_id: 'M0009', reason: '旧理由' } }, 'material', 'M0009'), '旧理由');
  assert.equal(recommendationReason(rec, 'material', 'M9999'), '');
});

test('createFitResolver maps fit labels and tag_ids both ways', () => {
  const resolver = createFitResolver(fitTagIds);
  assert.equal(resolver.normalize('category', 'fit_cat_ai_tool'), 'AI工具');
  assert.equal(resolver.normalize('category', 'AI工具'), 'AI工具');
  assert.equal(resolver.tagIdFor('category', 'AI工具'), 'fit_cat_ai_tool');
  assert.equal(resolver.normalize('category', { tag_id: 'fit_cat_education' }), '教育培训');
  assert.equal(resolver.size, 4);
});

test('scoreEntry weighs required/base/marks/fit/keyword and fixes the label-tag mismatch', () => {
  const resolver = createFitResolver(fitTagIds);
  const result = scoreEntry(entry('M0001', 'material', { display_name: '职场女性 · AI笔记' }), brief, resolver);
  const groups = result.matched.map((item) => `${item.group}:${item.field}:${item.label}`);
  assert.ok(groups.includes('base:gender:女'));
  assert.ok(groups.includes('base:age_band:25-30'));
  assert.ok(groups.includes('base:role:职场白领'));
  assert.ok(groups.includes('mark:marks:戴眼镜'));
  assert.ok(groups.includes('fit:category:AI工具'));
  assert.ok(groups.includes('fit:platform:B站'));
  assert.ok(groups.includes('keyword:keyword:AI笔记'));
  assert.equal(result.matched.find((item) => item.field === 'gender').points, 3);
  assert.equal(result.matched.find((item) => item.field === 'body'), undefined);
  assert.ok(result.score >= 12);
  assert.match(result.reason, /命中/);
});

test('material and character index entries with the same tags score identically', () => {
  const resolver = createFitResolver(fitTagIds);
  const material = scoreEntry(entry('M0001', 'material'), brief, resolver);
  const character = scoreEntry(entry('CH0001', 'character'), brief, resolver);
  assert.equal(character.score, material.score);
  assert.deepEqual(character.matched, material.matched);
});

test('recallReferences returns combined top 10 across both libraries', () => {
  const entries = [];
  for (let i = 1; i <= 8; i += 1) entries.push(entry(`M000${i}`, 'material', { created_at: `2026-12-03T10:0${i}:00+08:00` }));
  for (let i = 1; i <= 8; i += 1) entries.push(entry(`CH000${i}`, 'character', { created_at: `2026-12-03T11:0${i}:00+08:00` }));
  const result = recallReferences({ entries, brief, fitTagIds, limit: 10 });
  assert.equal(result.items.length, 10);
  assert.equal(result.total, 16);
  assert.ok(result.items.some((item) => item.kind === 'material'));
  assert.ok(result.items.some((item) => item.kind === 'character'));
  assert.deepEqual(result.items.map((item) => item.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test('recallReferences is deterministic for equal score and created_at', () => {
  const entries = [
    entry('M0002', 'material', { created_at: '2026-12-03T10:00:00+08:00' }),
    entry('M0001', 'material', { created_at: '2026-12-03T10:00:00+08:00' }),
  ];
  const result = recallReferences({ entries, brief, fitTagIds });
  assert.deepEqual(result.items.map((item) => item.id), ['M0001', 'M0002']);
});

test('recallReferences falls back to newest-first when no tags match', () => {
  const entries = [
    entry('M0001', 'material', { base_tags: {}, fit: {}, created_at: '2026-12-01T10:00:00+08:00' }),
    entry('M0002', 'material', { base_tags: {}, fit: {}, created_at: '2026-12-03T10:00:00+08:00' }),
  ];
  const result = recallReferences({ entries, brief: {}, fitTagIds: {} });
  assert.deepEqual(result.items.map((item) => item.id), ['M0002', 'M0001']);
  assert.ok(result.warnings.some((warning) => warning.includes('预期标签没有命中')));
});

test('recallReferences dedupes identical images and reports it', () => {
  const entries = [
    entry('M0001', 'material', { imageRel: 'assets/same.jpg' }),
    entry('CH0001', 'character', { imageRel: 'assets/same.jpg' }),
  ];
  const result = recallReferences({ entries, brief, fitTagIds });
  assert.equal(result.items.length, 1);
  assert.equal(result.skippedDuplicates, 1);
});

test('recallReferences reports empty libraries', () => {
  const result = recallReferences({ entries: [], brief, fitTagIds });
  assert.equal(result.items.length, 0);
  assert.ok(result.warnings.some((warning) => warning.includes('都是空的')));
});

test('recallReferences distinguishes "libraries empty" from "all entries filtered"', () => {
  const result = recallReferences({ entries: [], brief, fitTagIds, libraryCount: 3 });
  assert.equal(result.items.length, 0);
  assert.ok(result.warnings.some((warning) => warning.includes('没有带可用图片')));
  assert.ok(!result.warnings.some((warning) => warning.includes('都是空的')));
});

test('character reference scene fallback does not copy the character card background', () => {
  const text = defaultScenePrompt({ product: { name: '教育产品' }, characterReference: true });
  assert.match(text, /不要提取或复制其背景/);
  assert.match(text, /真实生活场景/);
  assert.match(text, /不要摄影棚/);
  assert.doesNotMatch(text, /保留参考图的环境/);
});

test('character reference prompt fallback understands the whole character card', () => {
  const text = defaultPrompt({ tags: { gender: '男' }, characterReference: true });
  assert.match(text, /整张图/);
  assert.match(text, /不要裁切/);
});

test('expectedTagsView exposes the director expected tags', () => {
  const view = expectedTagsView(brief);
  assert.equal(view.base.gender, '女');
  assert.deepEqual(view.base.marks, ['戴眼镜']);
  assert.equal(view.fit.category, 'AI工具');
  assert.deepEqual(view.keywords, ['效率', 'AI笔记']);
});
