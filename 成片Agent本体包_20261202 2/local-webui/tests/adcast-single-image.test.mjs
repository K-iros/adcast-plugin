import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createAdcastPaths } from '../lib/adcast-paths.mjs';
import { createAdcastStore, DEFAULT_VIDEO_SPEECH } from '../lib/adcast-store.mjs';
import { createAdcastPipeline } from '../lib/adcast-pipeline.mjs';
import { composeVideoPrompt } from '../lib/adcast-director.mjs';

const ffmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true, encoding: 'utf8' });
const enabled = !ffmpeg.error && ffmpeg.status === 0;
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1p8AAAAASUVORK5CYII=',
  'base64',
);

function setup({ committed = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adcast-single-'));
  const paths = createAdcastPaths({
    filmRoot: root,
    dataDir: path.join(root, 'data'),
    adcastFile: path.join(root, 'adcast.json'),
  });
  fs.mkdirSync(path.dirname(paths.adcastFile), { recursive: true });
  fs.writeFileSync(paths.adcastFile, JSON.stringify({ videoDuration: 10, videoRatio: '16:9', videoResolution: '720P', videoAudio: true }));
  const store = createAdcastStore(paths);
  const session = store.create({ briefText: '单图模式测试' });
  const dir = store.dirOf(session.id);
  fs.mkdirSync(path.join(dir, 'attempts', 'A1'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'attempts', 'A1', 'result.png'), PNG);
  session.imageMode = 'single';
  session.compositeFraming = 'half_body';
  session.state = committed ? 'committed' : 'prompt_ready';
  session.reference = { kind: 'character', id: 'CH0001', snapshot: { base_tags: { gender: '女', age_band: '25-30', role: '职场白领' } } };
  session.generation = {
    activeAttemptId: null,
    selectedAttemptId: 'A1',
    attempts: [{
      attemptId: 'A1',
      kind: 'character',
      imageMode: 'single',
      compositeFraming: 'half_body',
      status: 'succeeded',
      provider: 'gpt-image',
      asset: { rel: 'attempts/A1/result.png', sha256: 'a1', width: 1536, height: 864 },
    }],
  };
  session.sceneGeneration = { activeAttemptId: null, selectedSceneAttemptId: null, attempts: [] };
  session.prompt = {
    draft: '合成图 prompt',
    final: '合成图 prompt',
    size: '1536*864',
    imageMode: 'single',
    compositeFraming: 'half_body',
    stale: false,
    validation: { ok: true, missing: [] },
    history: [],
  };
  session.video = {
    prompt: {
      draft: composeVideoPrompt({ visual: '人物在客厅自然口播。', audioBgm: '室内轻微底噪。', dialogues: [] }),
      final: composeVideoPrompt({ visual: '人物在客厅自然口播。', audioBgm: '室内轻微底噪。', dialogues: [] }),
      stale: false,
      validation: { ok: true, missing: [] },
      history: [],
    },
    settings: { duration: 10, ratio: '16:9', resolution: '720P', audio: true, useSpeechReference: false, sceneMode: 'static' },
    assets: { characterAttemptId: 'A1', sceneAttemptId: null, compositeAttemptId: 'A1', imageMode: 'single', confirmed: false },
    speech: { ...DEFAULT_VIDEO_SPEECH },
    attempts: [],
    activeAttemptId: null,
    selectedAttemptId: null,
    lastError: null,
  };
  store.save(session);
  return { root, paths, store, session, dir };
}

function makeVideo() {
  const state = { submitCalls: [], duration: 2 };
  return {
    state,
    async submit(body) {
      state.submitCalls.push({ ...body });
      state.duration = Number(body.duration) || 2;
      return { taskId: 'task-single', taskStatus: 'PENDING' };
    },
    async poll() {
      return { state: 'succeeded', videoUrl: 'mock://single-video', rawStatus: 'SUCCEEDED', code: null, message: null, usage: null };
    },
    async download(url, dest) {
      assert.equal(url, 'mock://single-video');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const duration = state.duration;
      const r = spawnSync('ffmpeg', [
        '-hide_banner', '-y',
        '-f', 'lavfi', '-i', `color=c=black:s=320x240:d=${duration}`,
        '-f', 'lavfi', '-i', `sine=frequency=330:duration=${duration}`,
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-t', String(duration), '-shortest', dest,
      ], { windowsHide: true, encoding: 'utf8', timeout: 60_000 });
      if (r.status !== 0) throw new Error(r.stderr);
    },
  };
}

function makeImage() {
  const calls = [];
  return {
    calls,
    ready: () => true,
    async edit({ size, sizeKind, dest }) {
      calls.push({ size, sizeKind });
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, PNG);
      return { model: 'fake-image', sha256: 'fake', width: 1536, height: 864 };
    },
    async generate() {
      throw new Error('single mode must use edit, not generate');
    },
  };
}

