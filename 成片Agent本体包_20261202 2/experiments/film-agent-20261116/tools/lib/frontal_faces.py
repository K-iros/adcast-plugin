# 每张图里有没有露正脸（OpenCV 自带的正脸检测器，两种都跑，取较大的那张脸）。人物参考图只取不露正脸的那一帧用。
# 用法：python3 frontal_faces.py 图1 图2 ...  → stdout JSON [{file, faces, largest}]（largest：最大那张正脸的高占画面高的比例）
import json, sys
import cv2

dets = [cv2.CascadeClassifier(cv2.data.haarcascades + n) for n in ('haarcascade_frontalface_default.xml', 'haarcascade_frontalface_alt2.xml')]
out = []
for f in sys.argv[1:]:
    img = cv2.imread(f)
    if img is None:
        out.append({'file': f, 'faces': None, 'largest': None}); continue
    g = cv2.equalizeHist(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY))
    h, w = g.shape
    faces = []
    for d in dets:
        faces += [tuple(map(int, r)) for r in d.detectMultiScale(g, scaleFactor=1.08, minNeighbors=5, minSize=(max(24, h // 14), max(24, h // 14)))]
    out.append({'file': f, 'faces': len(faces), 'largest': round(max((r[3] for r in faces), default=0) / h, 3)})
json.dump(out, sys.stdout)
