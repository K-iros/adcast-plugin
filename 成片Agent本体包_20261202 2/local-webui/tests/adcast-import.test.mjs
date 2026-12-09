import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLinks, parseCsvRows } from '../lib/adcast-csv.mjs';
import { isPrivateAddress, assertPublicUrl } from '../lib/adcast-fetch.mjs';
import { visionChatUrl } from '../lib/adcast-paths.mjs';
import { parseVisionJson, validateVisionResult } from '../lib/adcast-vision.mjs';
import { labelIssue, dimensionFor, tagIdFor, yamlTagLine } from '../lib/adcast-tags.mjs';

const catalog = {
  base: {
    gender: ['女', '男'],
    age_band: ['25-30', '31-35'],
    role: ['职场白领', '教师'],
    body: ['匀称'],
    hair: ['黑长直'],
    face_vibe: ['清秀'],
    makeup: ['淡妆'],
    marks: ['戴眼镜'],
  },
  fit: {
    category: ['AI工具'],
    platform: ['B站'],
    content_form: ['口播种草'],
    selling_point: ['省时效率'],
  },
};

test('CSV parses header column and dedupes URLs', () => {
  const text = [
    'url,name',
    'https://example.com/a.mp4,A',
    'https://example.com/a.mp4,A-dup',
    'https://example.com/b.jpg,B',
    '',
    '# comment,https://example.com/c.mp4',
  ].join('\n');
  const result = parseLinks(text);
  assert.equal(result.urls.length, 2);
  assert.equal(result.urls[0].url, 'https://example.com/a.mp4');
  assert.equal(result.urls[1].url, 'https://example.com/b.jpg');
  assert.ok(result.warnings.some((item) => item.includes('重复')));
});

test('CSV without header scans cells and handles quoted commas/newlines', () => {
  const rows = parseCsvRows('"标题,带逗号","https://example.com/x.mp4"\n"多行\n标题","https://example.com/y.mp4"\n');
  assert.equal(rows.length, 2);
  const result = parseLinks('"标题,带逗号","https://example.com/x.mp4"\n"多行\n标题","https://example.com/y.mp4"\n');
  assert.deepEqual(result.urls.map((item) => item.url), ['https://example.com/x.mp4', 'https://example.com/y.mp4']);
});

test('CSV respects the batch limit', () => {
  const lines = ['link'];
  for (let i = 0; i < 5; i += 1) lines.push(`https://example.com/${i}.mp4`);
  const result = parseLinks(lines.join('\n'), { limit: 3 });
  assert.equal(result.urls.length, 3);
  assert.equal(result.truncated, true);
});

test('private address guard covers IPv4/IPv6/metadata', () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', 'fe80::1']) {
    assert.equal(isPrivateAddress(address), true, address);
  }
  for (const address of ['8.8.8.8', '1.1.1.1', '2001:4860:4860::8888']) {
    assert.equal(isPrivateAddress(address), false, address);
  }
});

test('assertPublicUrl rejects localhost, credentials and odd ports', async () => {
  await assert.rejects(() => assertPublicUrl('http://127.0.0.1/a.mp4'), /内网|本机/u);
  await assert.rejects(() => assertPublicUrl('http://localhost/a.mp4'), /内网|本机/u);
  await assert.rejects(() => assertPublicUrl('https://user:pass@example.com/a.mp4'), /用户名|密码/u);
  await assert.rejects(() => assertPublicUrl('https://example.com:8080/a.mp4'), /80\/443/u);
  await assert.rejects(() => assertPublicUrl('ftp://example.com/a.mp4'), /http\/https/u);
});

test('vision chat URL derives the compatible endpoint', () => {
  const base = 'https://ws.example.com/api/v1';
  assert.equal(visionChatUrl(base), 'https://ws.example.com/compatible-mode/v1/chat/completions');
  assert.equal(
    visionChatUrl('https://ws.example.com/compatible-mode/v1'),
    'https://ws.example.com/compatible-mode/v1/chat/completions',
  );
  assert.equal(
    visionChatUrl(base, 'https://ws.example.com/compatible-mode/v1/chat/completions'),
    'https://ws.example.com/compatible-mode/v1/chat/completions',
  );
  assert.equal(
    visionChatUrl(base, 'https://other.example.com/v1'),
    'https://other.example.com/v1/chat/completions',
  );
});

test('vision JSON parser tolerates fences and prose', () => {
  assert.deepEqual(parseVisionJson('{"role":"教师"}'), { role: '教师' });
  assert.deepEqual(parseVisionJson('```json\n{"role":"教师"}\n```'), { role: '教师' });
  assert.deepEqual(parseVisionJson('结果如下：{"role":"教师"} 完毕'), { role: '教师' });
  assert.equal(parseVisionJson('not json'), null);
});

test('vision result keeps known labels and converts unknown to suggestions', () => {
  const result = validateVisionResult(
    {
      gender: '女',
      age_band: '25-30',
      role: '老板',
      body: '匀称',
      marks: ['戴眼镜', '戴眼镜', '酒窝', '胡须', '寸头'],
      new_tags: [{ field: 'role', label: '创业者' }],
      description: '一位女性',
      confidence: 1.7,
    },
    catalog,
  );
  assert.equal(result.tags.gender, '女');
  assert.equal(result.tags.role, undefined);
  assert.deepEqual(result.tags.marks, ['戴眼镜']);
  assert.ok(result.suggestions.some((item) => item.field === 'role' && item.label === '老板'));
  assert.ok(result.suggestions.some((item) => item.label === '创业者'));
  assert.equal(result.confidence, 1);
});

test('custom tag helpers validate and emit safe YAML', () => {
  assert.equal(labelIssue('老板'), '');
  assert.ok(labelIssue('a\nb'));
  assert.ok(labelIssue(''));
  assert.equal(dimensionFor('role'), 'social_role');
  assert.equal(dimensionFor('category'), 'fit');
  const id = tagIdFor('role', '老板');
  assert.match(id, /^custom_role_[0-9a-f]{8}$/u);
  const line = yamlTagLine({ tagId: id, dimension: 'social_role', field: 'role', label: '老板', promptPhrase: '老板' });
  assert.ok(line.includes('label: "老板"'));
  assert.ok(line.includes('field: "role"'));
  assert.ok(line.startsWith('  - {tag_id:'));
});
