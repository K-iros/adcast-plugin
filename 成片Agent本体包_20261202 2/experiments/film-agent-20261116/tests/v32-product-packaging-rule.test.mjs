// 2026-11-26：提示词没写到的商品包装不要自己画（美妆 shot_036 生图把“竖向能量条”画成了一支无品牌软管）；只写进提示词，代码不拦，不写品类专属的词。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {imagePrompt, videoPrompt} from '../tools/lib/image-gen.mjs';

const pb = JSON.parse(fs.readFileSync(new URL('../environment.json', import.meta.url), 'utf8')).playbooks['case-0to1'];
const RULE = /提示词没写到的商品包装（带标签或品牌感的瓶、管、罐、盒、袋）不要自己加进画面；要表现产品，只用给到的产品参考图/u;

test('生视频、生图的通用要求都带这一句，拼进最终提示词', () => {
  assert.ok(pb.generationRules.some(r => RULE.test(r)));
  assert.ok(pb.imageRules.some(r => RULE.test(r)));
  assert.match(videoPrompt({prompt:'一杯水放在桌上', rules:pb.generationRules, lead:pb.originalityLead}), RULE);
  assert.match(imagePrompt({prompt:'一张配方示意卡', rules:pb.imageRules, lead:pb.originalityLead}), RULE);
});
