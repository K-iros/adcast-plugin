import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AudioError,
  buildSeedAudioPrompt,
  buildSeedAudioRequest,
  estimateSpeechSeconds,
  parseSeedAudioResponse,
} from '../lib/adcast-audio.mjs';
import {
  VIDEO_HEADERS,
  normalizeDigitalHumanVisual,
  parseVideoPromptSections,
  replaceVideoDialogues,
} from '../lib/adcast-director.mjs';
import { computeRetiming, DhError, durationForAudio, planDhVideo } from '../lib/adcast-dh-pipeline.mjs';
import { buildVideoRequestBody, redactSecret } from '../lib/adcast-video.mjs';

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
  '【拍摄风格】：',
  '真实自然的口播拍摄，中景，自然光，镜头稳定。',
  '',
  '【负面提示词】：',
  '水印，字幕，人物变形。',
].join('\n');

const LEGACY_TEMPLATE_PROMPT = TEMPLATE_PROMPT.replace(
  /【拍摄风格】：\n真实自然的口播拍摄，中景，自然光，镜头稳定。\n\n/u,
  '',
);

test('parseSeedAudioResponse reads content.audios[0].url and subtitles', () => {
  const parsed = parseSeedAudioResponse({
    model: 'm',
    content: {
      audios: [{ url: 'https://cdn.test/a.wav' }],
      subtitles: [{ url: 'https://cdn.test/a.srt' }, 'https://cdn.test/b.srt'],
    },
    request_id: 'r1',
    usage: { duration_ms: 5000 },
  });
  assert.equal(parsed.audioUrl, 'https://cdn.test/a.wav');
  assert.deepEqual(parsed.subtitleUrls, ['https://cdn.test/a.srt', 'https://cdn.test/b.srt']);
  assert.equal(parsed.requestId, 'r1');
  assert.equal(parsed.usage.duration_ms, 5000);
});

test('parseSeedAudioResponse supports alternate URL shapes and rejects async/empty', () => {
  assert.equal(parseSeedAudioResponse({ audios: [{ audio_url: 'https://cdn.test/x.wav' }] }).audioUrl, 'https://cdn.test/x.wav');
  assert.equal(parseSeedAudioResponse({ data: { audio_url: 'https://cdn.test/y.wav' } }).audioUrl, 'https://cdn.test/y.wav');
  assert.throws(() => parseSeedAudioResponse({ content: {} }), (error) => error instanceof AudioError && error.code === 'BAD_RESPONSE');
  assert.throws(() => parseSeedAudioResponse({ task_id: 't1' }), (error) => error instanceof AudioError && error.code === 'ASYNC_UNSUPPORTED');
});

test('buildSeedAudioPrompt includes identity, lines, BGM and expression', () => {
  const text = buildSeedAudioPrompt({
    identity: '25-30岁女性，职场白领',
    lines: '你好，欢迎来到今天的分享。',
    audioBgm: '轻快木吉他',
    expression: '微笑、语气轻快',
    durationHint: 7,
  });
  assert.match(text, /25-30岁女性/);
  assert.match(text, /你好，欢迎来到今天的分享/);
  assert.match(text, /轻快木吉他/);
  assert.match(text, /微笑、语气轻快/);
  assert.match(text, /70?|7/);
  assert.throws(() => buildSeedAudioPrompt({ lines: '' }), (error) => error instanceof AudioError && error.code === 'EMPTY_LINES');
});

test('buildSeedAudioPrompt adds voice timbre guidance and softens the image anchor', () => {
  const withVoice = buildSeedAudioPrompt({
    identity: '25-30岁女性，职场白领',
    lines: '你好，欢迎来到今天的分享。',
    voice: '声音沉稳、浑厚，带一点烟嗓',
  });
  assert.match(withVoice, /配音音色（听感特征）：声音沉稳、浑厚，带一点烟嗓/u);
  assert.match(withVoice, /基础音色锚点/u);
  assert.match(withVoice, /以参考图中人物的性别、年龄与气质作为基础音色/u);
  assert.doesNotMatch(withVoice, /请只使用参考图中人物的音色/u);
  const withoutVoice = buildSeedAudioPrompt({ identity: '25-30岁女性', lines: '你好' });
  assert.match(withoutVoice, /请只使用参考图中人物的音色/u);
  assert.doesNotMatch(withoutVoice, /听感特征/u);
});

test('estimateSpeechSeconds grows with text and is bounded', () => {
  assert.ok(estimateSpeechSeconds('你好') >= 1);
  assert.ok(estimateSpeechSeconds('这是一段更长的台词，用来估算配音大概需要多少秒。') > estimateSpeechSeconds('你好'));
});

