import test from 'node:test';
import assert from 'node:assert/strict';
import { gptSize } from '../lib/adcast-image.mjs';
import {
  VIDEO_SHOOT_STYLES,
  compositePromptValidation,
  composeVideoPrompt,
  defaultCompositePrompt,
  defaultScenePrompt,
  defaultVideoPrompt,
  normalizeCompositeFraming,
  normalizeCompositeVisual,
  normalizeImageMode,
  normalizeVideoSceneMode,
  normalizeVideoShootStyle,
  normalizeVideoShootStyleCustom,
  parseVideoPromptSections,
  scenePromptValidation,
  videoPromptValidation,
  videoSceneModeAudioValidation,
  videoSceneModeGuidance,
  videoShootStyleGuidance,
} from '../lib/adcast-director.mjs';

test('gpt-image size mapping covers character/scene/video-friendly sizes', () => {
  assert.equal(gptSize('1536*1024'), '1536x1024');
  assert.equal(gptSize('960*1696'), '864x1536');
  assert.equal(gptSize('1024*1024'), '1024x1024');
  assert.equal(gptSize('1536*864', 'scene'), '1536x864');
  assert.equal(gptSize('864*1536', 'scene'), '864x1536');
});

test('scene prompt validation requires real-life background, no-people and no-text clauses', () => {
  const good = defaultScenePrompt({
    sceneContext: {
      description: '浅灰摄影棚背景，左侧有木质书架和绿植',
      backgroundType: '摄影棚',
      studioBackdrop: true,
      palette: '暖灰色',
      lighting: '正面柔光',
      props: ['书架', '绿植'],
    },
  });
  assert.equal(scenePromptValidation(good).ok, true);
  assert.match(good, /真实生活场景/u);
  assert.match(good, /不要摄影棚/u);
  assert.doesNotMatch(good, /参考图背景：浅灰摄影棚/u);
  assert.equal(scenePromptValidation('一个漂亮的场景').ok, false);
  assert.equal(scenePromptValidation('纯色背景，不出现人物，无文字').ok, false);
  assert.equal(scenePromptValidation('场景背景，不出现人物，但有文字').ok, false);
});

test('video prompt composer produces the six exact headers and dialogue mapping', () => {
  const text = composeVideoPrompt({
    visual: '职场女性在灰色背景前口播',
    audioBgm: '轻 lo-fi 背景音乐',
    dialogues: [
      { character: '职场女性', line: '省下来的时间能早点下班。' },
      { character: '同事', line: '这个工具真方便。' },
    ],
    expression: '神态自然，眼神与镜头交流，说到重点时抬手示意，微笑自然',
    negative: '文字、水印、换脸',
  });
  assert.ok(text.startsWith('【画面内容】：'));
  assert.ok(text.includes('【背景音和bgm】：'));
  assert.ok(text.includes('【角色台词】：'));
  assert.ok(text.includes('【表现力】：'));
  assert.ok(text.includes('【拍摄风格】：'));
  assert.ok(text.includes('【负面提示词】：'));
  assert.ok(text.indexOf('【表现力】') < text.indexOf('【拍摄风格】'));
  assert.ok(text.indexOf('【拍摄风格】') < text.indexOf('【负面提示词】'));
  assert.ok(text.includes('职场女性：省下来的时间'));
  assert.ok(text.includes('同事：这个工具真方便'));
  assert.equal(videoPromptValidation(text).ok, true);
  assert.equal(videoPromptValidation('【画面内容】：\n测试').ok, false);

  const legacy = text.replace(/【拍摄风格】：\n[^\n]+\n\n/u, '');
  const legacyValidation = videoPromptValidation(legacy);
  assert.equal(legacyValidation.ok, false);
  assert.deepEqual(legacyValidation.missing, ['【拍摄风格】']);
  const emptyStyle = text.replace(/【拍摄风格】：\n[^\n]+/u, '【拍摄风格】：\n');
  assert.equal(videoPromptValidation(emptyStyle).ok, false);
});

