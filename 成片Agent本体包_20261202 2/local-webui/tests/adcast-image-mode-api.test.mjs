import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createAdcastPaths } from '../lib/adcast-paths.mjs';
import { createAdcastStore } from '../lib/adcast-store.mjs';
import { createAdcastService } from '../lib/adcast-api.mjs';
import { defaultCompositePrompt } from '../lib/adcast-director.mjs';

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

async function call(service, method, pathname, body = {}) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.method = method;
  req.headers = { 'content-type': 'application/json' };
  const res = mockRes();
  const url = new URL(`http://localhost${pathname}`);
  await service.handle(req, res, url, url.pathname, 'console');
  return { status: res.statusCode, data: res.body ? JSON.parse(res.body) : null };
}

async function setup({ state = 'prompt_ready', imageMode = 'separate' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adcast-image-mode-'));
  const paths = createAdcastPaths({
    filmRoot: root,
    dataDir: path.join(root, 'data'),
    adcastFile: path.join(root, 'adcast.json'),
  });
  fs.mkdirSync(path.dirname(paths.adcastFile), { recursive: true });
  fs.writeFileSync(paths.adcastFile, JSON.stringify({}));
  const store = createAdcastStore(paths);
  const session = store.create({ briefText: '模式切换测试' });
  session.imageMode = imageMode;
  session.compositeFraming = 'half_body';
  session.state = state;
  session.reference = {
    kind: 'character',
    id: 'CH0001',
    snapshot: { base_tags: { gender: '女', age_band: '25-30', role: '职场白领' } },
    sceneContext: { description: '客厅' },
  };
  session.prompt = {
    draft: 'old prompt',
    final: 'old prompt',
    size: '1536*864',
    stale: false,
    validation: { ok: true, missing: [] },
    history: [],
  };
  session.scenePrompt = {
    draft: 'old scene',
    final: 'old scene',
    size: '1536*864',
    stale: false,
    validation: { ok: true, missing: [] },
    history: [],
  };
  session.generation = {
    activeAttemptId: null,
    selectedAttemptId: 'A1',
    attempts: [{ attemptId: 'A1', kind: 'character', status: 'succeeded', asset: { rel: 'attempts/A1/result.png' } }],
  };
  session.sceneGeneration = {
    activeAttemptId: null,
    selectedSceneAttemptId: 'S1',
    attempts: [{ attemptId: 'S1', kind: 'scene', status: 'succeeded', asset: { rel: 'attempts/S1/scene.png' } }],
  };
  session.video = {
    prompt: { draft: '', final: '', stale: true, validation: { ok: false, missing: [] }, history: [] },
    settings: { duration: 10, ratio: '16:9', resolution: '720P', audio: true, useSpeechReference: false, sceneMode: 'static' },
    assets: { characterAttemptId: 'A1', sceneAttemptId: 'S1', compositeAttemptId: null, imageMode: null, confirmed: false },
    speech: null,
    attempts: [],
    activeAttemptId: null,
    selectedAttemptId: null,
    lastError: null,
  };
  session.commit = { characterId: 'CH0001', deduped: false, materialId: 'M1', pending: null, committedAt: new Date().toISOString() };
  store.save(session);
  const service = await createAdcastService({
    filmRoot: paths.filmRoot,
    dataDir: paths.dataDir,
    adcastFile: paths.adcastFile,
    helpers: mockHelpers(),
  });
  return { root, paths, store, session, service };
}

test('PATCH image-mode clears the image pipeline and preserves the reference', async () => {
  const { store, session, service } = await setup();
  const result = await call(service, 'PATCH', `/api/adcast/sessions/${session.id}/image-mode`, {
    imageMode: 'single',
    framing: 'full_body',
  });
  assert.equal(result.status, 200);
  const saved = store.get(session.id);
  assert.equal(saved.imageMode, 'single');
  assert.equal(saved.compositeFraming, 'full_body');
  assert.equal(saved.state, 'reference_ready');
  assert.equal(saved.prompt.final, '');
  assert.equal(saved.generation.attempts.length, 0);
  assert.equal(saved.sceneGeneration.attempts.length, 0);
  assert.equal(saved.video.attempts.length, 0);
  assert.equal(saved.commit.characterId, null);
  assert.equal(saved.reference.id, 'CH0001');
  assert.equal(saved.reference.sceneContext.description, '客厅');
  assert.equal(result.data.cleared, true);
});

test('image-mode rejects invalid values and committed sessions', async () => {
  const { session, service } = await setup();
  await assert.rejects(
    call(service, 'PATCH', `/api/adcast/sessions/${session.id}/image-mode`, { imageMode: 'weird' }),
    (error) => error.status === 400,
  );
  const committed = await setup({ state: 'committed' });
  await assert.rejects(
    call(committed.service, 'PATCH', `/api/adcast/sessions/${committed.session.id}/image-mode`, { imageMode: 'single' }),
    (error) => error.status === 409,
  );
});

test('single mode rejects scene prompts and validates the composite prompt', async () => {
  const { session, service } = await setup({ imageMode: 'single' });
  await assert.rejects(
    call(service, 'PATCH', `/api/adcast/sessions/${session.id}/scene-prompt`, { text: '场景背景，无人物，无文字' }),
    (error) => error.status === 409,
  );
  const prompt = defaultCompositePrompt({ product: { name: '效率工具' }, framing: 'half_body' });
  const patched = await call(service, 'PATCH', `/api/adcast/sessions/${session.id}/prompt`, { text: prompt });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.validation.ok, true);
  assert.equal(patched.data.session.prompt.imageMode, 'single');

  const bad = await call(service, 'PATCH', `/api/adcast/sessions/${session.id}/prompt`, {
    text: '半身构图，真实场景，一个人，三视图，无文字，无其他人。',
  });
  assert.equal(bad.data.validation.ok, false);
});