test('parseVideoPromptSections parses all six sections', () => {
  const parsed = parseVideoPromptSections(TEMPLATE_PROMPT);
  assert.deepEqual(parsed.missing, []);
  assert.equal(parsed.ordered, true);
  assert.match(parsed.sections.visual, /人物在窗边/);
  assert.match(parsed.sections.dialogues, /讲解员/);
  assert.match(parsed.sections.shootStyle, /真实自然的口播拍摄/);
  assert.match(parsed.sections.negative, /水印/);
  assert.doesNotMatch(parsed.sections.expression, /水印/);
});

test('legacy five-section templates get a default shooting style without swallowing negative text', () => {
  const parsed = parseVideoPromptSections(LEGACY_TEMPLATE_PROMPT);
  assert.deepEqual(parsed.missing, ['【拍摄风格】']);
  assert.match(parsed.sections.negative, /水印/);
  assert.doesNotMatch(parsed.sections.expression, /水印/);

  const result = replaceVideoDialogues(LEGACY_TEMPLATE_PROMPT, '新台词');
  assert.equal(result.validation.ok, true);
  assert.equal(result.validation.hasShootStyleContent, true);
  assert.match(result.prompt, /【拍摄风格】：\n真实自然的口播拍摄/u);
  assert.match(result.prompt, /【负面提示词】：\n水印，字幕，人物变形/u);
  assert.ok(result.warnings.some((item) => /缺少段落.*【拍摄风格】/u.test(item)));
});

test('existing shooting style in a template is preserved', () => {
  const result = replaceVideoDialogues(TEMPLATE_PROMPT, '新台词');
  assert.match(result.prompt, /【拍摄风格】：\n真实自然的口播拍摄，中景，自然光，镜头稳定/u);
});

test('replaceVideoDialogues only replaces 【角色台词】 and never mutates the template', () => {
  const before = TEMPLATE_PROMPT;
  const result = replaceVideoDialogues(before, '第一句\n第二句');
  assert.equal(before, TEMPLATE_PROMPT);
  assert.equal(result.validation.ok, true);
  assert.match(result.prompt, /【角色台词】：\n第一句\n第二句/u);
  assert.match(result.prompt, /轻快的木吉他配乐/);
  assert.match(result.prompt, /神态自然/);
  assert.match(result.prompt, /水印，字幕/);
  assert.doesNotMatch(result.prompt, /讲解员/);
});

test('replaceVideoDialogues normalizes away the second image reference', () => {
  const result = replaceVideoDialogues(TEMPLATE_PROMPT, '新台词');
  assert.doesNotMatch(result.prompt, /图片2|图2/u);
  assert.match(result.prompt, /参考图/u);
  const visual = normalizeDigitalHumanVisual('图片1为角色参考图。\n图片2为场景参考图。\n人物口播。');
  assert.doesNotMatch(visual.text, /图片2/u);
  assert.match(visual.text, /参考图/u);
});

test('replaceVideoDialogues detects multiple speakers and handles empty lines', () => {
  const multi = replaceVideoDialogues(TEMPLATE_PROMPT, '主持人：大家好\n嘉宾：你好');
  assert.equal(multi.multiSpeaker, true);
  assert.deepEqual(multi.speakers, ['主持人', '嘉宾']);
  const empty = replaceVideoDialogues(TEMPLATE_PROMPT, '', { requireLines: false });
  assert.match(empty.prompt, /（无台词）/u);
  assert.throws(() => replaceVideoDialogues(TEMPLATE_PROMPT, ''), /角色台词不能为空/u);
});

test('replaceVideoDialogues fills missing sections with warnings', () => {
  const result = replaceVideoDialogues('只有一句普通描述，没有五段标题。', '你好');
  assert.equal(result.validation.ok, true);
  assert.ok(result.warnings.length > 0);
  for (const header of VIDEO_HEADERS) assert.ok(result.prompt.includes(header));
});

test('durationForAudio rounds to nearest, clamps low, rejects >30s', () => {
  assert.equal(durationForAudio(8.2), 8);
  assert.equal(durationForAudio(8.6), 9);
  assert.equal(durationForAudio(10.28), 10);
  assert.equal(durationForAudio(11.16), 11);
  assert.equal(durationForAudio(2), 2);
  assert.equal(durationForAudio(30), 30);
  assert.equal(durationForAudio(0.5), 2);
  assert.throws(() => durationForAudio(30.06), (error) => error instanceof DhError && error.code === 'AUDIO_TOO_LONG');
});

test('replaceVideoDialogues adds pacing only when requested and keeps the template intact', () => {
  const before = TEMPLATE_PROMPT;
  const paced = replaceVideoDialogues(before, '新台词', { pacingSeconds: 11 });
  assert.match(paced.prompt, /口型节奏：在整段 11 秒内自然说完/u);
  assert.match(paced.prompt, /神态自然/u);
  assert.doesNotMatch(paced.prompt, /讲解员/u);
  assert.equal(before, TEMPLATE_PROMPT);
  assert.doesNotMatch(before, /口型节奏/u);
  const plain = replaceVideoDialogues(before, '新台词');
  assert.doesNotMatch(plain.prompt, /口型节奏/u);
});