test('single-mode generation uses scene-size edit and creates no scene attempt', { skip: !enabled }, async () => {
  const { paths, store, session, dir } = setup({ committed: false });
  const refFile = path.join(dir, 'ref.png');
  fs.writeFileSync(refFile, PNG);
  session.generation.selectedAttemptId = null;
  const originalGetRecord = store.getRecord.bind(store);
  const originalImageAbs = store.imageAbs.bind(store);
  store.getRecord = () => ({ record: { status: 'active', kind: 'character' }, index: {} });
  store.imageAbs = () => refFile;
  const image = makeImage();
  const pipeline = createAdcastPipeline({ paths, store, cli: {}, imageClient: image, videoClient: makeVideo(), notify: () => {} });
  try {
    const attempt = await pipeline.generate(session, { provider: 'gpt-image', size: '1536*864', imageMode: 'single' });
    assert.equal(attempt.status, 'succeeded');
    assert.equal(attempt.kind, 'character');
    assert.equal(attempt.imageMode, 'single');
    assert.equal(attempt.compositeFraming, 'half_body');
    assert.equal(attempt.size, '1536*864');
    assert.equal(image.calls[0].sizeKind, 'scene');
    assert.equal(session.generation.selectedAttemptId, attempt.attemptId);
    assert.equal(session.sceneGeneration.attempts.length, 0);
  } finally {
    store.getRecord = originalGetRecord;
    store.imageAbs = originalImageAbs;
  }
});

test('single-mode preflight and video submit one reference image', { skip: !enabled }, async () => {
  const { paths, store, session } = setup();
  session.video.settings.videoModel = 'happywan';
  const video = makeVideo();
  const pipeline = createAdcastPipeline({ paths, store, cli: {}, imageClient: makeImage(), videoClient: video, notify: () => {} });
  const preflight = pipeline.preflightVideo(session, { confirmed: true });
  assert.equal(preflight.imageMode, 'single');
  assert.equal(preflight.model, 'happywan');
  assert.equal(preflight.inputs.imageMode, 'single');
  assert.equal(preflight.inputs.scene, null);
  assert.equal(preflight.inputs.char.attemptId, 'A1');
  assert.ok(preflight.inputs.compositePath);
  const attempt = await pipeline.generateVideo(session, { confirmed: true }, preflight);
  assert.equal(attempt.status, 'succeeded');
  assert.equal(attempt.imageMode, 'single');
  assert.equal(attempt.model, 'happywan');
  assert.equal(attempt.characterAttemptId, 'A1');
  assert.equal(attempt.compositeAttemptId, 'A1');
  assert.equal(attempt.sceneAttemptId, null);
  assert.equal(video.state.submitCalls.length, 1);
  assert.equal(video.state.submitCalls[0].model, 'happywan');
  assert.equal(video.state.submitCalls[0].images.length, 1);
  assert.equal(video.state.submitCalls[0].characterImage, undefined);
  assert.equal(video.state.submitCalls[0].sceneImage, undefined);
  assert.equal(session.video.assets.imageMode, 'single');
  assert.equal(session.video.assets.compositeAttemptId, 'A1');
  assert.equal(session.video.assets.sceneAttemptId, null);
});
