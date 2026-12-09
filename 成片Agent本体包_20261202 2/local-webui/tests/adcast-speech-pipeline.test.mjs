import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { createAdcastPaths } from '../lib/adcast-paths.mjs';
import { createAdcastStore, DEFAULT_VIDEO_SPEECH } from '../lib/adcast-store.mjs';
import { createAdcastPipeline } from '../lib/adcast-pipeline.mjs';
import { createAdcastService } from '../lib/adcast-api.mjs';
import { speechInputs } from '../lib/adcast-speech.mjs';

const ffmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true, encoding: 'utf8' });
const enabled = !ffmpeg.error && ffmpeg.status === 0;
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z1p8AAAAASUVORK5CYII=',
  'base64',
);

const AUDIO_PROFILE = {
  character: '25-30岁女性，职场白领，黑长直，清秀淡妆',
  tone: '轻松、亲切，像对朋友分享',
  pacing: '中速，短停顿，重点词略提',
  style: '聊天式口播',
};

function makePrompt(dialogues = '大家好，欢迎来到今天的分享。') {
  return [
    '【画面内容】：',
    '图片1为角色参考图：保持人物长相、发型、服装一致。',
    '图片2为场景参考图：保持空间布局与光线。',
    '人物在窗边自然口播，中景。',
    '',
    '【背景音和bgm】：',
    '轻快的木吉他配乐。',
    '',
    '【角色台词】：',
    dialogues,
    '',
    '【表现力】：',
    '微笑，语速稍缓，重点处停顿。',
    '',
    '【拍摄风格】：',
    '真实自然的口播拍摄，中景，自然光，镜头稳定。',
    '',
    '【负面提示词】：',
    '水印，字幕。',
  ].join('\n');
}

function setup(dialogues) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adcast-speech-pipe-'));
  const paths = createAdcastPaths({
    filmRoot: root,
    dataDir: path.join(root, 'data'),
    adcastFile: path.join(root, 'adcast.json'),
  });
  fs.mkdirSync(path.dirname(paths.adcastFile), { recursive: true });
  fs.writeFileSync(
    paths.adcastFile,
    JSON.stringify({
      seedAudioApiKey: 'test-key',
      seedAudioBaseUrl: 'http://127.0.0.1:1',
      seedAudioModel: 'seed-audio-test',
      videoApiKey: 'test-key',
      videoBaseUrl: 'http://127.0.0.1:1',
      videoModel: 'wan3.0-video',
      videoDuration: 10,
      videoRatio: '16:9',
      videoResolution: '720P',
      videoAudio: true,
    }),
  );
  const store = createAdcastStore(paths);
  const session = store.create({ briefText: '测试口播' });
  const dir = store.dirOf(session.id);
  for (const [id, name] of [['A1', 'char.png'], ['A2', 'char2.png'], ['S1', 'scene.png']]) {
    fs.mkdirSync(path.join(dir, 'attempts', id), { recursive: true });
    fs.writeFileSync(path.join(dir, 'attempts', id, name), PNG);
  }
  session.state = 'committed';
  session.generation = {
    activeAttemptId: null,
    selectedAttemptId: 'A1',
    attempts: [
      { attemptId: 'A1', status: 'succeeded', asset: { rel: 'attempts/A1/char.png' } },
      { attemptId: 'A2', status: 'succeeded', asset: { rel: 'attempts/A2/char2.png' } },
    ],
  };
  session.sceneGeneration = {
    activeAttemptId: null,
    selectedSceneAttemptId: 'S1',
    attempts: [{ attemptId: 'S1', status: 'succeeded', asset: { rel: 'attempts/S1/scene.png' } }],
  };
  session.video = {
    prompt: {
      draft: makePrompt(dialogues),
      final: makePrompt(dialogues),
      stale: false,
      source: 'user',
      validation: { ok: true, missing: [] },
      history: [],
      audioProfile: { ...AUDIO_PROFILE },
    },
    settings: {
      duration: 10,
      ratio: '16:9',
      resolution: '720P',
      audio: true,
      useSpeechReference: true,
      sceneMode: 'static',
      shootStyle: 'auto',
      shootStyleCustom: '',
    },
    assets: { characterAttemptId: 'A1', sceneAttemptId: 'S1', confirmed: true },
    speech: { ...DEFAULT_VIDEO_SPEECH },
    attempts: [],
    activeAttemptId: null,
    selectedAttemptId: null,
    lastError: null,
  };
  store.save(session);
  return { root, paths, store, session, dir };
}

