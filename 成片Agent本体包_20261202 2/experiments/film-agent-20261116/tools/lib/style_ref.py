# 生成用的案例参考截图处理（纯代码）：裁黑边 → 去字（字幕连底整块去）→ 只把有把握的人脸羽化模糊 → 整张轻度模糊，交给万相 / Seedance 学光线、色调和质感。
# 参考图只带光线、色调、质感，不带人物、物件、版式和字；万相会把参考图几乎原样当成视频开头，所以处理不能留痕迹（黑条、方块、拉丝）。
# 裁黑边（v3.0.7）：最先做——案例画面常是“黑底中间一块画面、下面一行字幕”的版式，原样当参考，万相会把这个版式也学去（生成的视频自带大黑边）。
#   只认接近纯黑：亮度超过 24 的像素在一行（一列）里不到 2% 才算黑（和 ffmpeg cropdetect limit 24 同一个亮度线；按占比不按平均，暗的画面边不会被当成黑边裁掉）。
#   先按行找被黑缝隔开的几段内容，留亮像素最多的那段当画面（黑边里的字幕、水印是另外一小段，不跟着留）；再只在这几行里从两边往里找左右边（字幕宽也不会把画面撑宽；画面中间暗的地方不会被当成缝）。
#   这些不裁：每边不到 1%（一两像素的压缩边）；裁剩不到原图 15%（黑底字卡、黑底小贴图，黑底就是版式）；
#   裁掉的部分里亮像素超过全图的 15%（黑底上还散着不少内容：拼版、散落的字和特效，黑底是版式的一部分）；画面下面居中的一行字幕不算在里面（暗的画面亮像素少，字幕占比会显得大）。
#   框里不实（亮度超过 10 的像素在 2% 以上的行、列不到 95%：字卡的字间空隙、散落的版式中间是纯黑），说明黑底是版式本身、不是边框，不裁。
#   大字框（0–1000，按原图）换算到裁后的画面。
# 去字（v3.2）：
#   大字框：案例拆解里这一镜上屏大字的框整块修补。
#   字幕带（下方 80–97%）和左上角水印区：先找字——亮、不怎么饱和、比周围一小圈明显更白的细笔画（形态学 top-hat，大片白底、白衣服不算字；白字压在黄、粉这类亮色底上也认得出）；
#   再看字是不是压在一块底上：每个字外面一圈颜色几乎一样（≥70% 在 ΔE 20 内）、又和字差得开（ΔE ≥ 60），就是压在底上的字；
#   同一行压在底上的字，按这块底的颜色往上下找底的边：字上下都要留出底色、底不能一直连到上下很远（那是成片背景）、
#   字上下留出的底色要平（≥90% 在 ΔE 10 内：做出来的纯色底实测 0.93–1.0，画面里碰巧同色的背景 0.23–0.88），再往左右找到头（胶囊、彩条都行，颜色不写死）。
#   找到的底整块修补（连圆角和边缘一圈）；没有底的字照旧只修字和描边。
#   修补用 1/4 尺寸修好再放大回来，只替换修补区、边缘羽化：大块修补不拉丝、不留方框。
# 人脸（v3.2）：主检测用 macOS 自带的 Vision（同目录 face-detect.swift，按源码哈希编译一次缓存起来）。
#   为什么换：OpenCV 自带的检测器放宽了在毛孔动画、显微镜、波点底上大量误判（1706 打出方块），收紧到“两个检测器 + 两只眼睛”又漏掉
#   戴眼镜、低头看书、张嘴歪头、被手挡住一半的真人脸（教育案例 s029、s030、s042、s094，美妆 s048、s059、s060、s079）；
#   Vision 在四个案例 415 张截图上只框真人脸和少数表情包、卡通脸，纹理一处没误判。
#   脸宽不到画面 2% 的不管（人群里的小脸，整张 σ=6 模糊后认不出）；把握度不到 0.5 的不管。
#   本机没有 Vision（不是 macOS、没有 swiftc、编译或运行失败）时退回 OpenCV 的“有把握”做法（两个检测器认出同一处且找到眼睛），统计里“人脸检测”写明用的哪个、为什么。
#   在去字之前的画面上找（大字框修补可能盖掉半张脸）。糊法：脸框内的椭圆、边缘羽化，模糊强度跟脸宽走（σ=脸宽×0.09），颜色明暗还在，不糊成色块。
# 不宜当参考：修补 + 人脸模糊盖住的面积超过画面的 30%，剩下能学的画面太少（实看：超过三成的不是一张糊掉的大脸，就是成片的修补涂抹，万相会照着画），
#   统计里“不宜当参考”写原因，调用方换下一张同题材的。美妆案例 94 张里 20 张超过（多是贴脸特写和大字占满的镜头），旧的“修补超过 45% 才跳过”只管字不管脸。
# 用法：python3 style_ref.py <in.jpg> <out.jpg> '<json: {"boxes":[[x1,y1,x2,y2],...](0–1000), "width":1280, "sigma":6}>'  → stdout JSON 统计
import hashlib, json, os, shutil, subprocess, sys, tempfile
import cv2
import numpy as np

