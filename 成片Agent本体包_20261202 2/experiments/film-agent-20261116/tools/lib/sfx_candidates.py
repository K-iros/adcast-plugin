# 案例音效候选（纯代码，给人确认用；确认之前不给 Agent 当参照）：
#   1. 找候选：伴奏音轨（原声减人声）里频谱突然变响的地方；
#   2. 标出配乐本身的重拍：量配乐节拍，落在拍点上、而且一小节前后有几乎一样的声音的，判成配乐；
#   3. 和音效库逐个比对（去掉候选前面那段背景再比），对得上的写编号；
#   4. 对不上的按声音的形状粗分类别（重击、嗖、叮、人声或搞笑、其他）；
#   5. 看同一时刻画面上有没有大字、贴纸出现，有没有换镜、画面大动作（事件由调用方给）。
# 用法：python3 sfx_candidates.py < 输入 JSON  → stdout JSON
#   输入 {music, vocals, bpm, library:[{id,label,file}], events:{texts:[秒], stickers:[秒], cuts:[秒]}, frames_dir, near}
# 门槛（11/18 用 30 个音效插进干净配乐里试出来的）：和库里最像的相似度 ≥ 0.6、比第二像的高 0.1 以上才算对上编号；
#   一小节前后相似度 ≥ 0.75，或者落在拍点上、相似度 ≥ 0.6 且变响和那一下差不多，或者相似度 ≥ 0.6 而画面上没事，判配乐；
#   对上编号、相似度 < 0.5、或 < 0.6 且画面上有事，判音效；其余拿不准，交给人。
import json, subprocess, sys, os
import numpy as np
from scipy.signal import stft

SR, NFFT, HOP, NMEL = 22050, 1024, 256, 64
FPS = SR / HOP                      # 每秒多少帧频谱
EPS = 1e-10

