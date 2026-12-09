// 单测（v2.9.32 包装总纲限 200 字）：存总纲时包装总纲由代码数字、超了退回并写清超多少；案例的包装总纲只给短版加参照数。中性假数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import {filmProblems, caseOutlineBlocks, packagingOutlineText, LIMITS} from '../tools/lib/outline-blocks.mjs';

const film = packaging => ({creativeStrategy:'一句打法', truthRules:['不编事实'], packaging,
  script:{structure:'1 开场 → 2 讲法', persuasionAndEmotion:'先压后放', narration:'像朋友聊天', hookCloseRhythm:'开头抛问题'},
  pictureAndStoryboard:{strategy:'实拍为主', structure:[{paragraphs:[1, 2], pictures:'实拍演示'}], mix:'实拍 80% / 图卡 20%', cutRule:'约 2 秒一换', style:'明亮'}});

test('包装总纲：200 字以内过，超了退回并写清超了多少', () => {
  assert.equal(LIMITS.packaging, 200);
  assert.deepEqual(filmProblems(film('克制，少量大字点题，贴纸只在反转处出现。')), []);
  const long = filmProblems(film('包'.repeat(LIMITS.packaging + 17)));
  assert.equal(long.length, 1);
  assert.match(long[0], /「包装总纲」217 字，上限 200 字，超了 17 字/u);
  assert.deepEqual(filmProblems(film('包'.repeat(LIMITS.packaging))), [], '正好 200 字算过');
});

test('案例的包装总纲：短版 text 加一行参照数，不带详细做法；三个密度数从代码量的参照数取，蓝图里存的不读（v2.9.43）', () => {
  const po = {text:'整体克制，黄字点重点。', keyTextPerMinute:9.9, textShotShare:0.99, intensityShare:{quiet:0.5, accent:0.3, strong:0.2}, stickersPerMinute:8.8, colors:{yellow:4}};
  const facts = {每分钟大字:3.5, 有字镜头占比:0.25, 每分钟贴纸:1.2};
  const out = packagingOutlineText(po, facts);
  assert.match(out, /^整体克制，黄字点重点。\n参照数/u);
  assert.match(out, /每分钟大字 3\.5 处；有大字的镜头 25%；大字强度 安静 50% \/ 点缀 30% \/ 强 20%；每分钟贴纸 1\.2 张/u);
  assert.doesNotMatch(out, /9\.9|99%|8\.8/u, '蓝图里存的数不读');
  const row = caseOutlineBlocks({film:{packagingOutline:po}, facts}).find(r => r.key === 'packaging');
  assert.equal(row.内容, out);
  assert.equal(packagingOutlineText({text:'只有方向'}), '只有方向', '没有参照数也不报错');
  assert.equal(packagingOutlineText('只有一句'), '只有一句');
  assert.equal(packagingOutlineText(null), '');
});
