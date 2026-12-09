import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256Text } from '../lib/adcast-paths.mjs';
import { audioMatchesSession, audioVoiceSha256, createDigitalHumanStore, DhStoreError } from '../lib/adcast-dh-store.mjs';

function tempPaths() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adcast-dh-'));
  const globalWs = path.join(root, 'data', 'adcast-library');
  return {
    root,
    globalWs,
    digitalHumansDir: path.join(globalWs, 'library', 'digital-humans'),
    digitalHumanSessionsDir: path.join(root, 'runs', 'digital-human-sessions'),
  };
}

function writeFake(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

const PROMPT = '【画面内容】：\n参考图人物口播。\n\n【背景音和bgm】：\n轻音乐\n\n【角色台词】：\n你好\n\n【表现力】：\n微笑\n\n【负面提示词】：\n水印';

test('digital human store allocates DH IDs, stores CAS assets and dedupes', () => {
  const paths = tempPaths();
  const store = createDigitalHumanStore(paths);
  store.init();
  const frame1 = writeFake(path.join(paths.root, 'frame1.jpg'), 'frame-one');
  const asset1 = store.putAssetFromFile(frame1, { timestampSeconds: 1.2, width: 1280, height: 720 });
  assert.match(asset1.path, /^assets\/[0-9a-f]{2}\/[0-9a-f]{2}\/[0-9a-f]{64}\.jpg$/u);
  assert.ok(fs.existsSync(store.assetAbs(asset1.path)));
  assert.equal(fs.existsSync(frame1), false);
  const created = store.createTemplate({
    displayName: '数字人一',
    baseTags: { gender: '女', age_band: '25-30', role: '职场白领', marks: ['戴眼镜'] },
    fit: { category: 'AI工具' },
    referenceImage: asset1,
    videoPrompt: { text: PROMPT, validation: { ok: true } },
    identity: { description: '25-30岁女性' },
    source: { sessionId: 's', videoAttemptId: 'v' },
  });
  assert.equal(created.deduped, false);
  assert.equal(created.record.digital_human_id, 'DH0001');
  const frame2 = writeFake(path.join(paths.root, 'frame2.jpg'), 'frame-two');
  const asset2 = store.putAssetFromFile(frame2, { timestampSeconds: 2 });
  const second = store.createTemplate({
    displayName: '数字人二',
    baseTags: {},
    fit: {},
    referenceImage: asset2,
    videoPrompt: { text: PROMPT },
  });
  assert.equal(second.record.digital_human_id, 'DH0002');
  const duplicateFrame = writeFake(path.join(paths.root, 'frame1b.jpg'), 'frame-one');
  const duplicateAsset = store.putAssetFromFile(duplicateFrame, {});
  const duplicate = store.createTemplate({
    displayName: '重复',
    baseTags: {},
    fit: {},
    referenceImage: duplicateAsset,
    videoPrompt: { text: PROMPT },
  });
  assert.equal(duplicate.deduped, true);
  assert.equal(duplicate.record.digital_human_id, 'DH0001');
  const index = JSON.parse(fs.readFileSync(path.join(paths.digitalHumansDir, 'index.json'), 'utf8'));
  assert.equal(index.next_seq, 3);
  assert.equal(index.entries.length, 2);
});

test('digital human store lists, archives and validates IDs', () => {
  const paths = tempPaths();
  const store = createDigitalHumanStore(paths);
  store.init();
  const frame = writeFake(path.join(paths.root, 'f.jpg'), 'frame');
  const asset = store.putAssetFromFile(frame, {});
  const created = store.createTemplate({
    displayName: '可归档',
    baseTags: { role: '教师' },
    fit: {},
    referenceImage: asset,
    videoPrompt: { text: PROMPT },
    identity: { description: '教师' },
  });
  assert.equal(store.list({ status: 'active' }).total, 1);
  assert.equal(store.list({ query: '教师' }).total, 1);
  assert.throws(() => store.get('../../x'), (error) => error instanceof DhStoreError && error.status === 400);
  assert.throws(() => store.assetAbs('../escape'), /路径越界/u);
  store.archive(created.record.digital_human_id);
  assert.equal(store.list({ status: 'active' }).total, 0);
  assert.equal(store.list({ status: 'all' }).total, 1);
  assert.equal(store.get(created.record.digital_human_id).status, 'archived');
});

test('digital human sessions persist, update revisions and recover interrupted state', () => {
  const paths = tempPaths();
  const store = createDigitalHumanStore(paths);
  store.init();
  const frame = writeFake(path.join(paths.root, 'f.jpg'), 'frame');
  const asset = store.putAssetFromFile(frame, {});
  const { record } = store.createTemplate({
    displayName: '模板',
    baseTags: {},
    fit: {},
    referenceImage: asset,
    videoPrompt: { text: PROMPT },
  });
  const session = store.createSession({ template: record, lines: '你好', voice: '声音沉稳、浑厚，带一点烟嗓', prompt: 'p', promptValidation: { ok: true } });
  assert.match(session.id, /^[0-9]{8}-[0-9]{6}-[0-9]{3}-[0-9a-f]{4}$/u);
  assert.equal(session.voice, '声音沉稳、浑厚，带一点烟嗓');
  assert.equal(session.videoModel, '');
  assert.equal(audioVoiceSha256(session.audio), session.audio.voiceSha256);
  assert.equal(fs.existsSync(path.join(store.sessionDir(session.id), 'audio')), true);
  const loaded = store.getSession(session.id);
  loaded.lines = '新台词';
  loaded.audio.status = 'generating';
  store.saveSession(loaded);
  assert.equal(store.getSession(session.id).revision, 2);
  const result = store.recover();
  assert.ok(result.recovered >= 1);
  assert.equal(store.getSession(session.id).audio.status, 'failed');
  assert.equal(store.listSessions().length, 1);
});

test('legacy audio without voice hash matches empty voice; changing voice invalidates', () => {
  const paths = tempPaths();
  const store = createDigitalHumanStore(paths);
  store.init();
  const frame = writeFake(path.join(paths.root, 'f.jpg'), 'frame');
  const asset = store.putAssetFromFile(frame, {});
  const { record } = store.createTemplate({
    displayName: '模板',
    baseTags: {},
    fit: {},
    referenceImage: asset,
    videoPrompt: { text: PROMPT },
  });
  const session = store.createSession({ template: record, lines: '你好', prompt: 'p', promptValidation: { ok: true } });
  const legacy = store.getSession(session.id);
  delete legacy.voice;
  delete legacy.voiceSha256;
  legacy.audio.status = 'succeeded';
  legacy.audio.linesSha256 = legacy.linesSha256;
  delete legacy.audio.voiceSha256;
  store.saveSession(legacy);
  const normalized = store.getSession(session.id);
  assert.equal(normalized.voice, '');
  assert.equal(audioMatchesSession(normalized), true);
  normalized.voice = '声音低沉、有磁性';
  normalized.voiceSha256 = sha256Text(normalized.voice);
  store.saveSession(normalized);
  assert.equal(audioMatchesSession(store.getSession(session.id)), false);
});