function makeAudio(duration = 2) {
  const state = { duration, generateCalls: 0, failNext: false, lastPrompt: '', lastImage: '' };
  return {
    state,
    async generate({ text, referenceImagePath }) {
      state.generateCalls += 1;
      state.lastPrompt = text;
      state.lastImage = referenceImagePath;
      if (state.failNext) throw new Error('mock Seed-Audio failure');
      return { audioUrl: 'mock://audio', model: 'seed-audio-test', requestId: 'r1', subtitleUrls: [] };
    },
    async download(url, dest) {
      assert.equal(url, 'mock://audio');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const r = spawnSync(
        'ffmpeg',
        ['-hide_banner', '-y', '-f', 'lavfi', '-i', `sine=frequency=440:duration=${state.duration}`, '-c:a', 'pcm_s16le', '-t', String(state.duration), dest],
        { windowsHide: true, encoding: 'utf8', timeout: 60_000 },
      );
      if (r.status !== 0) throw new Error(r.stderr);
      return { path: dest };
    },
    async downloadSubtitle() {
      throw new Error('subtitles are not used in adcast speech');
    },
  };
}

function makeVideo({ rejectReference = false, noAudio = false } = {}) {
  const state = { submitCalls: [], duration: 2 };
  return {
    state,
    async submit(body) {
      state.submitCalls.push({ ...body });
      if (rejectReference && Array.isArray(body.audioUris) && body.audioUris.length) {
        const error = new Error('InvalidParameter: reference_audio is not accepted');
        error.status = 422;
        error.code = 'InvalidParameter';
        throw error;
      }
      state.duration = Number(body.duration) || 2;
      return { taskId: 'task-1', taskStatus: 'PENDING' };
    },
    async poll() {
      return { state: 'succeeded', videoUrl: 'mock://video', rawStatus: 'SUCCEEDED', code: null, message: null, usage: null };
    },
    async download(url, dest) {
      assert.equal(url, 'mock://video');
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      const duration = state.duration;
      const args = ['-hide_banner', '-y', '-f', 'lavfi', '-i', `color=c=black:s=320x240:d=${duration}`];
      if (!noAudio) {
        args.push('-f', 'lavfi', '-i', `sine=frequency=330:duration=${duration}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-t', String(duration), '-shortest', dest);
      } else {
        args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-t', String(duration), dest);
      }
      const r = spawnSync('ffmpeg', args, { windowsHide: true, encoding: 'utf8', timeout: 60_000 });
      if (r.status !== 0) throw new Error(r.stderr);
    },
  };
}

function makePipeline(paths, store, audio, video) {
  return createAdcastPipeline({
    paths,
    store,
    cli: {},
    audioClient: audio,
    videoClient: video,
    notify: () => {},
  });
}

class HttpError extends Error {
  constructor(status, message, { code = 'HTTP_ERROR', hint = '' } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.hint = hint;
  }
}

function mockRes() {
  return {
    statusCode: null,
    headers: {},
    body: '',
    writableEnded: false,
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value;
    },
    getHeader(name) {
      return this.headers[String(name).toLowerCase()];
    },
    writeHead(code, headers = {}) {
      this.statusCode = code;
      for (const [name, value] of Object.entries(headers || {})) this.headers[String(name).toLowerCase()] = value;
      return this;
    },
    end(chunk) {
      if (chunk) this.body += chunk;
      this.writableEnded = true;
    },
  };
}

function mockHelpers() {
  return {
    HttpError,
    sendJson(res, status, data) {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(data));
    },
    async readJsonBody(req) {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      return raw ? JSON.parse(raw) : {};
    },
    safeSeg: (value) => String(value || ''),
    resolveInside: (base, rel) => path.join(base, rel),
    serveRaw: async () => {},
    broadcast: () => {},
  };
}

test('single-speaker speech becomes a Wan reference-audio video', { skip: !enabled }, async () => {
  process.env.ADCAST_VIDEO_POLL_SECONDS = '3';
  const { paths, store, session } = setup('主播：大家好，欢迎来到今天的分享。');
  const audio = makeAudio(2);
  const video = makeVideo();
  const pipeline = makePipeline(paths, store, audio, video);

  const result = await pipeline.generateSpeech(session);
  assert.equal(result.speech.status, 'succeeded');
  assert.ok(result.speech.asset.durationSeconds >= 1.8);
  assert.equal(result.speech.asset.referenceRel, result.speech.asset.rel);
  assert.equal(result.speech.asset.truncated, false);
  assert.match(audio.state.lastPrompt, /参考图中人物的性别、年龄与气质匹配音色：/u);
  assert.match(audio.state.lastPrompt, /【画面角色属性描述】/u);
  assert.match(audio.state.lastPrompt, /【语气】/u);
  assert.match(audio.state.lastPrompt, /【节奏】/u);
  assert.match(audio.state.lastPrompt, /【风格】/u);
  assert.match(audio.state.lastPrompt, /【台词】/u);
  assert.doesNotMatch(audio.state.lastPrompt, /背景音和配乐/u);
  assert.equal(audio.state.lastImage, path.join(store.dirOf(session.id), 'attempts', 'A1', 'char.png'));

  const preflight = pipeline.preflightVideo(session, { confirmed: true });
  assert.equal(preflight.audioMode, 'reference');
  assert.equal(preflight.duration, 2);
  assert.ok(preflight.referenceAbs && fs.existsSync(preflight.referenceAbs));

  const attempt = await pipeline.generateVideo(session, { confirmed: true }, preflight);
  assert.equal(attempt.status, 'succeeded');
  assert.equal(attempt.audioMode, 'reference');
  assert.equal(attempt.asset.hasAudio, true);
  assert.equal(video.state.submitCalls.length, 1);
  assert.equal(video.state.submitCalls[0].audioUris.length, 1);
  assert.equal(video.state.submitCalls[0].audio, true);
  assert.equal(video.state.submitCalls[0].duration, 2);
  assert.equal(video.state.submitCalls[0].ratio, '16:9');
  assert.match(video.state.submitCalls[0].prompt, /参考音频 Audio 1/u);
  assert.equal((video.state.submitCalls[0].prompt.match(/参考音频 Audio 1/gu) || []).length, 1);
  assert.match(attempt.prompt, /参考音频 Audio 1/u);
  assert.equal(attempt.sourcePrompt, session.video.prompt.final);
  assert.doesNotMatch(attempt.sourcePrompt, /参考音频 Audio 1/u);
  assert.equal(session.video.selectedAttemptId, attempt.videoAttemptId);
});

test('speech over 15s is trimmed for Wan reference', { skip: !enabled }, async () => {
  process.env.ADCAST_VIDEO_POLL_SECONDS = '3';
  const { paths, store, session } = setup();
  const audio = makeAudio(18);
  const video = makeVideo();
  const pipeline = makePipeline(paths, store, audio, video);

  const result = await pipeline.generateSpeech(session);
  assert.equal(result.speech.status, 'succeeded');
  assert.equal(result.speech.asset.truncated, true);
  assert.ok(result.speech.asset.referenceDurationSeconds <= 15.001);
  assert.ok(result.speech.asset.referenceDurationSeconds >= 14);
  assert.notEqual(result.speech.asset.referenceRel, result.speech.asset.rel);
  assert.ok(result.speech.asset.referenceBytes > 0);

  const preflight = pipeline.preflightVideo(session, { confirmed: true });
  assert.equal(preflight.duration, 15);
  const attempt = await pipeline.generateVideo(session, { confirmed: true }, preflight);
  assert.equal(attempt.status, 'succeeded');
  assert.equal(attempt.duration, 15);
  assert.equal(attempt.speech.truncated, true);
  assert.equal(video.state.submitCalls[0].duration, 15);
});

test('multi-speaker prompts stay on Wan native audio', { skip: !enabled }, async () => {
  process.env.ADCAST_VIDEO_POLL_SECONDS = '3';
  const { paths, store, session } = setup('A：第一句。\nB：第二句。');
  const audio = makeAudio(2);
  const video = makeVideo();
  const pipeline = makePipeline(paths, store, audio, video);

  await assert.rejects(pipeline.generateSpeech(session), (error) => error.code === 'MULTI_SPEAKER');
  const preflight = pipeline.preflightVideo(session, { confirmed: true, duration: 12 });
  assert.equal(preflight.audioMode, 'wan-native');
  assert.equal(preflight.duration, 12);
  const attempt = await pipeline.generateVideo(session, { confirmed: true, duration: 12 }, preflight);
  assert.equal(attempt.status, 'succeeded');
  assert.equal(attempt.audioMode, 'wan-native');
  assert.equal(video.state.submitCalls.length, 1);
  assert.equal(Array.isArray(video.state.submitCalls[0].audioUris) ? video.state.submitCalls[0].audioUris.length : 0, 0);
  assert.equal(video.state.submitCalls[0].prompt, session.video.prompt.final);
  assert.doesNotMatch(video.state.submitCalls[0].prompt, /参考音频 Audio 1/u);
});

test('switching the selected character invalidates speech before Wan submission', { skip: !enabled }, async () => {
  const { paths, store, session } = setup();
  const audio = makeAudio(2);
  const video = makeVideo();
  const pipeline = makePipeline(paths, store, audio, video);
  await pipeline.generateSpeech(session);

  session.generation.selectedAttemptId = 'A2';
  store.save(session);
  assert.throws(
    () => pipeline.preflightVideo(session, { confirmed: true }),
    (error) => error.code === 'SPEECH_STALE' && error.status === 409,
  );
  assert.equal(video.state.submitCalls.length, 0);
});

test('editing the dialogue invalidates speech before Wan submission', { skip: !enabled }, async () => {
  const { paths, store, session } = setup();
  const audio = makeAudio(2);
  const video = makeVideo();
  const pipeline = makePipeline(paths, store, audio, video);
  await pipeline.generateSpeech(session);

  session.video.prompt.final = makePrompt('换了一段完全不同的台词。');
  store.save(session);
  assert.throws(
    () => pipeline.preflightVideo(session, { confirmed: true }),
    (error) => error.code === 'SPEECH_STALE',
  );
  assert.equal(video.state.submitCalls.length, 0);
});

test('a 422 reference-audio rejection retries with the original prompt and native audio', { skip: !enabled }, async () => {
  process.env.ADCAST_VIDEO_POLL_SECONDS = '3';
  const { paths, store, session } = setup();
  const audio = makeAudio(2);
  const video = makeVideo({ rejectReference: true });
  const pipeline = makePipeline(paths, store, audio, video);

  await pipeline.generateSpeech(session);
  const preflight = pipeline.preflightVideo(session, { confirmed: true });
  const attempt = await pipeline.generateVideo(session, { confirmed: true }, preflight);
  assert.equal(attempt.status, 'succeeded');
  assert.equal(attempt.audioMode, 'wan-native');
  assert.equal(attempt.audioModeRequested, 'reference');
  assert.match(attempt.note, /回退 Wan 原生音频/u);
  assert.equal(video.state.submitCalls.length, 2);
  assert.equal(video.state.submitCalls[1].audioUris.length, 0);
  assert.equal(video.state.submitCalls[1].audio, true);
  assert.doesNotMatch(video.state.submitCalls[1].prompt, /参考音频 Audio 1/u);
});

test('a reference-mode video without an audio stream fails and is not selected', { skip: !enabled }, async () => {
  process.env.ADCAST_VIDEO_POLL_SECONDS = '3';
  const { paths, store, session } = setup();
  const audio = makeAudio(2);
  const video = makeVideo({ noAudio: true });
  const pipeline = makePipeline(paths, store, audio, video);

  await pipeline.generateSpeech(session);
  const preflight = pipeline.preflightVideo(session, { confirmed: true });
  const attempt = await pipeline.generateVideo(session, { confirmed: true }, preflight);
  assert.equal(attempt.status, 'failed');
  assert.match(attempt.error, /没有返回音轨/u);
  assert.equal(session.video.selectedAttemptId, null);
  assert.ok(fs.existsSync(path.join(store.dirOf(session.id), 'attempts', attempt.videoAttemptId, 'clip.mp4')));
});

test('a failed regeneration keeps the previous usable speech', { skip: !enabled }, async () => {
  const { paths, store, session } = setup();
  const audio = makeAudio(2);
  const pipeline = makePipeline(paths, store, audio, makeVideo());
  const first = await pipeline.generateSpeech(session);
  const oldRel = first.speech.asset.rel;

  audio.state.failNext = true;
  await assert.rejects(pipeline.generateSpeech(session), /mock Seed-Audio failure/u);
  const speech = session.video.speech;
  assert.equal(speech.status, 'succeeded');
  assert.equal(speech.asset.rel, oldRel);
  assert.equal(speech.error.kept, true);
  assert.ok(fs.existsSync(path.join(store.dirOf(session.id), oldRel)));
});

test('oversized speech prompt is rejected before calling Seed-Audio', { skip: !enabled }, async () => {
  const { paths, store, session } = setup(`长${'台词'.repeat(4500)}`);
  const audio = makeAudio(2);
  const pipeline = makePipeline(paths, store, audio, makeVideo());
  await assert.rejects(pipeline.generateSpeech(session), (error) => error.status === 400 && /8000/u.test(error.message));
  assert.equal(audio.state.generateCalls, 0);
});

test('preflight rejects a missing reference file before the background job', { skip: !enabled }, async () => {
  const { paths, store, session } = setup();
  const audio = makeAudio(2);
  const pipeline = makePipeline(paths, store, audio, makeVideo());
  const result = await pipeline.generateSpeech(session);
  fs.unlinkSync(path.join(store.dirOf(session.id), result.speech.asset.referenceRel));
  assert.throws(
    () => pipeline.preflightVideo(session, { confirmed: true }),
    (error) => error.code === 'SPEECH_FILE_MISSING' && error.status === 409,
  );
});

test('native preflight applies the newly provided settings before planning', { skip: !enabled }, async () => {
  const { paths, store, session } = setup('A：第一句。\nB：第二句。');
  const pipeline = makePipeline(paths, store, makeAudio(2), makeVideo());
  const preflight = pipeline.preflightVideo(session, { confirmed: true, duration: 14, ratio: '9:16', audio: false });
  assert.equal(preflight.audioMode, 'wan-native');
  assert.equal(preflight.duration, 14);
  assert.equal(preflight.ratio, '9:16');
  assert.equal(preflight.audio, false);
  assert.equal(session.video.settings.duration, 14);
});

test('API /video/generate rejects missing speech synchronously (409, not 202)', { skip: !enabled }, async () => {
  const { paths, session } = setup();
  const service = await createAdcastService({
    filmRoot: paths.filmRoot,
    dataDir: paths.dataDir,
    adcastFile: paths.adcastFile,
    helpers: mockHelpers(),
  });
  const req = Readable.from([Buffer.from(JSON.stringify({ confirmed: true, prompt: session.video.prompt.final }))]);
  req.method = 'POST';
  req.headers = { 'content-type': 'application/json' };
  const res = mockRes();
  const url = new URL(`http://localhost/api/adcast/sessions/${session.id}/video/generate`);
  await assert.rejects(
    service.handle(req, res, url, url.pathname, 'console'),
    (error) => error.status === 409 && error.code === 'SPEECH_REQUIRED',
  );
  assert.equal(res.writableEnded, false);
});

test('disabled speech reference uses the original prompt and Wan native audio', { skip: !enabled }, async () => {
  process.env.ADCAST_VIDEO_POLL_SECONDS = '3';
  const { paths, store, session } = setup();
  session.video.settings.useSpeechReference = false;
  store.save(session);
  const audio = makeAudio(2);
  const video = makeVideo();
  const pipeline = makePipeline(paths, store, audio, video);

  const preflight = pipeline.preflightVideo(session, { confirmed: true, duration: 13, audio: true });
  assert.equal(preflight.audioMode, 'wan-native');
  assert.equal(preflight.duration, 13);
  assert.equal(preflight.referenceAbs, null);
  assert.equal(preflight.submittedPrompt, session.video.prompt.final);
  assert.doesNotMatch(preflight.submittedPrompt, /参考音频 Audio 1/u);

  const attempt = await pipeline.generateVideo(session, { confirmed: true, duration: 13, audio: true }, preflight);
  assert.equal(attempt.status, 'succeeded');
  assert.equal(attempt.audioMode, 'wan-native');
  assert.equal(video.state.submitCalls.length, 1);
  assert.equal(video.state.submitCalls[0].duration, 13);
  assert.equal(Array.isArray(video.state.submitCalls[0].audioUris) ? video.state.submitCalls[0].audioUris.length : 0, 0);
  assert.equal(video.state.submitCalls[0].prompt, session.video.prompt.final);
  assert.doesNotMatch(video.state.submitCalls[0].prompt, /参考音频 Audio 1/u);
  assert.equal(audio.state.generateCalls, 0);
});

test('disabled speech reference ignores stale speech and blocks paid speech generation', { skip: !enabled }, async () => {
  const { paths, store, session } = setup();
  const audio = makeAudio(2);
  const pipeline = makePipeline(paths, store, audio, makeVideo());
  await pipeline.generateSpeech(session);
  session.video.settings.useSpeechReference = false;
  session.video.prompt.final = makePrompt('换了一段完全不同的台词。');
  store.save(session);

  const preflight = pipeline.preflightVideo(session, { confirmed: true, duration: 8 });
  assert.equal(preflight.audioMode, 'wan-native');
  assert.equal(preflight.duration, 8);

  const before = audio.state.generateCalls;
  await assert.rejects(pipeline.generateSpeech(session), (error) => error.code === 'AUDIO_DISABLED' && error.status === 400);
  assert.equal(audio.state.generateCalls, before);
});

test('API /video/generate accepts native audio when speech reference is disabled', { skip: !enabled }, async () => {
  const { paths, store, session } = setup();
  session.video.settings.useSpeechReference = false;
  store.save(session);
  const service = await createAdcastService({
    filmRoot: paths.filmRoot,
    dataDir: paths.dataDir,
    adcastFile: paths.adcastFile,
    helpers: mockHelpers(),
  });
  const req = Readable.from([Buffer.from(JSON.stringify({
    confirmed: true,
    prompt: session.video.prompt.final,
    duration: 11,
    useSpeechReference: false,
  }))]);
  req.method = 'POST';
  req.headers = { 'content-type': 'application/json' };
  const res = mockRes();
  const url = new URL(`http://localhost/api/adcast/sessions/${session.id}/video/generate`);
  await service.handle(req, res, url, url.pathname, 'console');
  assert.equal(res.statusCode, 202);
  const payload = JSON.parse(res.body);
  assert.equal(payload.accepted, true);
  assert.equal(payload.session.video.audioPlan.mode, 'wan-native');
  assert.equal(payload.session.video.settings.useSpeechReference, false);
});

test('PATCH /video/settings persists the optional speech flag', { skip: !enabled }, async () => {
  const { paths, store, session } = setup();
  const service = await createAdcastService({
    filmRoot: paths.filmRoot,
    dataDir: paths.dataDir,
    adcastFile: paths.adcastFile,
    helpers: mockHelpers(),
  });
  const req = Readable.from([Buffer.from(JSON.stringify({
    duration: 12,
    ratio: '9:16',
    resolution: '720P',
    audio: false,
    useSpeechReference: false,
    sceneMode: 'dynamic',
    shootStyle: 'retro_film',
    shootStyleCustom: '暖调手持',
    videoModel: 'happywan',
  }))]);
  req.method = 'PATCH';
  req.headers = { 'content-type': 'application/json' };
  const res = mockRes();
  const url = new URL(`http://localhost/api/adcast/sessions/${session.id}/video/settings`);
  await service.handle(req, res, url, url.pathname, 'console');
  assert.equal(res.statusCode, 200);
  const payload = JSON.parse(res.body);
  assert.equal(payload.settings.useSpeechReference, false);
  assert.equal(payload.settings.duration, 12);
  assert.equal(payload.settings.ratio, '9:16');
  assert.equal(payload.settings.audio, false);
  assert.equal(payload.settings.sceneMode, 'dynamic');
  assert.equal(payload.settings.shootStyle, 'retro_film');
  assert.equal(payload.settings.shootStyleCustom, '暖调手持');
  assert.equal(payload.settings.videoModel, 'happywan');
  const loaded = store.get(session.id);
  assert.equal(loaded.video.settings.useSpeechReference, false);
  assert.equal(loaded.video.settings.duration, 12);
  assert.equal(loaded.video.settings.sceneMode, 'dynamic');
  assert.equal(loaded.video.settings.shootStyle, 'retro_film');
  assert.equal(loaded.video.settings.shootStyleCustom, '暖调手持');
  assert.equal(loaded.video.settings.videoModel, 'happywan');

  // 只改 duration 时保留 dynamic。
  const req2 = Readable.from([Buffer.from(JSON.stringify({ duration: 9 }))]);
  req2.method = 'PATCH';
  req2.headers = { 'content-type': 'application/json' };
  const res2 = mockRes();
  await service.handle(req2, res2, url, url.pathname, 'console');
  assert.equal(JSON.parse(res2.body).settings.sceneMode, 'dynamic');
  assert.equal(JSON.parse(res2.body).settings.shootStyle, 'retro_film');
  assert.equal(JSON.parse(res2.body).settings.shootStyleCustom, '暖调手持');
  assert.equal(JSON.parse(res2.body).settings.videoModel, 'happywan');
  assert.equal(store.get(session.id).video.settings.sceneMode, 'dynamic');
  assert.equal(store.get(session.id).video.settings.shootStyle, 'retro_film');
  assert.equal(store.get(session.id).video.settings.videoModel, 'happywan');

  // 空字符串表示恢复为跟随全局视频模型。
  const req3 = Readable.from([Buffer.from(JSON.stringify({ videoModel: '' }))]);
  req3.method = 'PATCH';
  req3.headers = { 'content-type': 'application/json' };
  const res3 = mockRes();
  await service.handle(req3, res3, url, url.pathname, 'console');
  assert.equal(JSON.parse(res3.body).settings.videoModel, '');
  assert.equal(store.get(session.id).video.settings.videoModel, '');
});

test('new sessions default to native audio, legacy speech sessions normalize to reference mode', { skip: !enabled }, async () => {
  const { paths, store, session } = setup();
  const fresh = store.create({ briefText: '新会话' });
  assert.equal(fresh.video.settings.useSpeechReference, false);
  assert.equal(fresh.video.settings.sceneMode, 'static');
  assert.equal(fresh.video.settings.shootStyle, 'auto');
  assert.equal(fresh.video.settings.shootStyleCustom, '');
  assert.equal(fresh.video.settings.videoModel, '');
  session.video.settings = { duration: 10, ratio: '16:9', resolution: '720P', audio: true };
  session.video.speech = { ...DEFAULT_VIDEO_SPEECH, status: 'succeeded', asset: { rel: 'attempts/SP-OLD/speech.wav' } };
  store.save(session);
  const loaded = store.get(session.id);
  assert.equal(loaded.video.settings.useSpeechReference, true);
  assert.equal(loaded.video.settings.sceneMode, 'static');
  assert.equal(loaded.video.settings.shootStyle, 'auto');
  assert.equal(loaded.video.settings.shootStyleCustom, '');
  assert.equal(loaded.video.settings.videoModel, '');
  loaded.video.settings.sceneMode = 'dynamic';
  store.save(loaded);
  assert.equal(store.get(session.id).video.settings.sceneMode, 'dynamic');
});

test('store.recover restores a generating speech by fingerprint and file presence', { skip: !enabled }, async () => {
  const { paths, store, session, dir } = setup();
  const rel = 'attempts/SP-RECOVER/speech.wav';
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const r = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:a', 'pcm_s16le', '-t', '2', abs],
    { windowsHide: true, encoding: 'utf8', timeout: 60_000 },
  );
  assert.equal(r.status, 0);
  const fingerprint = speechInputs(session).fingerprint;
  session.video.speech = {
    ...DEFAULT_VIDEO_SPEECH,
    status: 'generating',
    audioId: 'SP-RECOVER',
    fingerprint,
    asset: { rel, referenceRel: rel, durationSeconds: 2, referenceDurationSeconds: 2, bytes: fs.statSync(abs).size },
  };
  store.save(session);

  store.recover();
  const restored = store.get(session.id);
  assert.equal(restored.video.speech.status, 'succeeded');
  assert.match(restored.video.speech.error.message, /保留上一版/u);

  fs.unlinkSync(abs);
  restored.video.speech.status = 'generating';
  restored.video.speech.asset = { rel, referenceRel: rel, durationSeconds: 2, referenceDurationSeconds: 2 };
  store.save(restored);
  store.recover();
  assert.equal(store.get(session.id).video.speech.status, 'failed');
});
