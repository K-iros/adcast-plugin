// 第三步参考召回：导演预期标签 + 纯规则打分，素材库与角色库统一排名。
import { FIT_TAG_FIELDS } from './adcast-paths.mjs';
import { labelsOf } from './adcast-director.mjs';

const REQUIRED_WEIGHT = 3;
const BASE_WEIGHT = 1;
const FIT_WEIGHT = 1;
const KEYWORD_WEIGHT = 1;
const REASON_LIMIT = 6;

function uniqueWords(brief) {
  const words = [];
  for (const value of [...(brief?.search_keywords || []), brief?.product_name]) {
    const text = String(value || '').trim();
    if (text && !words.includes(text)) words.push(text);
  }
  return words;
}

// fit 记录里存 tag_id，brief/catalog 里存 label；这里做双向归一化。
export function createFitResolver(fitTagIds = {}) {
  const byLabel = new Map();
  const byTagId = new Map();
  for (const [field, pairs] of Object.entries(fitTagIds || {})) {
    if (!pairs || typeof pairs !== 'object') continue;
    for (const [label, tagId] of Object.entries(pairs)) {
      if (!label || !tagId) continue;
      byLabel.set(`${field}|${label}`, String(tagId));
      byTagId.set(`${field}|${tagId}`, String(label));
    }
  }
  function normalize(field, value) {
    if (value == null) return '';
    const raw = typeof value === 'object' ? value.tag_id || value.label || '' : value;
    const text = String(raw).trim();
    if (!text) return '';
    return byTagId.get(`${field}|${text}`) || text;
  }
  return {
    normalize,
    tagIdFor(field, label) {
      return byLabel.get(`${field}|${String(label || '').trim()}`) || '';
    },
    size: byTagId.size,
  };
}

// 给前端展示：导演在第二步生成的预期标签。
export function expectedTagsView(brief = {}) {
  const base = labelsOf(brief?.base_tags || {});
  const fit = {};
  for (const field of FIT_TAG_FIELDS) {
    const value = String(brief?.fit?.[field] || '').trim();
    if (value) fit[field] = value;
  }
  return { base, fit, keywords: uniqueWords(brief) };
}

export function scoreEntry(entry, brief = {}, resolver = createFitResolver()) {
  const tags = labelsOf(entry?.base_tags || {});
  const wanted = labelsOf(brief?.base_tags || {});
  const matched = [];
  let score = 0;
  const add = (group, field, label, points) => {
    score += points;
    matched.push({ group, field, label, points });
  };

  for (const field of ['gender', 'age_band', 'role']) {
    if (wanted[field] && tags[field] === wanted[field]) add('base', field, wanted[field], REQUIRED_WEIGHT);
  }
  for (const field of ['body', 'hair', 'face_vibe', 'makeup']) {
    if (wanted[field] && tags[field] === wanted[field]) add('base', field, wanted[field], BASE_WEIGHT);
  }
  const wantedMarks = Array.isArray(wanted.marks) ? wanted.marks : [];
  const entryMarks = Array.isArray(tags.marks) ? tags.marks : [];
  for (const mark of wantedMarks) {
    if (entryMarks.includes(mark)) add('mark', 'marks', mark, BASE_WEIGHT);
  }
  for (const field of FIT_TAG_FIELDS) {
    const wantedFit = String(brief?.fit?.[field] || '').trim();
    if (!wantedFit) continue;
    const wantedLabel = resolver.normalize(field, wantedFit);
    const entryLabel = resolver.normalize(field, entry?.fit?.[field]);
    if (wantedLabel && entryLabel === wantedLabel) add('fit', field, wantedLabel, FIT_WEIGHT);
  }

  const haystack = [entry?.display_name, ...Object.values(tags).flat()].join(' ').toLowerCase();
  for (const word of uniqueWords(brief)) {
    if (haystack.includes(word.toLowerCase())) add('keyword', 'keyword', word, KEYWORD_WEIGHT);
  }

  const hitLabels = [...new Set(matched.map((item) => item.label))];
  const reason = hitLabels.length
    ? `命中 ${hitLabels.slice(0, REASON_LIMIT).join('、')}`
    : '无标签命中，按最近入库排序';
  return { score, tags, matched, reason };
}

export function recallReferences({
  entries = [],
  brief = {},
  fitTagIds = {},
  limit = 10,
  dedupeImages = true,
  libraryCount = 0,
} = {}) {
  const resolver = createFitResolver(fitTagIds);
  const ranked = (Array.isArray(entries) ? entries : [])
    .map((entry, index) => ({ entry, index, ...scoreEntry(entry, brief, resolver) }))
    .sort(
      (a, b) =>
        b.score - a.score ||
        String(b.entry?.created_at || '').localeCompare(String(a.entry?.created_at || '')) ||
        String(a.entry?.id || '').localeCompare(String(b.entry?.id || '')) ||
        a.index - b.index,
    );

  const cap = Math.max(1, Number(limit) || 10);
  const items = [];
  const seenImages = new Set();
  let skippedDuplicates = 0;
  for (const row of ranked) {
    const imageKey = dedupeImages ? String(row.entry?.imageRel || '') : '';
    if (imageKey && seenImages.has(imageKey)) {
      skippedDuplicates += 1;
      continue;
    }
    if (imageKey) seenImages.add(imageKey);
    items.push({
      ...row.entry,
      score: row.score,
      matched: row.matched,
      reason: row.reason,
      tags: row.tags,
      rank: items.length + 1,
    });
    if (items.length >= cap) break;
  }

  const warnings = [];
  if (!ranked.length) {
    warnings.push(
      Number(libraryCount) > 0
        ? '没有带可用图片的素材或角色。'
        : '素材库和角色库都是空的。先去「素材库」上传素材，或在「角色库」确认已有角色。',
    );
  } else if (!items.length) {
    warnings.push('没有带可用图片的素材或角色。');
  } else if (!ranked.some((row) => row.score > 0)) {
    warnings.push('预期标签没有命中任何素材或角色，已按最近入库排序；也可以直接去两个库手动挑。');
  }

  return { items, warnings, total: ranked.length, skippedDuplicates };
}
