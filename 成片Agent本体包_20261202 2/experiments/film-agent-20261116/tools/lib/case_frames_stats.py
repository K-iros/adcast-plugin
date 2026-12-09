# 案例画面段的代码测量（案例合成拆解用）：用原片每 0.1 秒一帧的截图，量每个画面段动不动、是不是纯色。
# 输入 JSON：{"framesDir": 目录（f00001.jpg = 第 0 秒）, "segments": [{"id", "from", "to"}]}（秒）
# 输出：每段 {id, frames, motion（相邻帧平均差的中位数，灰度 160×90）, motionP75, edgeMotion（只量画面外圈：去掉中间 60%×60%，大字多在中间，入场动画不算进来）,
#        edgeChanged（外圈里明显变了的像素占比的中位数：局部在动的视频，比如录屏角落的人像窗口，平均差不大但这一项不为零）,
#        solidShare（和中位颜色接近的像素占比，取段中间一帧）, color（中位颜色 #rrggbb）, brightness}
# 判定阈值不在这里定，见 tools/lib/case-composition.mjs。
import json, os, sys
import cv2
import numpy as np

spec = json.loads(open(sys.argv[1]).read())
d = spec['framesDir']
def frame(i):
    f = os.path.join(d, 'f%05d.jpg' % max(1, i))
    if not os.path.exists(f):
        return None
    return cv2.imread(f)
out = []
for seg in spec['segments']:
    a, b = int(round(seg['from'] * 10)) + 1, int(round(seg['to'] * 10))
    if b <= a:
        b = a + 1
    # 段的头尾各让开一帧（切点附近的过渡帧不算）
    idx = list(range(a + 1, b)) if b - a > 3 else list(range(a, b + 1))
    grays, mid = [], None
    for k, i in enumerate(idx):
        img = frame(i)
        if img is None:
            continue
        small = cv2.resize(img, (160, 90), interpolation=cv2.INTER_AREA)
        grays.append(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY).astype(np.float32))
        if k == len(idx) // 2:
            mid = small
    diffs = [float(np.mean(np.abs(grays[j + 1] - grays[j]))) for j in range(len(grays) - 1)]
    ring = np.ones((90, 160), dtype=bool); ring[18:72, 32:128] = False
    edge = [float(np.mean(np.abs(grays[j + 1] - grays[j])[ring])) for j in range(len(grays) - 1)]
    changed = [float((np.abs(grays[j + 1] - grays[j])[ring] > 12).mean()) for j in range(len(grays) - 1)]
    row = {'id': seg['id'], 'frames': len(grays)}
    if diffs:
        row['motion'] = round(float(np.median(diffs)), 3)
        row['motionP75'] = round(float(np.percentile(diffs, 75)), 3)
        row['edgeMotion'] = round(float(np.median(edge)), 3)
        row['edgeChanged'] = round(float(np.median(changed)), 4)
    if mid is not None:
        px = mid.reshape(-1, 3).astype(np.float32)
        med = np.median(px, axis=0)
        dist = np.sqrt(((px - med) ** 2).sum(axis=1))
        row['solidShare'] = round(float((dist < 30).mean()), 3)
        b_, g_, r_ = [int(v) for v in med]
        row['color'] = '#%02x%02x%02x' % (r_, g_, b_)
        row['brightness'] = round(float(cv2.cvtColor(mid, cv2.COLOR_BGR2GRAY).mean()), 1)
    out.append(row)
print(json.dumps(out, ensure_ascii=False))