test('shooting styles normalize, sanitize custom text and defer to scene mode', () => {
  assert.ok(VIDEO_SHOOT_STYLES.some((item) => item.key === 'vlog_selfie'));
  assert.ok(VIDEO_SHOOT_STYLES.some((item) => item.key === 'custom'));
  assert.equal(normalizeVideoShootStyle(undefined), 'auto');
  assert.equal(normalizeVideoShootStyle('vlog'), 'vlog_selfie');
  assert.equal(normalizeVideoShootStyle('Vlog 日常自拍'), 'vlog_selfie');
  assert.equal(normalizeVideoShootStyle('手持摄影机跟拍'), 'handheld_follow');
  assert.equal(normalizeVideoShootStyle('第一人称 POV'), 'first_person_pov');
  assert.equal(normalizeVideoShootStyle('自定义'), 'custom');
  assert.equal(normalizeVideoShootStyle('weird'), 'auto');

  assert.equal(normalizeVideoShootStyleCustom('  暖调\n手持  '), '暖调 手持');
  assert.equal(normalizeVideoShootStyleCustom('暖调【画面内容】镜头<测试>'), '暖调 镜头测试');
  assert.equal(normalizeVideoShootStyleCustom('长'.repeat(150)).length, 120);

  const staticGuide = videoShootStyleGuidance('handheld_follow', { sceneMode: 'static' });
  assert.equal(staticGuide.key, 'handheld_follow');
  assert.match(staticGuide.text, /手持摄影机/u);
  assert.match(staticGuide.text, /静态场景模式为准/u);
  assert.doesNotMatch(staticGuide.text, /动态场景模式为准/u);
  const dynamicGuide = videoShootStyleGuidance('handheld_follow', { sceneMode: 'dynamic' });
  assert.match(dynamicGuide.text, /跟拍/u);
  assert.match(dynamicGuide.text, /动态场景模式为准/u);
  const customGuide = videoShootStyleGuidance('custom', { custom: '手机竖屏自拍，暖调', sceneMode: 'dynamic' });
  assert.match(customGuide.text, /手机竖屏自拍，暖调/u);
  assert.match(customGuide.text, /拍摄风格不得覆盖场景模式/u);

  const styled = defaultVideoPrompt({ brief: 'AI 工具口播', shootStyle: 'retro_film' });
  const auto = defaultVideoPrompt({ brief: 'AI 工具口播' });
  assert.equal(videoPromptValidation(styled).ok, true);
  assert.notEqual(styled, auto);
  assert.match(styled, /复古胶片/u);
  const customPrompt = defaultVideoPrompt({ brief: 'AI 工具口播', shootStyle: 'custom', shootStyleCustom: '手机竖屏自拍口播' });
  assert.equal(videoPromptValidation(customPrompt).ok, true);
  assert.match(customPrompt, /手机竖屏自拍口播/u);
});

test('single-person video dialogue stays unprefixed; default video prompt is valid', () => {
  const text = composeVideoPrompt({ visual: '人物口播', dialogues: [{ character: '', line: '大家好。' }] });
  assert.ok(text.includes('【角色台词】：\n大家好。'));
  const fallback = defaultVideoPrompt({ brief: 'AI 工具口播' });
  assert.equal(videoPromptValidation(fallback).ok, true);
});

test('character references can optionally use VLM background as scene reference', () => {
  const sceneContext = {
    description: '深色木墙前有书架、相框和台灯',
    backgroundType: '实景室内',
    studioBackdrop: false,
    palette: '深棕与暖灰',
    lighting: '暖白侧光',
    props: ['书架', '相框', '台灯'],
  };
  const sceneOff = defaultScenePrompt({ product: { name: 'AI 工具' }, sceneContext, characterReference: true });
  assert.match(sceneOff, /场景锚点/u);
  assert.doesNotMatch(sceneOff, /深色木墙前有书架/u);
  const sceneOn = defaultScenePrompt({ product: { name: 'AI 工具' }, sceneContext, characterReference: true, characterBackground: true });
  assert.match(sceneOn, /深色木墙前有书架/u);
  assert.doesNotMatch(sceneOn, /场景锚点/u);

  const compositeOff = defaultCompositePrompt({ product: { name: 'AI 工具' }, sceneContext, characterReference: true });
  assert.match(compositeOff, /场景锚点/u);
  assert.doesNotMatch(compositeOff, /深色木墙前有书架/u);
  const compositeOn = defaultCompositePrompt({ product: { name: 'AI 工具' }, sceneContext, characterReference: true, characterBackground: true });
  assert.match(compositeOn, /深色木墙前有书架/u);

  const studio = defaultScenePrompt({
    product: { name: 'AI 工具' },
    sceneContext: { description: '浅灰无缝摄影棚背景', backgroundType: '摄影棚', studioBackdrop: true, palette: '灰', lighting: '正面柔光' },
    characterReference: true,
    characterBackground: true,
  });
  assert.match(studio, /禁止沿用|不要沿用|只保留色调和光线/u);
  assert.doesNotMatch(studio, /浅灰无缝摄影棚背景/u);
});

