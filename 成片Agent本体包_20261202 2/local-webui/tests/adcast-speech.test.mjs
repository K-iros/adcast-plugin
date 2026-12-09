import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAdcastSpeechPrompt, estimateSpeechSeconds } from '../lib/adcast-audio.mjs';
import { replaceVideoDialogues } from '../lib/adcast-director.mjs';
import {
  DEFAULT_PACING,
  DEFAULT_STYLE,
  DEFAULT_TONE,
  dialogueSpeakers,
  planSpeechVideo,
  resolveAudioProfile,
  speechInputs,
  speechMatchesSession,
  speechView,
} from '../lib/adcast-speech.mjs';

function makePrompt(dialogues = '大家好，欢迎来到今天的分享。', expression = '微笑，语速稍缓') {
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
    expression,
    '',
    '【拍摄风格】：',
    '真实自然的口播拍摄，中景，自然光，镜头稳定。',
    '',
    '【负面提示词】：',
    '水印，字幕。',
  ].join('\n');
}

function makeSession({
  dialogues = '大家好，欢迎来到今天的分享。',
  expression = '微笑，语速稍缓',
  audioProfile = null,
  selected = 'A1',
  extraAttempts = [],
} = {}) {
  const attempts = [
    { attemptId: 'A1', status: 'succeeded', asset: { rel: 'attempts/A1/result.png' } },
    { attemptId: 'A2', status: 'succeeded', asset: { rel: 'attempts/A2/result.png' } },
    ...extraAttempts,
  ];
  return {
    state: 'committed',
    generation: { selectedAttemptId: selected, attempts },
    sceneGeneration: { selectedSceneAttemptId: 'S1', attempts: [{ attemptId: 'S1', status: 'succeeded', asset: { rel: 'attempts/S1/scene.png' } }] },
    reference: { snapshot: { base_tags: { gender: '女', age_band: '25-30', role: '职场白领' } } },
    video: {
      prompt: {
        final: makePrompt(dialogues, expression),
        stale: false,
        validation: { ok: true, missing: [] },
        audioProfile,
      },
      settings: { duration: 10, ratio: '16:9', resolution: '720P', audio: true, useSpeechReference: true },
      speech: { status: 'idle' },
      attempts: [],
      activeAttemptId: null,
      selectedAttemptId: null,
    },
  };
}

test('buildAdcastSpeechPrompt writes the five requested sections in order', () => {
  const text = buildAdcastSpeechPrompt({
    profile: '35岁男性，科技博主，清爽短发，干练气质',
    tone: '沉稳、有说服力，像对镜头认真讲解',
    pacing: '中速偏快，短停顿，重点词加重，结尾放慢',
    style: '专业讲解式，克制不夸张',
    spokenLines: '这台机器有三个重点。',
    durationHint: 6,
  });
  assert.match(text, /^参考图中人物的性别、年龄与气质匹配音色：/u);
  const order = ['【画面角色属性描述】', '【语气】', '【节奏】', '【风格】', '【台词】'].map((s) => text.indexOf(s));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.ok(order.every((index) => index >= 0));
  assert.match(text, /35岁男性，科技博主/u);
  assert.match(text, /沉稳、有说服力/u);
  assert.match(text, /中速偏快/u);
  assert.match(text, /专业讲解式/u);
  assert.match(text, /这台机器有三个重点/u);
  assert.match(text, /\[0\.0s:6s\]/u);
  assert.doesNotMatch(text, /背景音和配乐|轻快木吉他/u);
  assert.throws(() => buildAdcastSpeechPrompt({ spokenLines: '' }), (error) => error.code === 'EMPTY_LINES');
});

test('dialogueSpeakers distinguishes single, multi, ambiguous and no-prefix lines', () => {
  const single = dialogueSpeakers('主播：大家好。');
  assert.deepEqual(single.speakers, ['主播']);
  assert.equal(single.multiSpeaker, false);
  assert.equal(single.ambiguous, false);
  assert.equal(single.spokenLines, '大家好。');

  const multi = dialogueSpeakers('A：第一句\nB：第二句');
  assert.deepEqual(multi.speakers, ['A', 'B']);
  assert.equal(multi.multiSpeaker, true);
  assert.equal(multi.ambiguous, false);

  assert.equal(dialogueSpeakers('注意：这里有三个重点。').ambiguous, true);
  assert.equal(dialogueSpeakers('他说：今天先讲三件事。').ambiguous, true);
  assert.equal(dialogueSpeakers('00:12 开场\n下一句').ambiguous, true);
  assert.equal(dialogueSpeakers('第一句\n第二句').multiSpeaker, false);
  assert.equal(dialogueSpeakers('第一句\n第二句').spokenLines, '第一句\n第二句');
});

