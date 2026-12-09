// 案例音效标注：代码出候选（tools/lib/sfx_candidates.py），人在确认页勾“是 / 不是”、改类型，确认后才写进案例库（case-library/<案例>/sfx-annotations.json）。
// 音效库取 3050 元素库（studio/data.js 的 soundEffects），和合成时用的是同一套编号。
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {studio} from './env.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SFX_CATEGORIES = ['重击', '嗖', '叮', '人声或搞笑', '其他'];
export const FOLLOWS = ['大字', '贴纸', '换镜', '画面动作', '都不是'];

/** 3050 元素库里的音效：[{id, label, tags, file}]，同一个文件的别名只留第一个编号。 */
export function sfxLibrary() {
  const dir = path.join(studio().root, 'studio'), ctx = {window:{}};
  vm.runInNewContext(fs.readFileSync(path.join(dir, 'data.js'), 'utf8'), ctx);
  const seen = new Set(), out = [];
  for (const s of ctx.window.STUDIO_DATA.soundEffects || []) {
    const file = path.resolve(dir, s.uri);
    if (seen.has(file) || !fs.existsSync(file)) continue;
    seen.add(file); out.push({id:s.id, label:s.label, tags:s.tags || [], file});
  }
  return out;
}

/** 跑候选：music 伴奏音轨，events {texts, stickers, cuts}（秒），framesDir 每 0.1 秒一帧（可没有）。 */
export function sfxCandidates({music, vocals = null, bpm = null, events = {}, framesDir = null, near = 0.15, library = sfxLibrary()}) {
  const r = spawnSync('/usr/bin/python3', [path.join(HERE, 'sfx_candidates.py')], {input:JSON.stringify({music, vocals, bpm, events, frames_dir:framesDir, near, library}), encoding:'utf8', maxBuffer:1 << 26});
  if (r.status !== 0) throw new Error(`音效候选没跑出来：${String(r.stderr).trim().split('\n').at(-1)}`);
  return JSON.parse(r.stdout);
}