test('composite prompt validation supports half/full body and rejects three-view layouts', () => {
  assert.equal(normalizeImageMode('single'), 'single');
  assert.equal(normalizeImageMode('separate'), 'separate');
  assert.equal(normalizeImageMode(undefined), 'separate');
  assert.equal(normalizeCompositeFraming('full_body'), 'full_body');
  assert.equal(normalizeCompositeFraming('half_body'), 'half_body');
  assert.equal(normalizeCompositeFraming('weird'), 'half_body');

  const half = defaultCompositePrompt({ product: { name: '效率工具' }, framing: 'half_body' });
  const full = defaultCompositePrompt({ product: { name: '效率工具' }, framing: 'full_body' });
  assert.equal(compositePromptValidation(half, 'half_body').ok, true);
  assert.equal(compositePromptValidation(full, 'full_body').ok, true);
  assert.equal(compositePromptValidation(half, 'full_body').ok, false);

  const threeView = compositePromptValidation('半身构图，真实场景，一个人，三视图，无文字，无其他人。', 'half_body');
  assert.equal(threeView.hasNoThreeView, false);
  assert.equal(threeView.ok, false);
  const noThree = compositePromptValidation('半身构图，真实场景，一个人，不要三视图，无文字，无其他人。', 'half_body');
  assert.equal(noThree.hasNoThreeView, true);
  assert.equal(noThree.ok, true);
  const multi = compositePromptValidation('半身构图，真实场景，一个人，其他人很多，无文字。', 'half_body');
  assert.equal(multi.hasNoPeople, false);
  assert.equal(multi.ok, false);

  assert.match(half, /半身构图/u);
  assert.match(full, /全身构图/u);
  assert.match(half, /不要三视图/u);
  assert.match(half, /无文字/u);
});

test('single-image video prompts only reference one composite image', () => {
  const single = composeVideoPrompt({ visual: '人物在客厅口播', imageMode: 'single' });
  assert.match(single, /参考图为人物与场景合成图（唯一参考图）/u);
  assert.doesNotMatch(single, /图片2|图2/u);
  const normalized = normalizeCompositeVisual('图片1为人物，图片2为场景，人物自然口播。');
  assert.match(normalized.text, /一张参考图|参考图/u);
  assert.doesNotMatch(normalized.text, /图片2/u);

  const fallback = defaultVideoPrompt({ brief: 'AI 工具口播', imageMode: 'single', compositeFraming: 'full_body' });
  assert.equal(videoPromptValidation(fallback).ok, true);
  assert.doesNotMatch(fallback, /图片2|图2/u);
  assert.match(fallback, /全身入镜/u);
  const dynamicGuide = videoSceneModeGuidance('dynamic', { imageMode: 'single' });
  assert.match(dynamicGuide.visual, /唯一参考图|参考图中的场景/u);
  assert.doesNotMatch(dynamicGuide.visual, /图片2|图2/u);
});

test('static/dynamic scene mode guides video motion and ambient sound without forcing a location', () => {
  assert.equal(normalizeVideoSceneMode('dynamic'), 'dynamic');
  assert.equal(normalizeVideoSceneMode(' 动态 '), 'dynamic');
  assert.equal(normalizeVideoSceneMode(' DYNAMIC '), 'dynamic');
  assert.equal(normalizeVideoSceneMode(undefined), 'static');
  assert.equal(normalizeVideoSceneMode('weird'), 'static');

  const dynamic = videoSceneModeGuidance('dynamic');
  assert.match(dynamic.visual, /参考场景|图片2/u);
  assert.match(dynamic.visual, /环境运动/u);
  assert.match(dynamic.audio, /脚步/u);
  assert.match(dynamic.audio, /车流|杯碟/u);
  assert.doesNotMatch(dynamic.visual, /必须.*街上|必须.*公园/u);

  const staticGuide = videoSceneModeGuidance('static');
  assert.match(staticGuide.visual, /固定机位|稳定构图/u);
  assert.match(staticGuide.audio, /底噪/u);
  assert.doesNotMatch(staticGuide.visual, /必须.*街上|必须.*公园/u);

  const outdoor = videoSceneModeAudioValidation('dynamic', '近景脚步与衣料摩擦，中景路人交谈和笑声，远处车流与偶尔喇叭声，鸟鸣和风吹树叶声。');
  assert.equal(outdoor.ok, true);
  assert.ok(outdoor.matched.length >= 2);
  const indoor = videoSceneModeAudioValidation('dynamic', '房间混响、空调低鸣、脚步、杯碟轻碰、门外隐约人声。');
  assert.equal(indoor.ok, true);
  assert.ok(indoor.matched.length >= 2);
  assert.equal(videoSceneModeAudioValidation('dynamic', '轻微的环境底噪，氛围自然。').ok, false);
  assert.equal(videoSceneModeAudioValidation('dynamic', '安静室内，不要鸟鸣和车流。').ok, false);
  assert.equal(videoSceneModeAudioValidation('static', '街边车流、路人交谈、鸟鸣。').ok, true);

  const dynamicPrompt = defaultVideoPrompt({ brief: 'AI 工具口播', sceneMode: 'dynamic' });
  const staticPrompt = defaultVideoPrompt({ brief: 'AI 工具口播', sceneMode: 'static' });
  assert.equal(videoPromptValidation(dynamicPrompt).ok, true);
  assert.equal(videoPromptValidation(staticPrompt).ok, true);
  const dynamicAudio = parseVideoPromptSections(dynamicPrompt).sections.audioBgm;
  assert.equal(videoSceneModeAudioValidation('dynamic', dynamicAudio).ok, true);
  assert.notEqual(dynamicPrompt, staticPrompt);
});