BLACK_LIMIT, BLACK_SHARE, MIN_SIDE, MIN_AREA, GAP, OUTSIDE, SOLID_LIMIT, SOLID = 24, 0.02, 0.01, 0.15, 0.03, 0.15, 10, 0.95

def runs_of(content, gap):
    """一维：content 是每行（列）有没有内容；把中间黑缝不超过 gap 的连成一段，返回各段 [a, b)。"""
    runs, start, last = [], None, None
    for i, c in enumerate(content):
        if not c:
            continue
        if start is None:
            start = i
        elif i - last - 1 > gap:
            runs.append((start, last + 1)); start = i
        last = i
    if start is not None:
        runs.append((start, last + 1))
    return runs

def main_run(runs, lit_mass):
    """亮像素最多那段；没有内容返回 None。"""
    return max(runs, key=lambda r: float(lit_mass[r[0]:r[1]].sum())) if runs else None

def black_borders(img):
    """四周接近纯黑的边：返回 (x, y, w, h, 说明)；不裁时 x=y=0、原宽高。"""
    h, w = img.shape[:2]
    lit = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY) > BLACK_LIMIT
    row_runs = runs_of(lit.mean(axis=1) >= BLACK_SHARE, int(GAP * h))
    rows = main_run(row_runs, lit.sum(axis=1))
    if rows is None:
        return 0, 0, w, h, '整张都接近纯黑，不裁'
    y1, y2 = rows
    band = lit[y1:y2]
    cols = np.where(band.mean(axis=0) >= BLACK_SHARE)[0]
    x1, x2 = (int(cols[0]), int(cols[-1]) + 1) if len(cols) else (0, w)
    # 画面下面居中的一行字幕（一小段、在画面下方、左右居中）不算“黑底上的别的内容”
    subtitle = 0.0
    for a, b in row_runs:
        if a >= y2 and b - a <= 0.10 * h:
            xs = np.where(lit[a:b].any(axis=0))[0]
            if len(xs) and abs((xs[0] + xs[-1]) / 2 - w / 2) <= 0.08 * w:
                subtitle += float(lit[a:b].sum())
    total = float(lit.sum())
    outside = (total - float(lit[y1:y2, x1:x2].sum()) - subtitle) / total if total else 0.0
    if outside > OUTSIDE:
        return 0, 0, w, h, f'裁掉的部分里还有 {round(outside * 100)}% 的内容（黑底上散着别的东西，黑底是版式的一部分），不裁'
    # 一两像素的压缩边不算：每边不到 1% 就不动这一边
    if y1 < MIN_SIDE * h: y1 = 0
    if h - y2 < MIN_SIDE * h: y2 = h
    if x1 < MIN_SIDE * w: x1 = 0
    if w - x2 < MIN_SIDE * w: x2 = w
    if (x1, y1, x2, y2) == (0, 0, w, h):
        return 0, 0, w, h, '没有黑边'
    area = (x2 - x1) * (y2 - y1) / (w * h)
    box = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)[y1:y2, x1:x2] > SOLID_LIMIT
    solid = min(float((box.mean(axis=0) >= BLACK_SHARE).mean()), float((box.mean(axis=1) >= BLACK_SHARE).mean()))
    if solid < SOLID:
        return 0, 0, w, h, f'框里有成片的纯黑（只有 {round(solid * 100)}% 的行列有内容，像字卡或散落的版式，黑底是版式本身），不裁'
    if area < MIN_AREA:
        return 0, 0, w, h, f'裁剩只有原图的 {round(area * 100)}%（不到 {round(MIN_AREA * 100)}%），不裁'
    return x1, y1, x2 - x1, y2 - y1, '裁掉四周黑边（黑边里的字幕不留）'


