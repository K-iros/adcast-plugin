# 画面颤抖检测（纯代码）：逐帧做差，看相邻帧的变化是不是“来回抖”。
# 输入 JSON：{"file": 视频, "ranges": [{"id", "start", "end"}]（帧号，可省略=整段）, "fps": 30}
# 每段算三个数（灰度、隔一个像素取一个，去掉每段头尾各 3 帧）：
#   d1 = 相邻两帧平均差的中位数，d2 = 隔一帧（t 和 t+2）平均差的中位数，ratio = d2 / d1。
#   平滑的推拉、平移、正常运动：隔一帧的差接近相邻差的 2 倍（ratio 1.5–2）；来回抖：隔一帧又回到原位，ratio 接近 1 甚至更小；
#   静止画面两个数都接近 0（只有编码噪声）。
#   jitter：d1 明显大于噪声（>0.15）且 ratio < 1.25。
import json, sys
import cv2
import numpy as np

spec = json.loads(open(sys.argv[1]).read()) if not sys.argv[1].startswith('{') else json.loads(sys.argv[1])
cap = cv2.VideoCapture(spec['file'])
total = int(cap.get(cv2.CAP_PROP_FRAME_COUNT))
ranges = spec.get('ranges') or [{'id': 'all', 'start': 0, 'end': total}]
frames = {}
need = set()
for r in ranges:
    for f in range(max(0, r['start'] + 3), min(total, r['end'] - 3)):
        need.add(f)
idx = 0
while True:
    ok, img = cap.read()
    if not ok:
        break
    if idx in need:
        g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)[::2, ::2].astype(np.float32)
        frames[idx] = g
    idx += 1
out = []
for r in ranges:
    ids = [f for f in range(max(0, r['start'] + 3), min(total, r['end'] - 3)) if f in frames]
    d1 = [float(np.mean(np.abs(frames[a] - frames[a + 1]))) for a in ids if a + 1 in frames]
    d2 = [float(np.mean(np.abs(frames[a] - frames[a + 2]))) for a in ids if a + 2 in frames]
    if len(d1) < 4 or len(d2) < 4:
        out.append({'id': r['id'], 'frames': len(ids), 'note': 'too short'})
        continue
    m1, m2 = float(np.median(d1)), float(np.median(d2))
    ratio = m2 / m1 if m1 > 1e-6 else None
    zero = sum(1 for x in d1 if x < 0.05) / len(d1)
    out.append({'id': r['id'], 'frames': len(ids), 'd1': round(m1, 3), 'd2': round(m2, 3), 'ratio': None if ratio is None else round(ratio, 2),
                'stillFrames': round(zero, 2), 'jitter': bool(m1 > 0.15 and ratio is not None and ratio < 1.25)})
print(json.dumps(out, ensure_ascii=False))
