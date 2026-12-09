// 2026-11-26：合成报错写清是渲染环境的问题还是内容问题（导演曾把 3050 背景检查卡住的报错读成“某镜视频源坏了”，去改了镜头）。
// 2026-11-30 复核：只认表里确定是环境的几类，每类一条；内容类和表外的原样交回。
import test from 'node:test';
import assert from 'node:assert/strict';
import {explainBuildError, RENDER_ENV_ERRORS} from '../tools/compose.mjs';

const ENV = {
  'HyperFrames 渲染、检查没跑成': ['MULTI_SHOT_RENDER_HYPERFRAMES_RENDER_FAILED:exit-1', 'MULTI_SHOT_RENDER_HYPERFRAMES_CHECK_FAILED', 'MULTI_SHOT_RENDER_HYPERFRAMES_CLI_MISSING'],
  '渲染场景没准备好': ['MULTI_SHOT_RENDER_SCENE_NOT_READY', 'Error: window.__hf not ready after 45000ms'],
  '背景检查这一批没跑成': ['MULTI_SHOT_RENDER_VIDEO_BACKGROUND_BATCH_FAILED:exit-1:MULTI_SHOT_RENDER_VIDEO_BACKGROUND_SOURCE_SAMPLE_FAILED'],
  '超时': ['spawnSync node ETIMEDOUT', 'Navigation timed out after 30000 ms'],
  '进程被停掉': ['render worker exited with SIGKILL', 'killed: SIGTERM'],
  '3050 没开': ['fetch failed: connect ECONNREFUSED 127.0.0.1:3050'],
  '分段拼接后时长不对': ['拼完时长 3.100 秒，应为 3.200 秒'],
  '没改的镜头两次渲染对不上': ['没改的那一镜两次渲染对不上（画质 24.1 dB）'],
  '配乐混音没成': ['BGM_MIX_FAILED 失败：…'],
  '开头截取没成': ['LEAD_CUT_FAILED 失败：…'],
};

test('环境类的每一类：加上“不是分镜素材的问题、镜头不要动、怎么处理”，原报错照留', () => {
  assert.deepEqual(RENDER_ENV_ERRORS.map(([name]) => name).sort(), Object.keys(ENV).sort(), '表里每一类都有单测');
  for (const [kind, messages] of Object.entries(ENV)) for (const m of messages) {
    const e = explainBuildError(new Error(m));
    assert.match(e.message, new RegExp(`^渲染环境出错（${kind}`, 'u'), m);
    assert.match(e.message, /镜头和素材都不要动/u);
    assert.ok(e.message.includes(m), '原报错照留');
    assert.match(e.message, /再调一次 compose\.build/u);
  }
});

test('内容类和表外的原样交回（重新生成或按提示改就能好，不能说成“别动镜头”）', () => {
  for (const m of ['MULTI_SHOT_RENDER_CONTENT_BLACK_COVERAGE_EXCEEDED:shot_012', 'MULTI_SHOT_RENDER_CONTENT_MIDPOINT_CHECK_FAILED', 'MULTI_SHOT_RENDER_ASSET_MISSING:generated:shot_003.mp4',
    'MULTI_SHOT_RENDER_AUTHORING_SCHEMA_REJECTED', 'MULTI_SHOT_RENDER_VIDEO_BACKGROUND_SOURCE_SAMPLE_FAILED', 'MULTI_SHOT_RENDER_FAILED',
    'ffprobe 失败：moov atom not found（生成视频下载不全）', '3050 会拒（和它编译时同一套检查），还没合成：\n- shot_004 的大字超出画面',
    '合成前检查没过：\nshot_003 没有画面', '还有一份渲染没结束，等一会儿再合成', 'shot_012 的叠层文件不在了',
    'MULTI_SHOT_RENDER_CONTENT_SHOT_BLACK（渲染时 timed out 也带上了）']) {
    const e = new Error(m);
    assert.equal(explainBuildError(e), e, m);
  }
});
