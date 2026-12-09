import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { muxAudioVideoAsync, probeMediaAsync } from '../lib/adcast-media.mjs';

const ffmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true, encoding: 'utf8' });
const enabled = !ffmpeg.error && ffmpeg.status === 0;

function run(args) {
  const result = spawnSync('ffmpeg', ['-hide_banner', '-y', ...args], { windowsHide: true, encoding: 'utf8', timeout: 60_000 });
  return result;
}

test('muxAudioVideoAsync combines video and audio streams', { skip: !enabled }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adcast-dh-mux-'));
  const video = path.join(dir, 'silent.mp4');
  const audio = path.join(dir, 'audio.wav');
  const out = path.join(dir, 'final.mp4');
  const v = run(['-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-t', '2', video]);
  assert.equal(v.status, 0, v.stderr);
  const a = run(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:a', 'pcm_s16le', '-t', '2', audio]);
  assert.equal(a.status, 0, a.stderr);
  const result = await muxAudioVideoAsync({ video, audio, out });
  assert.ok(result.bytes > 0);
  assert.ok(fs.existsSync(out));
  const info = await probeMediaAsync(out);
  assert.equal(info.hasVideo, true);
  assert.equal(info.hasAudio, true);
  assert.ok(info.durationSeconds >= 1.5);
  await assert.rejects(() => muxAudioVideoAsync({ video, audio: path.join(dir, 'missing.wav'), out: path.join(dir, 'x.mp4') }), /音频文件不存在/u);
});

test('muxAudioVideoAsync retimes a shorter audio track to the video duration', { skip: !enabled }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adcast-dh-retime-'));
  const video = path.join(dir, 'silent.mp4');
  const audio = path.join(dir, 'short.wav');
  const out = path.join(dir, 'retimed.mp4');
  const v = run(['-f', 'lavfi', '-i', 'color=c=black:s=320x240:d=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-t', '2', video]);
  assert.equal(v.status, 0, v.stderr);
  const a = run(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.8', '-c:a', 'pcm_s16le', '-t', '1.8', audio]);
  assert.equal(a.status, 0, a.stderr);
  const result = await muxAudioVideoAsync({ video, audio, out, tempo: 0.9, targetSeconds: 2 });
  assert.ok(result.bytes > 0);
  const info = await probeMediaAsync(out);
  assert.equal(info.hasVideo, true);
  assert.equal(info.hasAudio, true);
  assert.ok(Math.abs(info.videoDurationSeconds - 2) <= 0.15, `video=${info.videoDurationSeconds}`);
  assert.ok(Math.abs(info.audioDurationSeconds - 2) <= 0.2, `audio=${info.audioDurationSeconds}`);
  assert.ok(Math.abs(info.audioDurationSeconds - info.videoDurationSeconds) <= 0.2);
});