test('speechInputs extracts lines, uses director profile and hashes the right inputs', () => {
  const session = makeSession({
    dialogues: '主播：大家好，欢迎来到今天的分享。',
    audioProfile: {
      character: '25-30岁女性，职场白领，黑长直，清秀淡妆',
      tone: '轻松、亲切，像对朋友分享',
      pacing: '中速，短停顿，重点词略提',
      style: '聊天式口播',
    },
  });
  const inputs = speechInputs(session);
  assert.equal(inputs.eligible, true);
  assert.equal(inputs.reason, '');
  assert.equal(inputs.displayLines, '主播：大家好，欢迎来到今天的分享。');
  assert.equal(inputs.spokenLines, '大家好，欢迎来到今天的分享。');
  assert.equal(inputs.profile, '25-30岁女性，职场白领，黑长直，清秀淡妆');
  assert.equal(inputs.tone, '轻松、亲切，像对朋友分享');
  assert.equal(inputs.pacing, '中速，短停顿，重点词略提');
  assert.equal(inputs.style, '聊天式口播');
  assert.equal(inputs.characterAttemptId, 'A1');
  assert.ok(inputs.fingerprint.length > 20);

  // 角色切换后，实际选中的角色图参与指纹。
  session.generation.selectedAttemptId = 'A2';
  const switched = speechInputs(session);
  assert.equal(switched.characterAttemptId, 'A2');
  assert.notEqual(switched.fingerprint, inputs.fingerprint);

  // 覆盖 promptText / characterAttemptId 时不再读取旧的 session 值。
  const overridden = speechInputs(session, { promptText: makePrompt('换了一段台词。'), characterAttemptId: 'A1' });
  assert.equal(overridden.displayLines, '换了一段台词。');
  assert.equal(overridden.characterAttemptId, 'A1');
});

test('speechInputs falls back per field for old prompts', () => {
  const session = makeSession({ expression: '神态自然，语速稍慢，重点处停顿。' });
  const profile = resolveAudioProfile(session);
  assert.equal(profile.source, 'fallback');
  assert.match(profile.character, /女性/u);
  assert.match(profile.character, /职场白领/u);
  assert.equal(profile.tone, '神态自然，语速稍慢，重点处停顿');
  assert.equal(profile.pacing, DEFAULT_PACING);
  assert.equal(profile.style, DEFAULT_STYLE);
  assert.equal(DEFAULT_TONE, '自然、亲切，像对镜头讲解');
});

test('speechInputs reports no-lines, multi-speaker and ambiguous-speaker', () => {
  assert.equal(speechInputs(makeSession({ dialogues: '（无台词）' })).reason, 'no-lines');
  assert.equal(speechInputs(makeSession({ dialogues: '(无台词)' })).reason, 'no-lines');
  assert.equal(speechInputs(makeSession({ dialogues: '角色名：' })).reason, 'no-lines');
  assert.equal(speechInputs(makeSession({ dialogues: 'A：第一句\nB：第二句' })).reason, 'multi-speaker');
  assert.equal(speechInputs(makeSession({ dialogues: '注意：这里有三个重点。' })).reason, 'ambiguous-speaker');
});

test('speechMatchesSession invalidates on lines, profile, pacing, style and character', () => {
  const session = makeSession({
    audioProfile: {
      character: '女，职场白领',
      tone: '亲切',
      pacing: '中速',
      style: '聊天式',
    },
  });
  const current = speechInputs(session);
  session.video.speech = { status: 'succeeded', fingerprint: current.fingerprint, asset: { rel: 'attempts/SP1/speech.wav' } };
  assert.equal(speechMatchesSession(session), true);

  session.video.prompt.audioProfile.pacing = '快速';
  assert.equal(speechMatchesSession(session), false);
  session.video.prompt.audioProfile.pacing = '中速';

  session.video.prompt.audioProfile.style = '播报式';
  assert.equal(speechMatchesSession(session), false);
  session.video.prompt.audioProfile.style = '聊天式';

  session.generation.selectedAttemptId = 'A2';
  assert.equal(speechMatchesSession(session), false);
  session.generation.selectedAttemptId = 'A1';

  session.video.prompt.final = makePrompt('完全不同的台词。');
  assert.equal(speechMatchesSession(session), false);
});

