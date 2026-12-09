import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultScenePrompt, scenePromptValidation } from '../lib/adcast-director.mjs';
import { validateSceneContext } from '../lib/adcast-vision.mjs';

test('validateSceneContext distinguishes studio backdrops from real spaces', () => {
  const studio = validateSceneContext({
    scene_description: '浅灰摄影棚背景，左侧有木质书架和绿植',
    background_type: '摄影棚',
    palette: '暖灰色',
  });
  assert.equal(studio.backgroundType, '摄影棚');
  assert.equal(studio.studioBackdrop, true);

  const real = validateSceneContext({
    scene_description: '午后客厅，纯色墙面，窗边有绿植和木桌',
    background_type: '实景室内',
  });
  assert.equal(real.backgroundType, '实景室内');
  assert.equal(real.studioBackdrop, false);

  // 旧 VLM 响应没有 background_type 时，用描述兜底。
  const legacy = validateSceneContext({ scene_description: '影楼纯色背景布' });
  assert.equal(legacy.backgroundType, '');
  assert.equal(legacy.studioBackdrop, true);
});

test('defaultScenePrompt rewrites studio references into real-life scenes', () => {
  const text = defaultScenePrompt({
    product: { name: '效率工具', audience: '职场人' },
    sceneContext: {
      description: '浅灰摄影棚背景，左侧有木质书架和绿植',
      backgroundType: '摄影棚',
      studioBackdrop: true,
      palette: '暖灰色',
      lighting: '正面柔光',
    },
    tags: { role: '职场白领' },
  });
  assert.match(text, /真实生活场景/);
  assert.match(text, /不要摄影棚/);
  assert.match(text, /办公室工位|通勤途中/u);
  assert.doesNotMatch(text, /参考图背景：浅灰摄影棚/u);
  assert.match(text, /不出现人物/);
  assert.equal(scenePromptValidation(text).ok, true);
});

test('defaultScenePrompt keeps real-scene evidence while strengthening realism', () => {
  const text = defaultScenePrompt({
    sceneContext: {
      description: '午后客厅，窗边有绿植和木桌',
      backgroundType: '实景室内',
      studioBackdrop: false,
      palette: '暖木色',
      lighting: '右侧自然窗光',
      props: ['绿植', '木桌'],
    },
    tags: { role: '职场白领' },
  });
  assert.match(text, /参考图背景（实景）：午后客厅/u);
  assert.match(text, /保留参考图的空间布局/);
  assert.match(text, /日常使用痕迹/);
  assert.match(text, /影楼/);
  assert.equal(scenePromptValidation(text).ok, true);
});
