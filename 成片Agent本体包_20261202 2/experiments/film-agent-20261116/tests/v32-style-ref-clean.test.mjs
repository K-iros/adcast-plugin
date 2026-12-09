// v3.2：画风参考图处理不留痕迹——字幕连底（黑胶囊、彩条）整块去掉；人脸用 Vision 找（备用 OpenCV 只糊有把握的）、椭圆羽化不打方块；修补和模糊盖住太多的标“不宜当参考”。
// 中性的假图（代码画的），不读真实案例；只调 tools/lib/style_ref.py，不调模型、不花钱。
import test, {after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const LIB = path.join(ROOT, 'tools/lib');
const SCRIPT = path.join(LIB, 'style_ref.py');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-v32-styleref-'));
after(() => fs.rmSync(dir, {recursive:true, force:true}));

const py = code => {
  const r = spawnSync('python3', ['-c', code], {encoding:'utf8'});
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};

// 1280×720 的底图：左右蓝到橙、上下明暗渐变，加一点噪点（像一张普通画面）；kind 决定字幕怎么画。
const BASE = `
import cv2, numpy as np
rng = np.random.default_rng(3)
h, w = 720, 1280
xs = np.linspace(0, 1, w)[None, :, None]; ys = np.linspace(0, 1, h)[:, None, None]
img = (np.array([200, 120, 60]) * (1 - xs) + np.array([60, 140, 220]) * xs) * (0.75 + 0.35 * ys)
img = np.clip(img + rng.normal(0, 6, (h, w, 3)), 0, 255).astype(np.uint8)
def capsule(x1, y1, x2, y2, color):
    r = (y2 - y1) // 2
    cv2.rectangle(img, (x1 + r, y1), (x2 - r, y2), color, -1)
    cv2.circle(img, (x1 + r, y1 + r), r, color, -1, cv2.LINE_AA); cv2.circle(img, (x2 - r, y1 + r), r, color, -1, cv2.LINE_AA)
def words(x, y, outline=None):
    if outline is not None:
        cv2.putText(img, 'Sample subtitle text', (x, y), cv2.FONT_HERSHEY_SIMPLEX, 1.25, outline, 8, cv2.LINE_AA)
    cv2.putText(img, 'Sample subtitle text', (x, y), cv2.FONT_HERSHEY_SIMPLEX, 1.25, (250, 250, 250), 3, cv2.LINE_AA)
`;

function draw(name, body) {
  const file = path.join(dir, `${name}.jpg`);
  py(`${BASE}\n${body}\ncv2.imwrite(${JSON.stringify(file)}, img, [cv2.IMWRITE_JPEG_QUALITY, 92])`);
  return file;
}
const run = (file, boxes = [], env = {}) => {
  const out = `${file}.out.jpg`;
  const r = spawnSync('python3', [SCRIPT, file, out, JSON.stringify({boxes, width:1280, sigma:6})], {encoding:'utf8', env:{...process.env, ...env}});
  assert.equal(r.status, 0, r.stderr);
  return {st:JSON.parse(r.stdout), out};
};
/** 输出图里 [x1,y1,x2,y2]（按 1280×720）这块：暗像素占比、离某个颜色 ΔE<20 的占比。 */
const region = (out, box, bgr = [0, 0, 0]) => JSON.parse(py(`
import cv2, numpy as np, json
im = cv2.imread(${JSON.stringify(out)}); x1, y1, x2, y2 = ${JSON.stringify(box)}
roi = im[y1:y2, x1:x2]
v = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)[:, :, 2]
lab = cv2.cvtColor(roi, cv2.COLOR_BGR2LAB).astype(float)
ref = cv2.cvtColor(np.uint8([[${JSON.stringify(bgr)}]]), cv2.COLOR_BGR2LAB).astype(float)[0, 0]
print(json.dumps({'dark': float((v < 50).mean()), 'near': float((np.linalg.norm(lab - ref, axis=2) < 20).mean())}))
`));

const CAPSULE = [330, 600, 950, 666];   // 字幕胶囊（底部正中）
const FIELDS = ['处理版本', '黑边', '大字框', '字幕底', '修补面积占比', '人脸', '人脸检测', '模糊面积占比', '处理面积占比', '不宜当参考', '亮度', '饱和度'];

test('字幕是黑色胶囊底白字：连底整块修补，输出里底部正中不再留黑块', () => {
  const src = draw('black-capsule', `capsule(${CAPSULE.join(', ')}, (12, 12, 12)); words(420, 646)`);
  const before = region(src, CAPSULE);
  assert.ok(before.dark > 0.5, `原图胶囊是黑的：${JSON.stringify(before)}`);
  const {st, out} = run(src);
  assert.equal(st.字幕底, 1, JSON.stringify(st));
  const after_ = region(out, CAPSULE);
  assert.ok(after_.dark < 0.02, `修补后胶囊位置不再有黑块：${JSON.stringify(after_)}`);
});

test('彩色字幕底（整条彩条、胶囊）也整块去掉，颜色不写死', () => {
  for (const [name, color, shape] of [['red-bar', [40, 40, 200], 'bar'], ['teal-capsule', [150, 140, 20], 'capsule'], ['yellow-bar', [20, 200, 230], 'bar']]) {
    const body = shape === 'bar' ? `cv2.rectangle(img, (0, 600), (1279, 666), ${JSON.stringify(color)}, -1); words(420, 646)` : `capsule(${CAPSULE.join(', ')}, ${JSON.stringify(color)}); words(420, 646)`;
    const src = draw(name, body);
    const box = shape === 'bar' ? [0, 600, 1280, 666] : CAPSULE;
    assert.ok(region(src, box, color).near > 0.6, `${name} 原图有这块底`);
    const {st, out} = run(src);
    assert.ok(st.字幕底 >= 1, `${name}：${JSON.stringify(st)}`);
    const left = region(out, box, color).near;
    assert.ok(left < 0.05, `${name} 修补后这块底的颜色不再成片：${left}`);
  }
});

test('没有底的字幕（白字加深色描边、直接压在画面上）照旧只修字：不认成字幕底、修补面积小', () => {
  const {st} = run(draw('outline-only', 'words(420, 646, outline=(20, 20, 20))'));
  assert.equal(st.字幕底, 0, JSON.stringify(st));
  assert.ok(st.修补面积占比 > 0 && st.修补面积占比 < 0.05, `只修字和描边：${st.修补面积占比}`);
});

test('没有人脸的纹理图不打模糊（波点、气泡、细胞一类的纹理）', () => {
  const textures = {
    dots: `img[:] = (235, 235, 240)
for y in range(20, 720, 46):
    for x in range(20 + (y // 46 % 2) * 23, 1280, 46): cv2.circle(img, (x, y), 7, (190, 190, 200), -1, cv2.LINE_AA)`,
    bubbles: `img[:] = (180, 170, 230)
for i in range(160):
    x, y, r = int(rng.integers(0, 1280)), int(rng.integers(0, 720)), int(rng.integers(18, 60))
    cv2.circle(img, (x, y), r, (120, 110, 200), 2, cv2.LINE_AA); cv2.circle(img, (x - r // 3, y - r // 3), max(2, r // 6), (250, 250, 255), -1, cv2.LINE_AA)
    cv2.circle(img, (x + r // 4, y + r // 5), max(2, r // 7), (60, 40, 120), -1, cv2.LINE_AA)`,
    pores: `img[:] = (170, 180, 225)
for i in range(900):
    x, y = int(rng.integers(0, 1280)), int(rng.integers(0, 720)); cv2.ellipse(img, (x, y), (int(rng.integers(3, 9)), int(rng.integers(2, 6))), 0, 0, 360, (90, 90, 150), -1, cv2.LINE_AA)
img = cv2.GaussianBlur(img, (0, 0), 1.2)`,
  };
  for (const [name, body] of Object.entries(textures)) {
    const file = draw(`texture-${name}`, body);
    for (const env of [{}, {STYLE_REF_FACE_DETECTOR:'opencv'}]) {   // 主检测（macOS 上是 Vision）和备用做法都不能在纹理上打模糊
      const {st} = run(file, [], env);
      assert.equal(st.人脸, 0, `${name}（${st.人脸检测}）：${JSON.stringify(st)}`);
      assert.equal(st.模糊面积占比, 0, name);
    }
  }
});

test('人脸检测：macOS 上用 Vision（预编译的小程序或现编），统计写明用的哪个；指定备用做法时写明是备用', () => {
  const file = draw('detector', '');
  const main = run(file).st, backup = run(file, [], {STYLE_REF_FACE_DETECTOR:'opencv'}).st;
  if (process.platform === 'darwin') assert.equal(main.人脸检测, 'Vision', JSON.stringify(main));
  else assert.match(main.人脸检测, /^OpenCV 备用做法（Vision 用不了：/u);
  assert.match(backup.人脸检测, /^OpenCV 备用做法（STYLE_REF_FACE_DETECTOR=opencv 指定）/u);
});

test('人脸模糊是羽化的椭圆：框中心糊满、下面两个框角几乎不动、框边上深浅不一、从里到外渐变，不打方块', () => {
  const r = JSON.parse(py(`
import sys, json, cv2, numpy as np
sys.path.insert(0, ${JSON.stringify(LIB)})
import style_ref as s
rng = np.random.default_rng(5)
img = rng.integers(0, 255, (720, 1280, 3), dtype=np.uint8)
out, alpha = s.blur_faces(img, [{'框': (440, 160, 400, 400)}])
x, y, w, h = 440, 160, 400, 400
border = np.concatenate([alpha[y, x:x + w], alpha[y + h - 1, x:x + w], alpha[y:y + h, x], alpha[y:y + h, x + w - 1]])
steps = np.abs(np.diff(alpha[y + int(h * 0.45), x - 40:x + w + 40]))
print(json.dumps({'center': float(alpha[y + int(h * 0.45), x + w // 2]), 'bottomCorners': [float(alpha[y + h - 3, x + 2]), float(alpha[y + h - 3, x + w - 3])],
  'borderSpread': float(border.max() - border.min()), 'maxStep': float(steps.max()), 'outside': float(alpha[:, :x - 120].max()),
  'changedCorner': float(np.abs(out[y + h - 6:y + h, x:x + 6].astype(int) - img[y + h - 6:y + h, x:x + 6]).mean())}))
`));
  assert.ok(r.center > 0.99, `框中心糊满：${r.center}`);
  assert.ok(r.bottomCorners.every(v => v < 0.2), `下面两个框角几乎不动（椭圆不是方块）：${r.bottomCorners}`);
  assert.ok(r.borderSpread > 0.5, `框边上有的地方糊满、有的地方几乎不动（方块会整圈一样）：${r.borderSpread}`);
  assert.ok(r.maxStep < 0.1, `边缘渐变、没有硬边：${r.maxStep}`);
  assert.ok(r.outside < 0.01, `框外远处基本不动：${r.outside}`);
  assert.ok(r.changedCorner < 20, `框角像素基本不变：${r.changedCorner}`);
});

test('修补和模糊盖住太多：“不宜当参考”写原因；正常画面是 null；输出字段齐全', () => {
  const src = draw('plain', '');
  const ok = run(src).st;
  assert.deepEqual(FIELDS.filter(k => !(k in ok)), [], `字段齐全：${Object.keys(ok)}`);
  assert.equal(ok.不宜当参考, null);
  assert.equal(ok.处理版本, 'v7');
  for (const k of ['修补面积占比', '模糊面积占比', '处理面积占比']) assert.ok(ok[k] >= 0 && ok[k] <= 1, k);
  const big = run(src, [[0, 0, 1000, 600]]).st;   // 大字框盖住上面六成
  assert.ok(big.处理面积占比 >= 0.6, JSON.stringify(big));
  assert.match(String(big.不宜当参考), /盖住了画面的 \d+%/u);
  assert.deepEqual(FIELDS.filter(k => !(k in big)), []);
});
