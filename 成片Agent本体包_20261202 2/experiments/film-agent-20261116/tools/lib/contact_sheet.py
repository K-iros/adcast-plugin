# 对照图：把若干截图拼成一张，每格下面写一行标签。参数是一个 JSON 文件：{images:[{file,label}], out, cols, width, title}
import json, sys
from PIL import Image, ImageDraw, ImageFont

spec = json.load(open(sys.argv[1], encoding='utf-8'))
cols, width = spec.get('cols', 4), spec.get('width', 480)
fonts = ['/System/Library/Fonts/PingFang.ttc', '/System/Library/Fonts/STHeiti Medium.ttc', '/System/Library/Fonts/Hiragino Sans GB.ttc']
def font(size):
    for f in fonts:
        try: return ImageFont.truetype(f, size)
        except Exception: pass
    return ImageFont.load_default()
small, big = font(max(14, width // 26)), font(28)
cells = []
for item in spec['images']:
    try: im = Image.open(item['file']).convert('RGB')
    except Exception: im = Image.new('RGB', (16, 9), (60, 60, 60))
    h = round(width * im.height / im.width) if im.width else round(width * 9 / 16)
    cells.append((im.resize((width, h)), str(item.get('label', ''))))
cell_h = max((c[0].height for c in cells), default=270)
label_h = small.size * 3 + 8 if hasattr(small, 'size') else 50
title_h = 44 if spec.get('title') else 0
rows = (len(cells) + cols - 1) // cols
sheet = Image.new('RGB', (cols * width + (cols + 1) * 6, title_h + rows * (cell_h + label_h + 6) + 6), (24, 24, 24))
draw = ImageDraw.Draw(sheet)
if title_h: draw.text((10, 8), spec['title'], fill=(255, 255, 255), font=big)
def wrap(text, max_chars):
    lines = []
    for raw in text.split('\n'):
        while len(raw) > max_chars: lines.append(raw[:max_chars]); raw = raw[max_chars:]
        lines.append(raw)
    return lines[:3]
per_line = max(8, int(width / (small.size if hasattr(small, 'size') else 16)) - 1)
for i, (im, label) in enumerate(cells):
    r, c = divmod(i, cols)
    x, y = 6 + c * (width + 6), title_h + 6 + r * (cell_h + label_h + 6)
    sheet.paste(im, (x, y))
    for k, line in enumerate(wrap(label, per_line)):
        draw.text((x + 2, y + cell_h + 2 + k * (small.size + 2 if hasattr(small, 'size') else 18)), line, fill=(235, 235, 235), font=small)
sheet.save(spec['out'], quality=82)