test('only changing 【画面内容】 keeps speech fresh', () => {
  const session = makeSession({
    audioProfile: { character: '女，职场白领', tone: '亲切', pacing: '中速', style: '聊天式' },
  });
  const current = speechInputs(session);
  session.video.speech = { status: 'succeeded', fingerprint: current.fingerprint, asset: { rel: 'attempts/SP1/speech.wav' } };
  session.video.prompt.final = session.video.prompt.final.replace('人物在窗边自然口播，中景。', '人物在客厅自然口播，近景。');
  assert.equal(speechMatchesSession(session), true);
  session.video.prompt.final = session.video.prompt.final.replace('真实自然的口播拍摄', '手持摄影机跟拍，电影感运镜');
  assert.equal(speechMatchesSession(session), true);
});

test('planSpeechVideo rounds up and caps the reference at 15 seconds', () => {
  assert.deepEqual(planSpeechVideo(7.2), { referenceSeconds: 7.2, videoSeconds: 8 });
  assert.deepEqual(planSpeechVideo(12), { referenceSeconds: 12, videoSeconds: 12 });
  assert.deepEqual(planSpeechVideo(15), { referenceSeconds: 15, videoSeconds: 15 });
  assert.deepEqual(planSpeechVideo(18), { referenceSeconds: 15, videoSeconds: 15 });
  assert.deepEqual(planSpeechVideo(0.5), { referenceSeconds: 0.5, videoSeconds: 2 });
  assert.throws(() => planSpeechVideo(0), (error) => error.code === 'AUDIO_DURATION_INVALID');
});

test('replaceVideoDialogues preserves scene references and adds Audio 1 exactly once', () => {
  const prompt = makePrompt();
  const result = replaceVideoDialogues(prompt, '第一句\n第二句', {
    requireLines: false,
    audioReference: true,
    preserveVisual: true,
  });
  assert.match(result.prompt, /图片2为场景参考图/u);
  assert.equal((result.prompt.match(/参考音频 Audio 1/gu) || []).length, 1);
  assert.equal(result.validation.ok, true);
  assert.equal(prompt, makePrompt());
});

test('speechView reports reference plan and stale state without treating missing speech as stale', () => {
  const session = makeSession({
    audioProfile: { character: '女，职场白领', tone: '亲切', pacing: '中速', style: '聊天式' },
  });
  let view = speechView(session, session.video.settings);
  assert.equal(view.speechEligible, true);
  assert.equal(view.speechStale, false);
  assert.equal(view.audioPlan.needsSpeech, true);

  const current = speechInputs(session);
  session.video.speech = {
    status: 'succeeded',
    fingerprint: current.fingerprint,
    asset: { rel: 'attempts/SP1/speech.wav', referenceRel: 'attempts/SP1/speech.wav', durationSeconds: 4, referenceDurationSeconds: 4 },
  };
  view = speechView(session, session.video.settings);
  assert.equal(view.speechStale, false);
  assert.equal(view.audioPlan.mode, 'reference');
  assert.equal(view.audioPlan.seconds, 4);

  session.video.prompt.final = makePrompt('换了一段完全不同的台词。');
  view = speechView(session, session.video.settings);
  assert.equal(view.speechStale, true);

  const multi = speechView(makeSession({ dialogues: 'A：第一句\nB：第二句' }), { duration: 12 });
  assert.equal(multi.multiSpeaker, true);
  assert.equal(multi.audioPlan.mode, 'wan-native');
  assert.equal(multi.audioPlan.seconds, 12);
  assert.equal(multi.speechStale, false);

  const disabled = speechView(makeSession({
    audioProfile: { character: '女，职场白领', tone: '亲切', pacing: '中速', style: '聊天式' },
  }), { duration: 9, useSpeechReference: false });
  assert.equal(disabled.speechEnabled, false);
  assert.equal(disabled.audioPlan.mode, 'wan-native');
  assert.equal(disabled.audioPlan.seconds, 9);
  assert.equal(disabled.audioPlan.needsSpeech, undefined);
  assert.equal(disabled.speechStale, false);
});

test('estimateSpeechSeconds is exposed for UI estimate', () => {
  assert.ok(estimateSpeechSeconds('这是一段用来估算配音时长的台词。') >= 1);
});
