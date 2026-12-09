// 单测（v3.3 素材搜索，11/30）：分镜里图片元素也能写 origin=素材 + clip（首选）和 alternates（备选）；视频元素老写法不受影响。
import test from 'node:test';
import assert from 'node:assert/strict';
import {compositionProblems, ELEMENT_SCHEMA} from '../tools/lib/composition.mjs';

const comp = el => ({effect:'坐实', device:'证据', weight:'visual', why:'要真实来源', elements:[{layer:'底', genre:'实拍', content:'一张成果海报', position:'全屏', role:'坐实', ...el}]});
const probs = el => compositionProblems(comp(el), {side:'ours', shot:{text:'一句口播'}}).filter(p => /origin|clip|prompt/u.test(p));

test('图片元素写 origin=素材 + clip 通过，缺 clip 报；图片写 origin=生成 照旧报；视频老写法不变', () => {
  assert.deepEqual(probs({kind:'图片', origin:'素材', clip:'clip_1', alternates:['clip_2：也是同类海报']}), []);
  assert.match(probs({kind:'图片', origin:'素材'}).join(), /要写 clip/u);
  assert.match(probs({kind:'图片', origin:'生成', prompt:'x'}).join(), /只给视频元素写/u);
  assert.deepEqual(probs({kind:'视频', origin:'素材', clip:'clip_3'}), []);
  assert.match(probs({kind:'视频', origin:'生成'}).join(), /要写 prompt/u);
  assert.match(probs({kind:'纯色底', origin:'素材', clip:'c'}).join(), /只给视频、图片元素写/u);
  assert.equal(ELEMENT_SCHEMA.properties.alternates.maxItems, 2, '备选最多 2 个由 schema 限，不另加代码检查');
});