test('computeRetiming aligns audio to video and clamps extremes', () => {
  const normal = computeRetiming(11.16, 11.033);
  assert.ok(Math.abs(normal.factor - 1.0115) < 0.001);
  assert.equal(normal.clamped, false);
  assert.equal(computeRetiming(13, 10).factor, 1.18);
  assert.equal(computeRetiming(13, 10).clamped, true);
  assert.equal(computeRetiming(8, 10).factor, 0.85);
  assert.equal(computeRetiming(9, 10).factor, 0.9);
  assert.equal(computeRetiming(null, 10), null);
  assert.equal(computeRetiming(10, 0), null);
});

test('planDhVideo chooses reference audio within Wan limits and mux beyond', () => {
  const ref = planDhVideo({ durationSeconds: 11.16, bytes: 2 * 1024 * 1024 });
  assert.equal(ref.useReferenceAudio, true);
  assert.equal(ref.seconds, 12);
  const ref15 = planDhVideo({ durationSeconds: 15, bytes: 2 * 1024 * 1024 });
  assert.equal(ref15.useReferenceAudio, true);
  assert.equal(ref15.seconds, 15);
  const long = planDhVideo({ durationSeconds: 16, bytes: 2 * 1024 * 1024 });
  assert.equal(long.useReferenceAudio, false);
  assert.equal(long.seconds, 16);
  const heavy = planDhVideo({ durationSeconds: 10, bytes: 16 * 1024 * 1024 });
  assert.equal(heavy.useReferenceAudio, false);
  const tiny = planDhVideo({ durationSeconds: 0.5, bytes: 100 });
  assert.equal(tiny.useReferenceAudio, false);
  assert.equal(tiny.seconds, 2);
  assert.throws(() => planDhVideo({ durationSeconds: 30.5, bytes: 100 }), (error) => error instanceof DhError && error.code === 'AUDIO_TOO_LONG');
});

test('replaceVideoDialogues prefers Audio 1 sync when audioReference is set', () => {
  const sync = replaceVideoDialogues(TEMPLATE_PROMPT, '新台词', { audioReference: true });
  assert.match(sync.prompt, /参考音频 Audio 1/u);
  assert.match(sync.prompt, /口型.*同步/u);
  assert.doesNotMatch(sync.prompt, /口型节奏：在整段/u);
  assert.equal(TEMPLATE_PROMPT.includes('Audio 1'), false);
});

test('buildVideoRequestBody supports one or two reference images and silent audio', () => {
  const one = buildVideoRequestBody({ model: 'wan3.0-video', prompt: 'p', imageUris: ['data:image/jpeg;base64,AA'], duration: 5, ratio: '16:9', resolution: '720P', audio: false });
  assert.equal(one.input.media.length, 1);
  assert.equal(one.input.media[0].type, 'reference_image');
  assert.equal(one.parameters.audio, false);
  const two = buildVideoRequestBody({ model: 'wan3.0-video', prompt: 'p', imageUris: ['a', 'b'], duration: 10, ratio: '16:9', resolution: '720P', audio: true });
  assert.deepEqual(two.input.media.map((item) => item.url), ['a', 'b']);
  assert.equal(two.parameters.audio, true);
});

test('buildVideoRequestBody adds reference_audio and adaptive ratio', () => {
  const body = buildVideoRequestBody({
    model: 'wan3.0-video',
    prompt: '参考音频 Audio 1',
    imageUris: ['data:image/jpeg;base64,AA'],
    audioUris: ['data:audio/wav;base64,BB'],
    duration: 11,
    ratio: 'adaptive',
    resolution: '720P',
    audio: true,
  });
  assert.deepEqual(body.input.media.map((item) => item.type), ['reference_image', 'reference_audio']);
  assert.equal(body.input.media[1].url, 'data:audio/wav;base64,BB');
  assert.equal(body.parameters.ratio, 'adaptive');
  assert.equal(body.parameters.audio, true);
});

test('buildSeedAudioRequest puts image role outside image_url and includes subtitles', () => {
  const body = buildSeedAudioRequest({ model: 'ep-x', text: '你好', imageUri: 'data:image/jpeg;base64,AA', format: 'wav', sampleRate: 44100, includeSubtitles: true });
  assert.equal(body.content[0].type, 'text');
  assert.equal(body.content[1].role, 'reference_image');
  assert.equal(body.content[1].image_url.url, 'data:image/jpeg;base64,AA');
  assert.deepEqual(body.include, ['subtitles.srt']);
  assert.equal(body.audio_config.sample_rate, 44100);
});

test('redactSecret removes keys, Bearer and bsk tokens', () => {
  const key = 'bsk-abcdef123456';
  const text = redactSecret(`Authorization: Bearer ${key} failed`, key);
  assert.doesNotMatch(text, /abcdef123456/u);
  assert.doesNotMatch(text, /Bearer bsk/u);
  assert.match(text, /\*\*\*/u);
});
