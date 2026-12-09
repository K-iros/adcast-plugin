# 案例合成拆解抽检图：上面是这一镜的截图条，下面逐行写拆解（给人对着截图看拆得对不对）。
# 参数 JSON：{"strip": 截图条, "title": 标题, "lines": [每行文字], "out": 输出 jpg}
import json, sys, textwrap
from PIL import Image, ImageDraw, ImageFont

spec = json.load(open(sys.argv[1], encoding='utf-8'))
def font(size):
    for f in ['/System/Library/Fonts/PingFang.ttc', '/System/Library/Fonts/STHeiti Medium.ttc', '/System/Library/Fonts/Hiragino Sans GB.ttc']:
        try:
            return ImageFont.truetype(f, size)
        except Exception:
            pass
    return ImageFont.load_default()
strip = Image.open(spec['strip']).convert('RGB')
W = max(1400, strip.width)
if strip.width < W:
    scale = W / strip.width
    strip = strip.resize((W, int(strip.height * scale)))
f_title, f_line = font(30), font(22)
wrapped = []
for line in spec['lines']:
    wrapped.extend(textwrap.wrap(line, width=int(W / 23)) or [''])
H = strip.height + 70 + 34 * len(wrapped) + 30
im = Image.new('RGB', (W, H), (24, 24, 24))
im.paste(strip, (0, 0))
dr = ImageDraw.Draw(im)
y = strip.height + 20
dr.text((20, y), spec['title'], fill=(250, 220, 120), font=f_title)
y += 50
for line in wrapped:
    dr.text((20, y), line, fill=(235, 235, 235), font=f_line)
    y += 34
im.save(spec['out'], quality=90)
print(spec['out'])