VERSION = 'v7'
# 字幕：字（亮度、饱和度、比周围亮多少）、字外一圈（ΔE、占比、和字差多少）、底（ΔE、行列占比、往上下找多远、上下留边要多平）
TEXT_V, TEXT_S, TEXT_TOPHAT = 190, 70, 50
GLYPH_DE, GLYPH_UNI, GLYPH_CONTRAST = 20, 0.7, 60
PLATE_DE, PLATE_FILL, PLATE_REACH, PLATE_FLAT = 24, 0.85, 2.0, 0.9
# 人脸：OpenCV 备用做法的最小脸宽（占画面宽）、模糊强度（σ 占脸宽）、贴脸特写那遍四周补边（占画面高）
FACE_MIN, FACE_SIGMA, FACE_PAD = 1 / 16, 0.09, 0.3
# Vision：最小脸宽（占画面宽）、最低把握度
VISION_MIN, VISION_CONF = 0.02, 0.5
HERE = os.path.dirname(os.path.abspath(__file__))
# 不宜当参考：修补 + 人脸模糊盖住的面积占比
UNFIT_AREA = 0.30

def run_around(prof, center, thr):
    """一维：包含 center、值都 ≥ thr 的连续一段 [a, b)；center 本身不够返回 None。"""
    if center < 0 or center >= len(prof) or prof[center] < thr:
        return None
    a, b = center, center + 1
    while a > 0 and prof[a - 1] >= thr:
        a -= 1
    while b < len(prof) and prof[b] >= thr:
        b += 1
    return a, b

def group_by(labels, values, n):
    """按标号分组：返回 (排好序的 values, 每组起止下标)。"""
    order = np.argsort(labels, kind='stable')
    return values[order], np.searchsorted(labels[order], np.arange(n + 1))

