# 包装预览（近似）：在镜头截图上按落地结果画出大字和贴纸，给 Agent 合成前先看排版。不是正式渲染：入场动画、阴影只近似。
# 参数 JSON：{base, out, width, elements:[{type, text, box:{x,y,w,h}(0–1000), glyph, color, stroke, font, sticker}]}
import json, sys
from PIL import Image, ImageDraw, ImageFont

spec = json.load(open(sys.argv[1], encoding='utf-8'))
im = Image.open(spec['base']).convert('RGBA')
W = spec.get('width', 960)
im = im.resize((W, round(W * im.height / im.width)))
Wpx, Hpx = im.size
draw = ImageDraw.Draw(im)
def font(path, size):
    for f in [path, '/System/Library/Fonts/PingFang.ttc']:
        try: return ImageFont.truetype(f, max(8, int(size)))
        except Exception: pass
    return ImageFont.load_default()
for e in spec['elements']:
    b = e['box']; x, y, w, h = b['x'] * Wpx / 1000, b['y'] * Hpx / 1000, b['w'] * Wpx / 1000, b['h'] * Hpx / 1000
    if e['type'] == 'sticker':
        try:
            st = Image.open(e['sticker']).convert('RGBA'); st.thumbnail((int(w), int(h)))
            im.alpha_composite(st, (int(x + (w - st.width) / 2), int(y + (h - st.height) / 2)))
        except Exception:
            draw.rectangle([x, y, x + w, y + h], outline=(255, 0, 255, 255), width=2)
        continue
    size = (e.get('glyph') or 100) * Hpx / 1000
    f = font(e.get('font'), size)
    text = e.get('text', '')
    tw = draw.textlength(text, font=f)
    while tw > w * 1.05 and size > 8:
        size *= 0.92; f = font(e.get('font'), size); tw = draw.textlength(text, font=f)
    tx, ty = x + (w - tw) / 2, y + (h - size) / 2
    draw.text((tx + size * 0.05, ty + size * 0.06), text, font=f, fill=(0, 0, 0, 170))
    draw.text((tx, ty), text, font=f, fill=e.get('color') or '#FFFFFF', stroke_width=max(1, int(size * 0.04)) if e.get('stroke') else 0, stroke_fill=e.get('stroke') or None)
# 字幕带位置（y 820 以下）画一条细线提示
draw.line([0, 0.82 * Hpx, Wpx, 0.82 * Hpx], fill=(255, 255, 255, 60), width=1)
im.convert('RGB').save(spec['out'], quality=85)
