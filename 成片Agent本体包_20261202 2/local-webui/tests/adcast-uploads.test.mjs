import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { createAdcastPaths } from '../lib/adcast-paths.mjs';
import { createAdcastStore } from '../lib/adcast-store.mjs';
import { createAdcastService } from '../lib/adcast-api.mjs';

const ffmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true, encoding: 'utf8' });
const enabled = !ffmpeg.error && ffmpeg.status === 0;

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
    setHeader(name, value) { this.headers[String(name).toLowerCase()] = value; },
    getHeader(name) { return this.headers[String(name).toLowerCase()]; },
    writeHead(code, headers = {}) {
      this.statusCode = code;
      for (const [name, value] of Object.entries(headers || {})) this.headers[String(name).toLowerCase()] = value;
      return this;
    },
    end(chunk) { if (chunk) this.body += chunk; this.writableEnded = true; },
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

function makeVideoFile(file, duration = 2) {
  const r = spawnSync('ffmpeg', [
    '-hide_banner', '-y',
    '-f', 'lavfi', '-i', `color=c=black:s=320x240:d=${duration}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-t', String(duration), file,
  ], { windowsHide: true, encoding: 'utf8', timeout: 60_000 });
  if (r.status !== 0) throw new Error(r.stderr);
  return fs.readFileSync(file);
}

async function call(service, method, pathname, body, headers = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body || {}));
  const req = Readable.from([payload]);
  req.method = method;
  req.headers = headers;
  const res = mockRes();
  const url = new URL(`http://localhost${pathname}`);
  await service.handle(req, res, url, url.pathname, 'console');
  return { status: res.statusCode, data: res.body ? JSON.parse(res.body) : null };
}

async function setup({ visionReady = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adcast-uploads-'));
  const paths = createAdcastPaths({
    filmRoot: root,
    dataDir: path.join(root, 'data'),
    adcastFile: path.join(root, 'adcast.json'),
  });
  fs.mkdirSync(path.dirname(paths.adcastFile), { recursive: true });
  fs.writeFileSync(paths.adcastFile, JSON.stringify({ visionEnabled: true }));
  const store = createAdcastStore(paths);
  const session = store.create({ briefText: '上传测试' });
  const state = { calls: 0 };
  const vision = {
    ready: () => visionReady,
    async autoTag() {
      state.calls += 1;
      return {
        tags: { gender: '女', age_band: '25-30', role: '职场白领' },
        suggestions: [],
        description: '测试帧',
        confidence: 0.9,
        model: 'fake-vlm',
        latencyMs: 1,
        usage: null,
      };
    },
  };
  const cli = {
    getCatalog: () => ({
      base: {
        gender: ['女', '男'],
        age_band: ['25-30', '30-40'],
        role: ['职场白领', '教师'],
        body: [],
        hair: [],
        face_vibe: [],
        makeup: [],
        marks: [],
      },
      fit: {},
    }),
  };
  const service = await createAdcastService({
    filmRoot: paths.filmRoot,
    dataDir: paths.dataDir,
    adcastFile: paths.adcastFile,
    helpers: mockHelpers(),
    vision,
    cli,
  });
  const videoFile = path.join(root, 'source.mp4');
  const video = makeVideoFile(videoFile, 2);
  return { root, paths, store, session, service, vision, state, video };
}

test('video uploads start with zero auto-extracted frames', { skip: !enabled }, async () => {
  const { session, service, video } = await setup();
  const result = await call(service, 'POST', `/api/adcast/sessions/${session.id}/uploads?filename=source.mp4`, video, {
    'content-type': 'video/mp4',
  });
  assert.equal(result.status, 200);
  assert.equal(result.data.kind, 'video');
  assert.deepEqual(result.data.frames, []);
  assert.ok(result.data.media.durationSeconds >= 1.8);
  assert.equal(result.data.selectedFrameUrl, '');
});

test('frame endpoint extracts the exact selected frame and can skip VLM', { skip: !enabled }, async () => {
  const { store, session, service, state, video } = await setup();
  const uploaded = await call(service, 'POST', `/api/adcast/sessions/${session.id}/uploads?filename=source.mp4`, video, {
    'content-type': 'video/mp4',
  });
  const uploadId = uploaded.data.uploadId;

  const framed = await call(service, 'POST', `/api/adcast/sessions/${session.id}/uploads/${uploadId}/frame`, {
    timestampSec: 1,
    tag: false,
  });
  assert.equal(framed.status, 200);
  assert.equal(framed.data.autoTag, null);
  assert.equal(state.calls, 0);
  assert.match(framed.data.upload.selectedFrameRel, /-selected\.jpg$/u);
  assert.ok(framed.data.upload.selectedFrameUrl.includes('path='));
  const abs = path.join(store.dirOf(session.id), framed.data.upload.selectedFrameRel);
  assert.ok(fs.existsSync(abs));
  assert.ok(fs.statSync(abs).size > 0);
  assert.equal(Number(framed.data.upload.selectedTimestampSec), 1);

  // 超出时长会 clamp 到 duration - 0.05。
  const clamped = await call(service, 'POST', `/api/adcast/sessions/${session.id}/uploads/${uploadId}/frame`, {
    timestampSec: 99,
    tag: false,
  });
  assert.equal(clamped.status, 200);
  const duration = Number(uploaded.data.media.durationSeconds);
  assert.ok(Number(clamped.data.upload.selectedTimestampSec) <= duration - 0.049);
});

test('frame endpoint tags the selected frame once and caches the exact timestamp', { skip: !enabled }, async () => {
  const { session, service, state, video } = await setup();
  const uploaded = await call(service, 'POST', `/api/adcast/sessions/${session.id}/uploads?filename=source.mp4`, video, {
    'content-type': 'video/mp4',
  });
  const uploadId = uploaded.data.uploadId;

  const first = await call(service, 'POST', `/api/adcast/sessions/${session.id}/uploads/${uploadId}/frame`, {
    timestampSec: 1.2,
    tag: true,
  });
  assert.equal(first.status, 200);
  assert.equal(first.data.autoTag.tags.role, '职场白领');
  assert.equal(first.data.cached, false);
  assert.equal(state.calls, 1);

  const second = await call(service, 'POST', `/api/adcast/sessions/${session.id}/uploads/${uploadId}/frame`, {
    timestampSec: 1.2,
    tag: true,
  });
  assert.equal(second.status, 200);
  assert.equal(second.data.cached, true);
  assert.equal(state.calls, 1);
});

test('frame endpoint returns the frame even when VLM is not ready', { skip: !enabled }, async () => {
  const { session, service, state, video } = await setup({ visionReady: false });
  const uploaded = await call(service, 'POST', `/api/adcast/sessions/${session.id}/uploads?filename=source.mp4`, video, {
    'content-type': 'video/mp4',
  });
  const uploadId = uploaded.data.uploadId;

  const framed = await call(service, 'POST', `/api/adcast/sessions/${session.id}/uploads/${uploadId}/frame`, {
    timestampSec: 0.8,
    tag: true,
  });
  assert.equal(framed.status, 200);
  assert.equal(framed.data.autoTag, null);
  assert.equal(framed.data.vision.ready, false);
  assert.ok(framed.data.upload.selectedFrameRel);
  assert.equal(state.calls, 0);
});