def decode(path, seconds=None):
    cmd = ['ffmpeg', '-v', 'error', '-i', path] + (['-t', str(seconds)] if seconds else []) + ['-ac', '1', '-ar', str(SR), '-f', 's16le', '-']
    raw = subprocess.run(cmd, capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0

def mel_bank():
    hz2mel = lambda f: 2595 * np.log10(1 + f / 700)
    mel2hz = lambda m: 700 * (10 ** (m / 2595) - 1)
    pts = mel2hz(np.linspace(hz2mel(40), hz2mel(SR / 2), NMEL + 2))
    bins = np.floor((NFFT + 1) * pts / SR).astype(int)
    fb = np.zeros((NMEL, NFFT // 2 + 1))
    for m in range(1, NMEL + 1):
        a, b, c = bins[m - 1], bins[m], bins[m + 1]
        for k in range(a, b): fb[m - 1, k] = (k - a) / max(1, b - a)
        for k in range(b, c): fb[m - 1, k] = (c - k) / max(1, c - b)
    return fb, pts[1:-1]

FB, MEL_HZ = mel_bank()

def mel_power(x):
    if len(x) < NFFT: x = np.pad(x, (0, NFFT - len(x)))
    _, _, z = stft(x, fs=SR, nperseg=NFFT, noverlap=NFFT - HOP, boundary=None, padded=False)
    return FB @ (np.abs(z) ** 2)

t_of = lambda k: (k * HOP + NFFT / 2) / SR
k_of = lambda t: max(0, int(round(t * SR / HOP - NFFT / 2 / HOP)))
db = lambda p: 10 * np.log10(p + EPS)

def levels(wav, n):
    rms = np.array([np.sqrt(np.mean(wav[k * HOP: k * HOP + NFFT] ** 2) + EPS) for k in range(n)])
    return 20 * np.log10(rms + 1e-9)

def rise_at(level, k):
    if k < 45 or k + 4 > len(level): return 0.0
    return float(level[k: k + 4].max() - np.median(level[k - 45: k - 2]))

def onsets(P, wav):
    """宽松的候选（变响 3 dB 以上的频谱突变都留着，strict 标出够明显的）。"""
    L = db(P)
    flux = np.maximum(0, L[:, 1:] - L[:, :-1]).mean(axis=0)
    flux = np.concatenate([[0], flux])
    n = P.shape[1]
    level = levels(wav, n)
    out = []
    for k in range(45, n - 3):
        if flux[k] < flux[max(0, k - 5): k + 6].max(): continue
        rise = rise_at(level, k)
        loud = level[k: k + 4].max()
        if rise < 3 or loud < -48: continue
        ratio = flux[k] / (np.median(flux[max(0, k - 86): k + 86]) + EPS)
        out.append((k, rise, bool(rise >= 5 and loud >= -42 and ratio >= 2.0)))
    merged = []
    for item in out:
        if merged and item[0] - merged[-1][0] < 0.2 * FPS:
            if item[1] > merged[-1][1]: merged[-1] = item
        else: merged.append(item)
    return merged, flux, level

def beat_grid(flux, bpm, total_t):
    best = None
    for scale in np.linspace(0.985, 1.015, 13):
        p = 60.0 / (bpm * scale)
        for phase in np.arange(0, p, 0.01):
            beats = np.arange(phase, total_t, p)
            idx = np.clip([k_of(b) for b in beats], 0, len(flux) - 1)
            score = sum(flux[max(0, i - 2): i + 3].max() for i in idx)
            if best is None or score > best[0]: best = (score, p, phase)
    _, p, phase = best
    return p, np.arange(phase, total_t, p / 2)   # 拍点和半拍都算配乐的位置

def tempo(flux):
    f = flux - flux.mean()
    ac = np.correlate(f, f, mode='full')[len(f) - 1:]
    lags = np.arange(len(ac)) / FPS
    ok = (lags >= 60 / 160) & (lags <= 60 / 60)
    return float(60 / lags[ok][np.argmax(ac[ok])])

def zpatch(L, k, n=32):
    m = L[:, max(0, k - 2): k - 2 + n]
    if m.shape[1] < n: return None
    m = m - m.mean()
    s = m.std()
    return m / s if s > 0 else None

def recurrence(L, level, k, period):
    """一小节（和一拍、两小节）前后有没有几乎一样的声音：返回最高相似度，以及那个位置的变响（判断是不是同一下重拍）。"""
    a = zpatch(L, k)
    if a is None: return 0.0, None
    best, best_rise = 0.0, None
    for mult in (1, 2, 4, 8):
        for sign in (-1, 1):
            k2 = k + sign * int(round(mult * period * FPS))
            if k2 < 45 or k2 + 32 >= L.shape[1]: continue
            b = zpatch(L, k2)
            if b is None: continue
            sim = float((a * b).mean())
            if sim > best: best, best_rise = sim, rise_at(level, k2)
    return best, best_rise

def foreground(P, k, n):
    bg = np.median(P[:, max(0, k - 45): max(1, k - 3)], axis=1, keepdims=True)
    seg = P[:, k: k + n]
    return np.maximum(seg - bg[:, :1], EPS)

def floored(L):
    return np.maximum(L, L.max() - 40)

def corr(a, b):
    a, b = a - a.mean(), b - b.mean()
    d = np.sqrt((a * a).sum() * (b * b).sum())
    return float((a * b).sum() / d) if d > 0 else 0.0

def library_patches(library):
    out, seen = [], {}
    for item in library:
        f = item['file']
        if f not in seen:
            try: x = decode(f, 3)
            except Exception: seen[f] = None; continue
            P = mel_power(x)
            e = db(P.sum(axis=0))
            start = int(np.argmax(e > e.max() - 20)) if e.size else 0
            n = int(min(40, max(6, P.shape[1] - start)))
            seen[f] = floored(db(P[:, start: start + n]))
        if seen[f] is not None: out.append((item, seen[f]))
    return out

def match(P, k, lib):
    fgs = [floored(db(foreground(P, k + shift, 40))) for shift in range(-3, 4) if k + shift >= 3 and k + shift + 40 < P.shape[1]]
    best = []
    for item, ref in lib:
        n = ref.shape[1]
        s = max((corr(np.maximum(f[:, :n], f[:, :n].max() - 40), ref) for f in fgs), default=-1.0)
        best.append((s, item))
    best.sort(key=lambda x: -x[0])
    return best[:3]

def shape(P, k):
    S = foreground(P, k, 60)
    e = S.sum(axis=0)
    peak = e[:6].max()
    dur = 0
    for v in e:
        if v < peak * 0.1: break
        dur += 1
    dur = max(1, dur)
    spec = S[:, :min(dur, 12)].mean(axis=1)
    centroid = float((spec * MEL_HZ).sum() / (spec.sum() + EPS))
    flat = float(np.exp(np.mean(np.log(spec + EPS))) / (spec.mean() + EPS))
    low = float(spec[MEL_HZ < 250].sum() / (spec.sum() + EPS))
    secs = dur / FPS
    if low >= 0.45: cat = '重击'
    elif flat >= 0.3 and secs >= 0.15: cat = '嗖'
    elif centroid >= 1800 and secs <= 0.7: cat = '叮'
    elif centroid < 1800 and secs >= 0.25: cat = '人声或搞笑'
    else: cat = '其他'
    return cat, {'秒长': round(secs, 2), '频谱重心Hz': int(centroid), '噪声感': round(flat, 2), '低频占比': round(low, 2)}

def motion(frames_dir, t):
    if not frames_dir or not os.path.isdir(frames_dir): return None
    from PIL import Image
    def gray(tt):
        i = int(round(tt * 10)) + 1
        f = os.path.join(frames_dir, f'f{i:05d}.jpg')
        if not os.path.exists(f): return None
        return np.asarray(Image.open(f).convert('L').resize((96, 54)), dtype=np.float32)
    a, b = gray(t - 0.1), gray(t + 0.2)
    if a is None or b is None: return None
    return float(np.abs(a - b).mean())

def main():
    cfg = json.load(sys.stdin)
    wav = decode(cfg['music'])
    P = mel_power(wav)
    L = db(P)
    total = len(wav) / SR
    cands, flux, level = onsets(P, wav)
    bpm = cfg.get('bpm') or tempo(flux)
    period, grid = beat_grid(flux, bpm, total)
    lib = library_patches(cfg.get('library', []))
    threshold, margin = cfg.get('match_threshold', 0.6), cfg.get('match_margin', 0.1)
    hit = lambda top, th: bool(top and top[0][0] >= th and top[0][0] - (top[1][0] if len(top) > 1 else 0) >= margin)
    ev, near = cfg.get('events', {}), cfg.get('near', 0.15)
    motions = [m for m in (motion(cfg.get('frames_dir'), t) for t in np.arange(1, total - 1, 2.0)) if m is not None]
    motion_floor = max(8.0, 2.5 * float(np.median(motions))) if motions else None
    rows = []
    for k, rise, strict in cands:
        top = match(P, k, lib) if lib else []
        matched = hit(top, threshold)
        if strict or matched: rows.append((k, rise, top, matched, '伴奏'))
    if cfg.get('vocals'):
        # 像人声的音效（哇哦、嘿嘿）分人声时会被分到人声那边：人声音轨里只收和音效库对得很准的
        vw = decode(cfg['vocals'])
        VP = mel_power(vw)
        vc, _, _ = onsets(VP, vw)
        for k, rise, _ in vc:
            if any(abs(k - r[0]) < 0.2 * FPS for r in rows): continue
            top = match(VP, k, lib) if lib else []
            if hit(top, max(threshold, 0.75)): rows.append((k, rise, top, True, '人声'))
        rows.sort(key=lambda r: r[0])
    out = []
    for k, rise, top, matched, track in rows:
        t = round(t_of(k), 2)
        on_beat = bool(np.min(np.abs(grid - t)) <= 0.06)
        rec, rec_rise = recurrence(L, level, k, period) if track == '伴奏' else (0.0, None)
        same_hit = rec_rise is not None and rise - rec_rise < 3
        cat, feats = shape(P if track == '伴奏' else VP, k)
        follows = [name for name, key in (('大字', 'texts'), ('贴纸', 'stickers'), ('换镜', 'cuts')) if any(abs(e - t) <= near for e in ev.get(key, []))]
        mv = motion(cfg.get('frames_dir'), t)
        if mv is not None and motion_floor and mv >= motion_floor and '换镜' not in follows: follows.append('画面动作')
        # 三档：对上音效库、或者前后小节都没有这个声音的算音效；同一个声音一小节前后又出现、而且画面上没事的算配乐；剩下的拿不准，交给人
        if matched or rec < 0.5 or (rec < 0.6 and follows): judge = '音效'
        elif rec >= 0.75 or (on_beat and rec >= 0.6 and same_hit) or (rec >= 0.6 and not follows): judge = '配乐'
        else: judge = '拿不准'
        music = judge == '配乐'
        conf = 0.35 + min(0.25, rise / 60) + (0.2 if follows else 0) + (0.25 if matched else 0) - (0.45 if music else 0) - (0.15 if judge == '拿不准' else 0)
        out.append({'秒': t, '音轨': track, '变响dB': round(rise, 1), '在拍点上': on_beat, '和前后小节的相似度': round(rec, 2), '代码判断': judge,
                    '对上的音效': ({'id': top[0][1]['id'], '名字': top[0][1].get('label'), '相似度': round(top[0][0], 2)} if matched else None),
                    '最像的三个': [{'id': it['id'], '名字': it.get('label'), '相似度': round(sc, 2)} for sc, it in top],
                    '类别': cat, '声音形状': feats, '跟着': follows or ['都不是'], '画面变化': None if mv is None else round(mv, 1),
                    '把握': round(max(0.05, min(0.95, conf)), 2)})
    json.dump({'候选': out, '节拍': {'每拍秒': round(period, 3), '每分钟拍数': round(60 / period, 1)}, '画面大动作门槛': motion_floor,
               '方法': '伴奏频谱突变找候选；落在拍点上且前后小节有几乎一样的声音判配乐；去掉候选前的背景后和音效库逐个比对频谱；画面事件按前后 %.2f 秒对' % near},
              sys.stdout, ensure_ascii=False)

main()
