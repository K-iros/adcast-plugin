# 量画面亮度和色调（纯代码）：读 stdin 的 JSON {"frames_dir":..., "items":[{"key":..., "frames":[帧号...], "weight":秒}]}，
# 每帧缩小后转 HSV，按 key 输出平均亮度、平均饱和度、彩色像素占比、彩色像素的色相分布、暗帧占比（都 0–100）。
import json, os, sys
from PIL import Image

HUES = [('红', 0, 15), ('橙', 15, 45), ('黄', 45, 70), ('绿', 70, 160), ('青', 160, 200), ('蓝', 200, 260), ('紫', 260, 330), ('红', 330, 361)]

def tone(path):
    im = Image.open(path).convert('RGB').resize((96, 54)).convert('HSV')
    px = list(im.getdata())
    n = len(px)
    v = sum(p[2] for p in px) / n / 255 * 100
    s = sum(p[1] for p in px) / n / 255 * 100
    hist, colored = {}, 0
    for h, sat, val in px:
        if sat > 64 and val > 51:
            colored += 1
            deg = h / 255 * 360
            for name, a, b in HUES:
                if a <= deg < b:
                    hist[name] = hist.get(name, 0) + 1
                    break
    return v, s, colored / n * 100, hist

def main():
    req = json.load(sys.stdin)
    out = {}
    for item in req['items']:
        vs, ss, cs, dark, hist, k = 0, 0, 0, 0, {}, 0
        for f in item['frames']:
            p = os.path.join(req['frames_dir'], 'f%05d.jpg' % f)
            if not os.path.exists(p):
                continue
            v, s, c, h = tone(p)
            vs += v; ss += s; cs += c; k += 1
            dark += 1 if v < 25 else 0
            for name, x in h.items():
                hist[name] = hist.get(name, 0) + x
        if not k:
            continue
        total = sum(hist.values()) or 1
        out[item['key']] = {'亮度': round(vs / k, 1), '饱和度': round(ss / k, 1), '彩色像素占比': round(cs / k, 1), '暗帧占比': round(dark / k * 100, 1),
                            '色相分布': {name: round(x / total * 100, 1) for name, x in sorted(hist.items(), key=lambda kv: -kv[1])}}
    json.dump(out, sys.stdout, ensure_ascii=False)

main()
