# 判断贴纸是“抠图”还是“带底方图”（纯代码）：stdin 每行一个图片路径，输出 JSON {路径: {"透明占比": 0–100, "四角透明": 几个}}。
# 只看图片本身有没有透明背景：jpg 和没有透明通道的图都算没有透明；gif / webp 取第一帧。
import json, sys
from PIL import Image

out = {}
for line in sys.stdin:
    p = line.strip()
    if not p:
        continue
    try:
        im = Image.open(p)
        im.seek(0)
        im = im.convert('RGBA')
        w, h = im.size
        a = im.getchannel('A').resize((64, 64))
        px = list(a.getdata())
        clear = sum(1 for x in px if x < 16) / len(px) * 100
        corners = sum(1 for xy in [(0, 0), (w - 1, 0), (0, h - 1), (w - 1, h - 1)] if im.getpixel(xy)[3] < 16)
        out[p] = {'透明占比': round(clear, 1), '四角透明': corners}
    except Exception as e:
        out[p] = {'错误': str(e)[:80]}
json.dump(out, sys.stdout, ensure_ascii=False)