def subtitle_mask(img, band):
    """字幕带、水印区里要修补的地方：字和描边；压在纯色底（胶囊、彩条）上的字连底整块。返回 (mask, 找到的底)。"""
    h, w = img.shape[:2]
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    v = hsv[:, :, 2]
    k = max(9, int(0.012 * w)) | 1
    white = (v.astype(np.float32) * (255 - hsv[:, :, 1]) / 255).astype(np.uint8)  # 越白越大：白字压在亮色（黄、粉）底上也比底白得多
    tophat = cv2.morphologyEx(white, cv2.MORPH_TOPHAT, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))
    text = (((v > TEXT_V) & (hsv[:, :, 1] < TEXT_S) & (tophat > TEXT_TOPHAT)).astype(np.uint8) * 255) & band
    mask = cv2.dilate(text, np.ones((7, 7), np.uint8), iterations=2)  # 字和贴着它的描边
    plates = []
    if not text.any():
        return mask, plates
    lab = cv2.cvtColor(img, cv2.COLOR_BGR2LAB).astype(np.float32)
    # 1. 每个字外面一圈的颜色：一圈几乎一个颜色、又和字差得开，这个字就压在一块底上
    gm = cv2.dilate(text, np.ones((5, 5), np.uint8))
    n, glyph = cv2.connectedComponents(gm, connectivity=8)
    ring = (cv2.dilate(gm, np.ones((7, 7), np.uint8)) > 0) & (gm == 0)
    owner = cv2.dilate(glyph.astype(np.float32), np.ones((7, 7), np.uint8)).astype(np.int32)
    ry, rx = np.nonzero(ring)
    ring_lab, rb = group_by(owner[ry, rx], lab[ry, rx], n)
    ty, tx = np.nonzero(text)
    text_lab, tb = group_by(glyph[ty, tx], lab[ty, tx], n)
    on_plate, color, weight = np.zeros(n, bool), np.zeros((n, 3), np.float32), np.zeros(n)
    for g in range(1, n):
        c, core = ring_lab[rb[g]:rb[g + 1]], text_lab[tb[g]:tb[g + 1]]
        if len(c) < 20 or len(core) == 0:
            continue
        med = np.median(c, axis=0)
        if float(np.linalg.norm(np.median(core, axis=0) - med)) < GLYPH_CONTRAST:
            continue  # 亮点和周围差得不多（纸面、反光），不是压在底上的字
        if float((np.linalg.norm(c - med, axis=1) < GLYPH_DE).mean()) >= GLYPH_UNI:
            on_plate[g], color[g], weight[g] = True, med, len(c)
    if not on_plate.any():
        return mask, plates
    seed = (on_plate[glyph] & (text > 0)).astype(np.uint8) * 255
    seed_near = cv2.dilate(seed, np.ones((5, 5), np.uint8), iterations=2) > 0  # 字和抗锯齿边（约 4 像素）
    # 2. 压在底上的字连成行，每行找它那块底
    lines = cv2.dilate(seed, cv2.getStructuringElement(cv2.MORPH_RECT, (max(3, int(0.03 * w)), 5)))
    m, comp, stats, _ = cv2.connectedComponentsWithStats(lines, 8)
    for i in range(1, m):
        x, y, bw, bh, _a = [int(t) for t in stats[i]]
        cnt = (seed[y:y + bh, x:x + bw] > 0).sum(axis=1)
        rows_ = np.where(cnt >= 0.15 * cnt.max())[0]  # 零星几个亮点的行不算字
        ty1, ty2 = y + int(rows_[0]), y + int(rows_[-1]) + 1
        th = ty2 - ty1
        if th < 0.012 * h or th > 0.12 * h or bw < max(2 * th, 0.04 * w):
            continue  # 太矮、太高、太短的不是一行字幕
        gs = np.unique(glyph[y:y + bh, x:x + bw][comp[y:y + bh, x:x + bw] == i]); gs = gs[on_plate[gs]]
        ref = (color[gs] * weight[gs, None]).sum(axis=0) / weight[gs].sum()
        solid = (np.linalg.norm(lab - ref, axis=2) < PLATE_DE) | seed_near
        reach = int(round(PLATE_REACH * th))
        wy1, wy2 = max(0, ty1 - reach), min(h, ty2 + reach)
        rows = run_around(solid[wy1:wy2, x:x + bw].mean(axis=1), (ty1 + ty2) // 2 - wy1, PLATE_FILL)
        if rows is None:
            continue
        py1, py2 = rows[0] + wy1, rows[1] + wy1
        if (py1 == wy1 and wy1 > 0) or (py2 == wy2 and wy2 < h):
            continue  # 一直连到上下很远：是成片的同色背景，不是字幕底
        if min(ty1 - py1, py2 - ty2) < max(2, 0.08 * th):
            continue  # 字上下没留出底色：是字的描边、阴影，不是字幕底
        pad = np.r_[py1:ty1, ty2:py2]
        if float((np.linalg.norm(lab[pad, x:x + bw] - ref, axis=2) < 10).mean()) < PLATE_FLAT:
            continue  # 字上下的“底”不平：是画面里碰巧同色的地方，不是做出来的纯色底
        cols = run_around(solid[py1:py2].mean(axis=0), x + bw // 2, PLATE_FILL)
        if cols is None:
            continue
        px1, px2 = cols
        above, below = solid[max(0, py1 - th):py1, px1:px2], solid[py2:py2 + th, px1:px2]
        if (above.size == 0 or above.mean() >= 0.7) and (below.size == 0 or below.mean() >= 0.7):
            continue  # 底和上下画面分不开（就是背景本身），修了也看不出，不算
        e = int(round(0.6 * (py2 - py1)))  # 圆角两头
        box = np.zeros((h, w), bool)
        box[max(0, py1 - 2):min(h, py2 + 2), max(0, px1 - e):min(w, px2 + e)] = True
        _k, cl = cv2.connectedComponents((solid & box).astype(np.uint8), connectivity=8)
        keep = np.unique(cl[py1:py2, px1:px2]); keep = keep[keep > 0]
        pm = np.isin(cl, keep).astype(np.uint8) * 255
        cs, _ = cv2.findContours(pm, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
        cv2.drawContours(pm, cs, -1, 255, -1)
        mask |= cv2.dilate(pm, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)))  # 底的边缘一圈（抗锯齿、压缩噪点）
        plates.append({'框': [int(px1), int(py1), int(px2 - px1), int(py2 - py1)], '颜色Lab': [round(float(t)) for t in ref]})
    return mask, plates

def fill(img, mask):
    """修补：先在 1/4 尺寸上修补（大块也平滑、不拉丝），放大回来只替换修补区，边缘羽化。"""
    if not mask.any():
        return img
    h, w = img.shape[:2]
    sw, sh = max(1, w // 4), max(1, h // 4)
    small = cv2.resize(img, (sw, sh), interpolation=cv2.INTER_AREA)
    sm = cv2.dilate((cv2.resize(mask, (sw, sh), interpolation=cv2.INTER_AREA) > 0).astype(np.uint8) * 255, np.ones((3, 3), np.uint8))
    up = cv2.resize(cv2.inpaint(small, sm, 3, cv2.INPAINT_TELEA), (w, h), interpolation=cv2.INTER_CUBIC).astype(np.float32)
    hard = (mask > 0).astype(np.float32)
    a = np.maximum(cv2.GaussianBlur(hard, (0, 0), 2), hard)[:, :, None]
    return (up * a + img.astype(np.float32) * (1 - a)).clip(0, 255).astype(np.uint8)

_CASCADES = {}
def cascade(name):
    if name not in _CASCADES:
        _CASCADES[name] = cv2.CascadeClassifier(cv2.data.haarcascades + name)
    return _CASCADES[name]

def iou(a, b):
    x1, y1, x2, y2 = max(a[0], b[0]), max(a[1], b[1]), min(a[0] + a[2], b[0] + b[2]), min(a[1] + a[3], b[1] + b[3])
    i = max(0, x2 - x1) * max(0, y2 - y1)
    return i / float(a[2] * a[3] + b[2] * b[3] - i)

def eyes_in(gray, box):
    """框上部 65% 里的眼睛（两个眼睛检测器，同一只眼只算一次）。"""
    x, y, fw, fh = box
    roi = gray[y:y + int(fh * 0.65), x:x + fw]
    found = []
    if roi.size == 0:
        return found
    for name in ('haarcascade_eye.xml', 'haarcascade_eye_tree_eyeglasses.xml'):
        for e in cascade(name).detectMultiScale(roi, 1.05, 3, minSize=(max(8, fw // 10),) * 2, maxSize=(max(9, fw // 2),) * 2):
            e = tuple(int(t) for t in e)
            if all(iou(e, f) < 0.3 for f in found):
                found.append(e)
    return found

def eye_pair(eyes, fw):
    """有没有左右并排、大小相近、间距像两只眼睛的一对。"""
    for i in range(len(eyes)):
        for j in range(i + 1, len(eyes)):
            a, b = eyes[i], eyes[j]
            if max(a[2], b[2]) / min(a[2], b[2]) > 1.5:
                continue
            dx, dy = abs((a[0] + a[2] / 2) - (b[0] + b[2] / 2)), abs((a[1] + a[3] / 2) - (b[1] + b[3] / 2))
            if dy < 0.15 * fw and 0.2 * fw < dx < 0.65 * fw and dx > 0.8 * max(a[2], b[2]):
                return True
    return False

def faces_in(img):
    """一张图里有把握的人脸（框按这张图的坐标）。"""
    h, w = img.shape[:2]
    gray = cv2.equalizeHist(cv2.cvtColor(img, cv2.COLOR_BGR2GRAY))
    ms = max(24, int(w * FACE_MIN))
    hits = []
    for fam, name in (('正脸a', 'haarcascade_frontalface_default.xml'), ('正脸b', 'haarcascade_frontalface_alt.xml'),
                      ('正脸c', 'haarcascade_frontalface_alt2.xml'), ('侧脸', 'haarcascade_profileface.xml')):
        for flip in ((False, True) if fam == '侧脸' else (False,)):
            g = cv2.flip(gray, 1) if flip else gray
            rects, counts = cascade(name).detectMultiScale2(g, scaleFactor=1.05, minNeighbors=3, minSize=(ms, ms))
            for (x, y, fw, fh), k in zip(rects, counts):
                hits.append((fam, (int(w - x - fw) if flip else int(x), int(y), int(fw), int(fh)), int(k)))
    groups = []
    for fam, box, k in sorted(hits, key=lambda t: -t[2]):
        for g in groups:
            if iou(g['框'], box) >= 0.3:
                g['检测器'][fam] = max(g['检测器'].get(fam, 0), k)
                break
        else:
            groups.append({'框': box, '检测器': {fam: k}})
    faces = []
    for g in groups:
        eyes = eyes_in(gray, g['框'])
        n, total, best = len(g['检测器']), sum(g['检测器'].values()), max(g['检测器'].values())
        if (n >= 2 and (len(eyes) >= 2 or (eyes and total >= 20))) or (best >= 10 and eye_pair(eyes, g['框'][2])):
            faces.append({**g, '眼睛': len(eyes)})
    return faces

def opencv_faces(img):
    """有把握的人脸：[{框, 检测器, 眼睛}]。找两遍：原图（小脸）；四周各补 30% 边、缩一半（贴脸特写：脸比画面还大、额头下巴出了画，原图上检测器认不出）。"""
    h, w = img.shape[:2]
    p = int(FACE_PAD * h)
    big = cv2.resize(cv2.copyMakeBorder(img, p, p, p, p, cv2.BORDER_REPLICATE), None, fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA)
    found = faces_in(img) + [{**f, '框': (f['框'][0] * 2 - p, f['框'][1] * 2 - p, f['框'][2] * 2, f['框'][3] * 2)} for f in faces_in(big)]
    faces = []
    for f in sorted(found, key=lambda f: -f['框'][2]):  # 两遍认出同一张脸，留大的框
        x, y, fw, fh = f['框']
        if x + fw <= 0 or y + fh <= 0 or x >= w or y >= h:
            continue  # 整块在补的边里
        cx, cy = x + fw / 2, y + fh / 2
        if all(iou(f['框'], g['框']) < 0.3 and not (g['框'][0] <= cx <= g['框'][0] + g['框'][2] and g['框'][1] <= cy <= g['框'][1] + g['框'][3]) for g in faces):
            faces.append(f)  # 和已留下的大框是同一张脸（重叠多，或中心落在大框里）就不再算
    return faces

def vision_tool(work_dir):
    """Vision 人脸检测小程序：先找同目录 bin/ 里预编译的，再找这次的工作目录里编译过的，都没有就用 swiftc 编译到工作目录（按源码哈希命名，源码改了自动重编）。返回 (路径, 不能用的原因)。"""
    src = os.path.join(HERE, 'face-detect.swift')
    if sys.platform != 'darwin':
        return None, '不是 macOS'
    try:
        tag = hashlib.sha256(open(src, 'rb').read()).hexdigest()[:12]
    except OSError:
        return None, '缺 face-detect.swift'
    for cand in (os.path.join(HERE, 'bin', f'face-detect-{tag}'), os.path.join(work_dir, f'.face-detect-{tag}')):
        if os.access(cand, os.X_OK):
            return cand, None
    swiftc = shutil.which('swiftc')
    if not swiftc:
        return None, '本机没有 swiftc'
    out = os.path.join(work_dir, f'.face-detect-{tag}')
    tmp = f'{out}.build-{os.getpid()}'
    try:
        r = subprocess.run([swiftc, '-O', src, '-o', tmp], capture_output=True, text=True, timeout=600)
    except (OSError, subprocess.TimeoutExpired) as e:
        return None, f'编译失败：{e}'
    if r.returncode != 0 or not os.path.exists(tmp):
        return None, '编译失败：' + (r.stderr or '').strip()[-160:]
    os.replace(tmp, out)
    return out, None

def vision_faces(views, work_dir, size):
    """Vision 找到的人脸：[{框, 检测器}]，框换算到处理画面（宽高 size）的坐标；用不了返回 (None, 原因)。
    views：[(图, 换算)]，换算把这张图上的框 (x, y, w, h) 变成处理画面上的框。一张画面找两遍：处理画面（裁黑边、缩放后）和原图——
    裁剩一小块再放大的画面发虚，Vision 认不出（教育案例 s042：432×361 放大到 1280）；原图上能认出就换算过来。"""
    tool, why = vision_tool(work_dir)
    if not tool:
        return None, why
    files = []
    try:
        for view, _ in views:
            fd, tmp = tempfile.mkstemp(suffix='.png', dir=work_dir)
            os.close(fd)
            cv2.imwrite(tmp, view)
            files.append(tmp)
        r = subprocess.run([tool, *files], capture_output=True, text=True, timeout=120)
        lines = [json.loads(l) for l in (r.stdout or '').strip().split('\n') if l.strip()] if r.returncode == 0 else []
    except (OSError, ValueError, subprocess.TimeoutExpired) as e:
        return None, f'运行失败：{e}'
    finally:
        for f in files:
            try:
                os.remove(f)
            except OSError:
                pass
    if len(lines) != len(views) or any(l.get('error') for l in lines):
        return None, '运行失败：' + str(next((l.get('error') for l in lines if l.get('error')), (r.stderr or '')[-160:]))
    W, H = size
    faces = []
    for (view, to_out), got in zip(views, lines):
        vh, vw = view.shape[:2]
        for f in got.get('faces', []):
            if f.get('conf', 1) < VISION_CONF:
                continue
            box = (f['x'] * vw, f['y'] * vh, f['w'] * vw, f['h'] * vh)
            x, y, fw, fh = to_out(box) if to_out else box
            if fw < VISION_MIN * W or x + fw <= 0 or y + fh <= 0 or x >= W or y >= H:
                continue  # 换算后太小，或整块落在裁掉的黑边里
            box = (int(x), int(y), int(fw), int(fh))
            if all(iou(box, g['框']) < 0.3 for g in faces):
                faces.append({'框': box, '检测器': {'Vision': round(f.get('conf', 1), 2)}})
    return faces, None

def find_faces(img, work_dir, original=None):
    """要糊的人脸和用的哪个检测：先 Vision（处理画面 + 原图各找一遍），用不了退回 OpenCV 的有把握做法。original=(原图, 换算)。
    环境变量 STYLE_REF_FACE_DETECTOR=opencv 直接用备用做法（单测核备用路径、Vision 出问题时临时切换）。"""
    if os.environ.get('STYLE_REF_FACE_DETECTOR') == 'opencv':
        return opencv_faces(img), 'OpenCV 备用做法（STYLE_REF_FACE_DETECTOR=opencv 指定）'
    h, w = img.shape[:2]
    faces, why = vision_faces([(img, None)] + ([original] if original else []), work_dir, (w, h))
    if faces is not None:
        return faces, 'Vision'
    return opencv_faces(img), f'OpenCV 备用做法（Vision 用不了：{why}）'

def blur_faces(img, faces):
    """脸框内的椭圆羽化模糊（σ 跟脸宽走）；返回 (图, 每个像素模糊了多少 0–1)。"""
    h, w = img.shape[:2]
    out, alpha = img.copy(), np.zeros((h, w), np.float32)
    for f in faces:
        x, y, fw, fh = f['框']
        cx, cy, ax, ay = x + fw / 2, y + fh * 0.45, fw * 0.55, fh * 0.70
        a = np.zeros((h, w), np.float32)
        cv2.ellipse(a, (int(cx), int(cy)), (int(ax), int(ay)), 0, 0, 360, 1.0, -1)
        a = np.clip(cv2.GaussianBlur(a, (0, 0), max(2.0, fw * 0.08)) * 1.6, 0, 1)
        sigma = max(4.0, fw * FACE_SIGMA)
        pad = int(3 * sigma + max(ax, ay))
        x1, y1, x2, y2 = max(0, int(cx - pad)), max(0, int(cy - pad)), min(w, int(cx + pad)), min(h, int(cy + pad))
        roi = out[y1:y2, x1:x2].astype(np.float32)
        aa = a[y1:y2, x1:x2, None]
        out[y1:y2, x1:x2] = (cv2.GaussianBlur(roi, (0, 0), sigma) * aa + roi * (1 - aa)).clip(0, 255).astype(np.uint8)
        alpha = np.maximum(alpha, a)
    return out, alpha

def main(src, out, opts):
    o = json.loads(opts or '{}')
    img = cv2.imread(src)
    if img is None:
        raise SystemExit('读不到图')
    width = int(o.get('width', 1280))
    oh, ow = img.shape[:2]
    cx, cy, cw, ch, why = black_borders(img)
    cropped = (cw, ch) != (ow, oh)
    if cropped:
        img = img[cy:cy + ch, cx:cx + cw]
    crop = {'裁了': cropped, '原图': [ow, oh], '留下': [cx, cy, cw, ch], '留下面积占比': round(cw * ch / (ow * oh), 3), '说明': why}
    h0, w0 = img.shape[:2]
    original = cv2.imread(src)
    k = width / w0
    to_out = lambda b: ((b[0] - cx) * k, (b[1] - cy) * k, b[2] * k, b[3] * k)  # 原图上的框 → 裁黑边、缩放后的画面
    img = cv2.resize(img, (width, int(round(h0 * width / w0))), interpolation=cv2.INTER_AREA)
    h, w = img.shape[:2]
    mask = np.zeros((h, w), np.uint8)
    # 1. 拆解里的大字框：整块修补（框四周放大一点，描边和阴影一起去掉）
    boxes = 0
    for b in o.get('boxes', []):
        # 框按原图 0–1000，换算到裁后的画面；整块落在黑边里的不用修补
        px = [b[0] / 1000 * ow - cx, b[1] / 1000 * oh - cy, b[2] / 1000 * ow - cx, b[3] / 1000 * oh - cy]
        if px[2] <= 0 or px[3] <= 0 or px[0] >= cw or px[1] >= ch:
            continue
        x1, y1, x2, y2 = [int(max(0, min(cw if i % 2 == 0 else ch, v)) / (cw if i % 2 == 0 else ch) * (w if i % 2 == 0 else h)) for i, v in enumerate(px)]
        pad = int(0.012 * w)
        cv2.rectangle(mask, (max(0, x1 - pad), max(0, y1 - pad)), (min(w - 1, x2 + pad), min(h - 1, y2 + pad)), 255, -1)
        boxes += 1
    # 2. 底部字幕带、左上角水印区：字和描边；压在纯色底上的字连底整块
    band = np.zeros_like(mask)
    band[int(0.80 * h):int(0.97 * h), int(0.08 * w):int(0.92 * w)] = 255
    band[0:int(0.12 * h), 0:int(0.30 * w)] = 255
    sub, plates = subtitle_mask(img, band)
    mask = cv2.bitwise_or(mask, sub)
    covered = float((mask > 0).mean())
    # 3. 人脸：在修补前的画面上找（大字框修补会盖掉半张脸，找不到了），修补后再糊；Vision 为主，椭圆羽化
    faces, detector = find_faces(img, os.path.dirname(os.path.abspath(out)) or '.', (original, to_out))
    img = fill(img, mask)
    img, alpha = blur_faces(img, faces)
    sigma = float(o.get('sigma', 6))
    if sigma > 0:
        img = cv2.GaussianBlur(img, (0, 0), sigma)
    cv2.imwrite(out, img, [cv2.IMWRITE_JPEG_QUALITY, 90])
    blurred = float((alpha > 0.5).mean())
    touched = float(((mask > 0) | (alpha > 0.5)).mean())
    unfit = None
    if touched > UNFIT_AREA:
        unfit = f'修补和人脸模糊盖住了画面的 {round(touched * 100)}%（超过 {round(UNFIT_AREA * 100)}%），剩下能学光线、色调、质感的画面太少'
    v = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    json.dump({'处理版本': VERSION, '黑边': crop, '大字框': boxes, '字幕底': len(plates), '修补面积占比': round(covered, 3),
               '人脸': len(faces), '人脸检测': detector, '模糊面积占比': round(blurred, 3), '处理面积占比': round(touched, 3), '不宜当参考': unfit,
               '亮度': round(float(v[:, :, 2].mean())), '饱和度': round(float(v[:, :, 1].mean()))}, sys.stdout, ensure_ascii=False)

if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2], sys.argv[3] if len(sys.argv) > 3 else '{}')
