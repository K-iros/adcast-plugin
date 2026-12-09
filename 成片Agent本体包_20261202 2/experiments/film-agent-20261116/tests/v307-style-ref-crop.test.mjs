// v3.0.7：画风参考图先裁四周纯黑边（万相会把“黑底中间一块画面”的版式也学去，生成的视频自带黑边）。
// 中性的假图（代码画的），不读真实案例；只调 tools/lib/style_ref.py 和 caseStyleRef，不调模型、不花钱。
import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {neutralCase} from './fixtures/neutral-case.mjs';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-v307-'));
after(() => fs.rmSync(dir, {recursive:true, force:true}));

/** 画一张 1280×720 的假图：kind 见下；返回文件路径。 */
function draw(name, kind) {
  const file = path.join(dir, `${name}.jpg`);
  const py = `
import cv2, numpy as np
rng = np.random.default_rng(7)
img = np.zeros((720, 1280, 3), np.uint8)
def picture(x, y, w, h, lo=60, hi=200):
    img[y:y+h, x:x+w] = rng.integers(lo, hi, (h, w, 3), dtype=np.uint8)
kind = '${kind}'
if kind == 'letterbox':        # 黑底中间一块画面，下面一行白字幕（字幕在黑边里）
    picture(340, 80, 600, 400)
    for i in range(10): img[560:600, 470 + i * 36:470 + i * 36 + 26] = 235
elif kind == 'letterbox-box':  # 同上，画面里压着一块白字（大字框要换算到裁后的画面）
    picture(340, 80, 600, 400); img[200:260, 500:780] = 240
elif kind == 'dark':           # 偏暗、但四周不是纯黑
    picture(0, 0, 1280, 720, 26, 60)
elif kind == 'small':          # 黑底上一小块（裁剩太小）
    picture(560, 300, 180, 120)
elif kind == 'textcard':       # 黑底上三个大字，字中间是纯黑空隙
    for i in range(3): img[260:460, 300 + i * 260:300 + i * 260 + 160] = 230
cv2.imwrite('${file}', img, [cv2.IMWRITE_JPEG_QUALITY, 92])
`;
  const r = spawnSync('python3', ['-c', py], {encoding:'utf8'});
  assert.equal(r.status, 0, r.stderr);
  return file;
}
const run = (file, boxes = []) => {
  const r = spawnSync('python3', [path.join(ROOT, 'tools/lib/style_ref.py'), file, `${file}.out.jpg`, JSON.stringify({boxes, width:1280, sigma:6})], {encoding:'utf8'});
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
};
const near = (a, b, tol = 4) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

test('黑底中间一块画面：裁到画面（黑边里的字幕不留），处理记录写裁了、留下多大；输出没有黑边', () => {
  const st = run(draw('letterbox', 'letterbox'));
  assert.equal(st.黑边.裁了, true, JSON.stringify(st.黑边));
  assert.ok(near(st.黑边.留下, [340, 80, 600, 400]), JSON.stringify(st.黑边.留下));
  const size = spawnSync('python3', ['-c', `import cv2; im = cv2.imread('${path.join(dir, 'letterbox.jpg.out.jpg')}'); print(im.shape[1], im.shape[0], int(im[:8].mean()), int(im[-8:].mean()))`], {encoding:'utf8'}).stdout.trim().split(' ').map(Number);
  assert.equal(size[0], 1280); assert.ok(Math.abs(size[1] - 853) <= 6, `按画面比例缩放：${size}`);
  assert.ok(size[2] > 40 && size[3] > 40, `上下边不再是黑的：${size}`);
});

test('偏暗但四周不是纯黑：不裁', () => {
  const st = run(draw('dark', 'dark'));
  assert.equal(st.黑边.裁了, false); assert.match(st.黑边.说明, /没有黑边/u);
});

test('黑底上一小块：裁剩太小不裁；黑底大字卡（字间是纯黑）：黑底是版式本身，不裁', () => {
  const small = run(draw('small', 'small'));
  assert.equal(small.黑边.裁了, false); assert.match(small.黑边.说明, /裁剩只有原图的 \d+%/u);
  const card = run(draw('textcard', 'textcard'));
  assert.equal(card.黑边.裁了, false, JSON.stringify(card.黑边)); assert.match(card.黑边.说明, /版式/u);
});

test('大字框（按原图 0–1000）换算到裁后的画面：画面里的框照样修补，整块落在黑边里的框不用', () => {
  const file = draw('lb-box', 'letterbox-box');
  const inside = run(file, [[500 / 1280 * 1000, 200 / 720 * 1000, 780 / 1280 * 1000, 260 / 720 * 1000]]);
  assert.equal(inside.大字框, 1); assert.ok(inside.修补面积占比 > 0.03, String(inside.修补面积占比));
  const outside = run(file, [[50, 900, 200, 980]]);
  assert.equal(outside.大字框, 0);
});

test('caseStyleRef：参考图缓存换成 style-v7-<镜头>（不用旧的 style-v2–v6 缓存），处理记录里有“黑边”', () => {
  const fx = neutralCase({tag:'v307', hdFrames:true});
  fs.copyFileSync(draw('case-s001', 'letterbox'), path.join(fx.dir, 'case', 'frames', 'hd', 's001.jpg'));
  fs.writeFileSync(path.join(fx.dir, 'task.json'), JSON.stringify({task:{playbook:'case-0to1', caseId:fx.caseId, steps:[0, 5]}}));
  const refDir = path.join(fx.dir, 'tmp', 'style-ref');
  fs.mkdirSync(refDir, {recursive:true});
  fs.writeFileSync(path.join(refDir, 'style-v2-s001.jpg'), 'old'); fs.writeFileSync(path.join(refDir, 'style-v2-s001.jpg.json'), JSON.stringify({修补面积占比:0, 亮度:10, 饱和度:10}));
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const {caseStyleRef} = await import(${JSON.stringify(path.join(ROOT, 'tools/lib/style-ref.mjs'))}); console.log(JSON.stringify(caseStyleRef('s001')));`], {cwd:ROOT, encoding:'utf8', env:fx.env(fx.dir)});
  assert.equal(r.status, 0, r.stderr);
  const ref = JSON.parse(r.stdout.trim().split('\n').at(-1));
  assert.equal(path.basename(ref.file), 'style-v7-s001.jpg');
  assert.equal(ref.processed.黑边.裁了, true);
  assert.ok(fs.existsSync(path.join(refDir, 'style-v7-s001.jpg.json')));
  fx.cleanup();
});
