import test from 'node:test';
import assert from 'node:assert/strict';
import { collectDhVideoSources } from '../lib/adcast-dh-api.mjs';

const SESSIONS = {
  S1: {
    id: 'S1',
    updatedAt: '2026-12-04T10:00:00.000Z',
    reference: { snapshot: { display_name: '角色 A', base_tags: { gender: '女', marks: ['戴眼镜'] }, fit: { category: 'cat-1' } } },
    video: {
      prompt: { final: 'session prompt S1' },
      attempts: [
        { videoAttemptId: 'V1', status: 'succeeded', asset: { rel: 'attempts/V1/clip.mp4', durationSeconds: 10.03 }, prompt: 'prompt one', ratio: '16:9', finishedAt: '2026-12-04T10:01:00.000Z' },
        { videoAttemptId: 'V2', status: 'failed', asset: { rel: 'attempts/V2/clip.mp4' }, prompt: 'failed prompt' },
      ],
    },
  },
  S2: {
    id: 'S2',
    updatedAt: '2026-12-04T11:00:00.000Z',
    reference: { snapshot: { display_name: '角色 B', base_tags: { gender: '男' } } },
    video: {
      prompt: { final: '' },
      attempts: [
        { videoAttemptId: 'V3', status: 'succeeded', asset: { rel: 'attempts/V3/clip.mp4', durationSeconds: 8 }, prompt: '' },
        { videoAttemptId: 'V4', status: 'succeeded', asset: { rel: 'attempts/V4/clip.mp4', durationSeconds: 9 }, prompt: 'prompt four', finishedAt: '2026-12-04T11:01:00.000Z' },
        { videoAttemptId: 'V5', status: 'succeeded', prompt: 'no asset' },
      ],
    },
  },
};

function fakeStore() {
  return {
    list: (limit) => [{ id: 'S1' }, { id: 'S2' }].slice(0, limit),
    get: (id) => SESSIONS[id],
    dirOf: (id) => id,
  };
}

test('collectDhVideoSources lists succeeded attempts with prompts and files', () => {
  const result = collectDhVideoSources({
    store: fakeStore(),
    director: { labelsOf: (tags) => tags },
    limit: 10,
    scan: 10,
    fileExists: () => true,
  });
  assert.equal(result.scanned, 2);
  assert.deepEqual(result.items.map((item) => item.videoAttemptId), ['V4', 'V1']);
  const first = result.items[0];
  assert.equal(first.key, 'S2::V4');
  assert.equal(first.sessionId, 'S2');
  assert.equal(first.displayName, '角色 B');
  assert.match(first.videoUrl, /attempts%2FV4%2Fclip\.mp4/u);
  const second = result.items[1];
  assert.equal(second.key, 'S1::V1');
  assert.deepEqual(second.baseTags, { gender: '女', marks: ['戴眼镜'] });
  assert.deepEqual(second.fitTagIds, { category: 'cat-1' });
  assert.equal(second.prompt, 'prompt one');
});

test('collectDhVideoSources skips failed, promptless, assetless and missing-file attempts', () => {
  const result = collectDhVideoSources({
    store: fakeStore(),
    director: { labelsOf: (tags) => tags },
    limit: 1,
    scan: 10,
    fileExists: (_sessionId, attempt) => attempt.videoAttemptId === 'V1',
  });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].videoAttemptId, 'V1');
});
