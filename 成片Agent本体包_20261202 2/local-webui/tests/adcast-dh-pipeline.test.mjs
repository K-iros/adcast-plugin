import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createDigitalHumanStore } from '../lib/adcast-dh-store.mjs';
import { createDigitalHumanPipeline } from '../lib/adcast-dh-pipeline.mjs';
import { probeMediaAsync } from '../lib/adcast-media.mjs';
import { replaceVideoDialogues } from '../lib/adcast-director.mjs';

const ffmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true, encoding: 'utf8' });
const enabled = !ffmpeg.error && ffmpeg.status === 0;

function run(args) {
  return spawnSync('ffmpeg', ['-hide_banner', '-y', ...args], { windowsHide: true, encoding: 'utf8', timeout: 60_000 });
}

const TEMPLATE_PROMPT = [
  '【画面内容】：',
  '图片1为角色参考图：保持人物长相、发型、服装一致，不照搬其构图与背景。',
  '图片2为场景参考图：保持空间布局、陈设、光线方向与氛围。',
  '人物在窗边自然口播，中景，镜头稳定，真实感摄影。',
  '',
  '【背景音和bgm】：',
  '轻快的木吉他配乐，音量较低。',
  '',
  '【角色台词】：',
  '大家好，我是今天的讲解员。',
  '',
  '【表现力】：',
  '神态自然，微笑，眼神与镜头交流。',
  '',
  '【负面提示词】：',
  '水印，字幕，人物变形。',
].join('\n');

test('generateVideo rejects voice-changed audio before submitting Wan', async () => {
  const pipeline = createDigitalHumanPipeline({
    paths: {},
    dhStore: { saveSession() {}, sessionDir() { return ''; } },
    audioClient: {},
    videoClient: {},
    notify: () => {},
  });
  const session = {
    id: 'x',
    linesSha256: 'L',
    voiceSha256: 'V2',
    audio: { status: 'succeeded', asset: { durationSeconds: 2 }, stale: false, linesSha256: 'L', voiceSha256: 'V1' },
    video: { attempts: [], activeAttemptId: null, selectedAttemptId: null, lastError: null },
    templateSnapshot: { video_prompt: { text: TEMPLATE_PROMPT }, reference_image: { path: 'x.jpg' } },
  };
  await assert.rejects(pipeline.generateVideo(session, {}), (error) => error.code === 'AUDIO_STALE');
});

test('DH pipeline generates audio, Wan reference-audio video and keeps its audio', { skip: !enabled }, async () => {
  process.env.ADCAST_VIDEO_POLL_SECONDS = '3';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adcast-dh-pipe-'));
  const globalWs = path.join(root, 'data', 'adcast-library');
  const paths = {
    root,
    globalWs,
    digitalHumansDir: path.join(globalWs, 'library', 'digital-humans'),
    digitalHumanSessionsDir: path.join(root, 'runs', 'digital-human-sessions'),
    adcastFile: path.join(root, 'adcast.json'),
  };
  fs.mkdirSync(path.dirname(paths.adcastFile), { recursive: true });
  fs.writeFileSync(paths.adcastFile, JSON.stringify({ seedAudioApiKey: 'test-key', seedAudioBaseUrl: 'http://127.0.0.1:1', videoApiKey: 'test-key', videoBaseUrl: 'http://127.0.0.1:1', videoModel: 'wan3.0-video' }));
  const frame = path.join(root, 'frame.jpg');
  assert.equal(run(['-f', 'lavfi', '-i', 'color=c=steelblue:s=320x240:d=1', '-frames:v', '1', frame]).status, 0);
  const wanNative = path.join(root, 'wan-native.mp4');
  assert.equal(run([
    '-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=330:duration=2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-t', '2', '-shortest',
    wanNative,
  ]).status, 0);

  const store = createDigitalHumanStore(paths);
  store.init();
  const asset = store.putAssetFromFile(frame, { timestampSeconds: 0.5, width: 320, height: 240 });
  const { record } = store.createTemplate({
    displayName: '测试数字人',
    baseTags: { gender: '女', age_band: '25-30', role: '职场白领' },
    fit: {},
    referenceImage: asset,
    videoPrompt: { text: TEMPLATE_PROMPT },
    identity: { description: '25-30岁女性，职场白领' },
  });
  const session = store.createSession({ template: record, lines: '你好，这是新的台词。', prompt: '', promptValidation: { ok: true } });

  const audioClient = {
    async generate() {
      return { audioUrl: 'mock://audio', subtitleUrls: [], requestId: 'r1', usage: {} };
    },
    async download(url, dest) {
      assert.equal(url, 'mock://audio');
      assert.equal(run(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:a', 'pcm_s16le', '-t', '2', dest]).status, 0);
      return { path: dest };
    },
    async downloadSubtitle() {
      throw new Error('should not be called');
    },
  };
  const videoClient = {
    async submit(body) {
      assert.equal(body.model, 'happywan');
      assert.equal(body.audio, true);
      assert.equal(body.ratio, 'adaptive');
      assert.equal(body.images.length, 1);
      assert.equal(body.audioUris.length, 1);
      assert.match(body.prompt, /你好，这是新的台词/);
      assert.match(body.prompt, /参考音频 Audio 1/u);
      assert.doesNotMatch(body.prompt, /讲解员/);
      return { taskId: 'mock-task', taskStatus: 'PENDING' };
    },
    async poll() {
      return { state: 'succeeded', videoUrl: 'mock://video', rawStatus: 'SUCCEEDED', code: null, message: null };
    },
    async download(url, dest) {
      assert.equal(url, 'mock://video');
      fs.copyFileSync(wanNative, dest);
    },
  };
  const pipeline = createDigitalHumanPipeline({ paths, dhStore: store, audioClient, videoClient, notify: () => {} });

  const audioResult = await pipeline.generateAudio(session);
  assert.equal(audioResult.session.audio.status, 'succeeded');
  assert.ok(audioResult.session.audio.asset.durationSeconds >= 1.5);
  audioResult.session.videoModel = 'wan3.0-video';
  const attempt = await pipeline.generateVideo(audioResult.session, { model: 'happywan' });
  assert.equal(attempt.status, 'succeeded');
  assert.equal(attempt.model, 'happywan');
  const finalAbs = store.sessionAssetAbs(session.id, attempt.asset.rel);
  const info = await probeMediaAsync(finalAbs);
  assert.equal(info.hasVideo, true);
  assert.equal(info.hasAudio, true);
  assert.ok(info.audioDurationSeconds >= 1.8 && info.videoDurationSeconds >= 1.8);
  assert.equal(attempt.audioMode, 'reference');
  assert.equal(attempt.audioModeRequested, 'reference');
  assert.equal(attempt.retiming, null);
  assert.equal(attempt.silent, null);
  assert.match(attempt.note, /Wan 已参考 Seed-Audio 配音生成带音轨视频/u);
  assert.match(attempt.prompt, /你好，这是新的台词/u);
  assert.match(attempt.prompt, /参考音频 Audio 1/u);
  assert.doesNotMatch(attempt.prompt, /讲解员/u);
  const saved = store.getSession(session.id);
  assert.equal(saved.video.selectedAttemptId, attempt.videoAttemptId);
  assert.equal(saved.state, 'video_ready');
  // 模板本身未被修改
  assert.equal(store.get(record.digital_human_id).video_prompt.text, TEMPLATE_PROMPT);
  assert.ok(replaceVideoDialogues(TEMPLATE_PROMPT, 'x').prompt.includes('【角色台词】'));
});
