// v3.1.2：参考图只留“裁四周纯黑边”这一步通用的输入清理；v3.0.8 专为黑边加的“黑底版式不附”和 3050 提示词里“黑色区域只是原片留边、画面铺满画幅”都撤了
// （用户：黑底居中是案例本身的做法，不要把黑边问题过拟合到整个流程里）。中性的假图（代码画的），不读真实案例，不调模型、不花钱。
import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {neutralCase, ROOT} from './fixtures/neutral-case.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-v312-'));
after(() => fs.rmSync(dir, {recursive:true, force:true}));

/** 1280×720 的假图：small 黑底上一小块（裁剩太小、不裁），textcard 黑底上三个大字（字间纯黑、不裁）。 */
function draw(name, kind) {
  const file = path.join(dir, `${name}.jpg`);
  const py = `
import cv2, numpy as np
rng = np.random.default_rng(7)
img = np.zeros((720, 1280, 3), np.uint8)
if '${kind}' == 'small':
    img[300:420, 560:740] = rng.integers(60, 200, (120, 180, 3), dtype=np.uint8)
else:
    for i in range(3): img[260:460, 300 + i * 260:300 + i * 260 + 160] = 230
cv2.imwrite('${file}', img, [cv2.IMWRITE_JPEG_QUALITY, 92])
`;
  const r = spawnSync('python3', ['-c', py], {encoding:'utf8'});
  assert.equal(r.status, 0, r.stderr);
  return file;
}

for (const kind of ['small', 'textcard']) {
  test(`黑底又裁不掉的截图（${kind === 'small' ? '黑底上一小块' : '黑底大字卡'}）照附：不裁、不跳过，处理记录照旧写“黑边”`, () => {
    const fx = neutralCase({tag:`v312-${kind}`, hdFrames:true});
    try {
      fs.copyFileSync(draw(`case-${kind}`, kind), path.join(fx.dir, 'case', 'frames', 'hd', 's001.jpg'));
      fs.writeFileSync(path.join(fx.dir, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', caseId:fx.caseId, steps:[0, 5]}}));
      // 旧的 v4 缓存记着“黑底版式”：换了缓存版本，不再按它跳过
      const refDir = path.join(fx.dir, 'tmp', 'style-ref'); fs.mkdirSync(refDir, {recursive:true});
      fs.writeFileSync(path.join(refDir, 'style-v4-s001.jpg'), 'old'); fs.writeFileSync(path.join(refDir, 'style-v4-s001.jpg.json'), JSON.stringify({黑边:{裁了:false, 黑底版式:true, 说明:'旧'}, 修补面积占比:0, 亮度:10, 饱和度:10}));
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const {caseStyleRef} = await import(${JSON.stringify(path.join(ROOT, 'tools/lib/style-ref.mjs'))}); console.log(JSON.stringify(caseStyleRef('s001')));`], {cwd:ROOT, encoding:'utf8', env:fx.env(fx.dir)});
      assert.equal(r.status, 0, r.stderr);
      const ref = JSON.parse(r.stdout.trim().split('\n').at(-1));
      assert.equal(ref.skipped, undefined, JSON.stringify(ref));
      assert.ok(ref.file && fs.existsSync(ref.file), '照附参考图');
      assert.equal(path.basename(ref.file), 'style-v7-s001.jpg', '缓存换了版本，旧 v4 的判断不再生效');
      assert.equal(ref.processed.黑边.裁了, false);
      assert.equal('黑底版式' in ref.processed.黑边, false, '不再记“黑底版式”');
    } finally { fx.cleanup(); }
  });
}

test('3050 生成库的参考图说明（v3.2 起万相官方“只借风格”写法）：只借色调和光影，不参考人物、物体、文字、构图和版式；没有“原片留边、铺满画幅”', async () => {
  const env = JSON.parse(fs.readFileSync(path.join(ROOT, 'environment.json'), 'utf8'));
  const file = path.join(path.resolve(ROOT, env.studio.root), 'pipeline-studio', 'lib', 'seedance-video.mjs'), src = fs.readFileSync(file, 'utf8');
  assert.match(src, /仅参考图\$\{[^}]+\}的色调与光影，不参考图\$\{[^}]+\}中的人物、物体、文字、构图和版式/u);
  assert.doesNotMatch(src, /原片留边|铺满整个画幅/u);
});
