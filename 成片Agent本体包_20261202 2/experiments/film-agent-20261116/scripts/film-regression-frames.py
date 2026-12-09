# 测试片回归检查的读帧部分（scripts/film-regression-check.mjs 调用，只读）。参数是一个 JSON 文件：
#   {film, out, shots:[{id,startFrame,endFrame}], swaps:[{key, shotId, filmFrame, shotStart, shotEnd, overlays:[{name, box:{x,y,w,h} 0-1000, keep}]}]}
# 整片解一次成 192x108 灰度：
#   闪帧——64x36 上算相邻两帧相关：切镜后 12 帧内又大变一次（之后稳住）、某一帧和前后都不像而前后彼此很像；
#   换底漏底——换底前 2 帧和换底后 3 帧逐像素比：框外的底大面积变了、卡片框中间却几乎没变，就是卡片压在了新底上（阈值见下面）。
# 输出 JSON 到 stdout，命中的截图拼成 <out>-闪帧.jpg、<out>-换底.jpg。
import json, sys, subprocess, os
import numpy as np
from PIL import Image, ImageDraw, ImageFont

spec = json.load(open(sys.argv[1], encoding='utf-8'))
film, out = spec['film'], spec['out']
W, H = 192, 108
raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', film, '-vf', f'scale={W}:{H}:flags=area,format=gray', '-f', 'rawvideo', '-'], capture_output=True, check=True).stdout
F = np.frombuffer(raw, np.uint8).reshape(-1, H, W).astype(np.float32)
small = F.reshape(len(F), 36, 3, 64, 3).mean(axis=(2, 4)).reshape(len(F), -1)

def corr(a, b):
    a = a - a.mean(); b = b - b.mean(); d = float(np.sqrt((a * a).sum() * (b * b).sum()))
    return float((a * b).sum() / d) if d > 1e-6 else 1.0

CUT, STEADY, LIKE = 0.7, 0.9, 0.8
adj = [1.0] + [corr(small[i], small[i - 1]) for i in range(1, len(small))]
shots = spec['shots']
shot_of = lambda n: next((s for s in shots if s['startFrame'] <= n < s['endFrame']), None)
flash = []
for s in shots:
    a, e = s['startFrame'], min(s['endFrame'], len(F))
    for k in range(a + 1, min(a + 13, e - 3)):
        if adj[k] < CUT and min(adj[k + 1:k + 4]) >= STEADY:
            flash.append({'frame': k, 'shotId': s['id'], 'kind': 'start', 'text': f"{s['id']} 切镜后第 {k - a} 帧又大变一次（相邻相关 {adj[k]:.2f}），开头 {k - a} 帧可能是别的画面"}); break
for i in range(1, len(F) - 1):
    if adj[i] < CUT and adj[i + 1] < CUT and corr(small[i - 1], small[i + 1]) > LIKE:
        s = shot_of(i)
        flash.append({'frame': i, 'shotId': s['id'] if s else None, 'kind': 'single', 'text': f"第 {i} 帧单帧闪（和前后都不像，前后两帧彼此很像）"})

# 换底漏底：换底前 2 帧和换底后 3 帧逐像素比（灰度差 > CHANGED 算变了）。
#   框外（所有卡片框以外）变了 >= BASE_CHANGED：底确实换了；没到就是底没换（比如句尾太短合成时不换），不判。
#   卡片按 contain 放在框里，框边上一圈是底、会跟着变，所以只看框中间 60%：变了 <= CARD_STAYED 就是卡片还压在新底上。
#   阈值用美妆 1330 定的：v1 已知 5 处漏底，框中间变了 0–0.22；v3 卡片退场后 0.57–0.98；正常换卡（shot_085）0.81。
CHANGED, BASE_CHANGED, CARD_STAYED = 12, 0.25, 0.35
def region(box):
    x0, y0 = int(box['x'] / 1000 * W), int(box['y'] / 1000 * H)
    x1, y1 = int(np.ceil((box['x'] + box['w']) / 1000 * W)), int(np.ceil((box['y'] + box['h']) / 1000 * H))
    return max(0, x0), max(0, y0), min(W, x1), min(H, y1)
swaps = []
for sw in spec['swaps']:
    f, a, e = sw['filmFrame'], sw['shotStart'], min(sw['shotEnd'], len(F))
    before, after = max(a, f - 2), min(f + 3, e - 1)
    row = {'key': sw['key'], 'before': before, 'after': after, 'overlays': [], 'leak': False}
    if after <= f:
        row.update(verdict='新底不到 1 帧，没法比'); swaps.append(row); continue
    changed = np.abs(F[after] - F[before]) > CHANGED
    mask = np.ones((H, W), bool)
    for o in sw['overlays']:
        x0, y0, x1, y1 = region(o['box']); mask[y0:y1, x0:x1] = False
    outside = float(changed[mask].mean()) if mask.sum() > 50 else None
    row['outside'] = None if outside is None else round(outside, 2)
    for o in sw['overlays']:
        x0, y0, x1, y1 = region(o['box']); h, w = y1 - y0, x1 - x0
        mid = changed[y0 + int(h * .2):y0 + int(h * .8), x0 + int(w * .2):x0 + int(w * .8)]
        row['overlays'].append({'name': o['name'], 'keep': bool(o.get('keep')), 'inside': round(float(mid.mean()), 2) if mid.size > 4 else None})
    if outside is None or outside < BASE_CHANGED: row['verdict'] = '底没换（或换前换后很像），不判'
    else:
        stay = [o for o in row['overlays'] if o['inside'] is not None and o['inside'] <= CARD_STAYED]
        leak = [o['name'] for o in stay if not o['keep']]
        row['verdict'] = ('漏底：' + '、'.join(leak) + ' 还压在新底上') if leak else ('按设定留着：' + '、'.join(o['name'] for o in stay)) if stay else '正常'
        row['leak'] = bool(leak)
    swaps.append(row)

# 截图：一次 ffmpeg 取齐要的帧
fonts = ['/System/Library/Fonts/PingFang.ttc', '/System/Library/Fonts/STHeiti Medium.ttc', '/System/Library/Fonts/Hiragino Sans GB.ttc']
def font(size):
    for p in fonts:
        try: return ImageFont.truetype(p, size)
        except Exception: pass
    return ImageFont.load_default()
FONT, TW, TH = font(15), 320, 180
flash_rows = [(h['text'], [(n, str(n)) for n in (h['frame'] - 2, h['frame'] - 1, h['frame'], h['frame'] + 1)]) for h in flash]
swap_rows = []
for sw, r in zip(spec['swaps'], swaps):
    f, e = sw['filmFrame'], sw['shotEnd']
    picks = [(f - 2, '换底前'), (f, '换底那一帧'), (min(f + 3, e - 1), '换底后'), (e - 1, '本镜最后一帧')]
    swap_rows.append((f"{sw['key']}：{r['verdict']}", [(n, f'{lab} {n}') for n, lab in picks]))
need = sorted({n for _, row in flash_rows + swap_rows for n, _ in row if 0 <= n < len(F)})
tiles = {}
if need:
    tmp = out + '-tmp'; os.makedirs(tmp, exist_ok=True)
    expr = '+'.join(f'eq(n\\,{n})' for n in need)
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', film, '-vf', f'select={expr},scale={TW}:{TH}', '-fps_mode', 'passthrough', os.path.join(tmp, '%05d.jpg')], check=True)
    for i, n in enumerate(need): tiles[n] = Image.open(os.path.join(tmp, f'{i + 1:05d}.jpg')).convert('RGB')
    for name in os.listdir(tmp): os.remove(os.path.join(tmp, name))
    os.rmdir(tmp)
def sheet(rows, file):
    if not rows: return None
    cols = max(len(r) for _, r in rows); rh = TH + 24 + 26
    im = Image.new('RGB', (cols * (TW + 4) + 4, len(rows) * rh + 4), (24, 24, 24)); d = ImageDraw.Draw(im)
    for i, (title, row) in enumerate(rows):
        y = 4 + i * rh; d.text((6, y + 2), title[:90], fill=(255, 230, 120), font=FONT)
        for j, (n, lab) in enumerate(row):
            x = 4 + j * (TW + 4); im.paste(tiles.get(n, Image.new('RGB', (TW, TH), (60, 60, 60))), (x, y + 24)); d.text((x + 4, y + 24 + TH + 2), lab, fill=(220, 220, 220), font=FONT)
    im.save(file, quality=80); return file
sheets = [s for s in (sheet(flash_rows, out + '-闪帧.jpg'), sheet(swap_rows, out + '-换底.jpg')) if s]
print(json.dumps({'frames': len(F), 'flash': flash, 'swaps': swaps, 'sheets': sheets}, ensure_ascii=False))
