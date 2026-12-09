// 全片音效规则（v2.8，用户 11/18 定）：同一个音效全片最多 2 次，相邻两处不能是同一个。
// 卡在合并之后：成片的音效最后是 3050 合并（mergeProjectAuthorings → assignProjectSounds）按时间顺序给大字和贴纸统一排的，
// 它只管“前两处不重复”，不管全片用几次；这里在它排完之后按同一条时间线再过一遍。
//   - 用满 2 次、或和前一处（含 3050 已有的前两处）相同 → 换同类（同一个情绪标签）里的别的音效，优先用得少的、不和下一处撞的；
//   - 同类都用满 → 这一处不出声，记进日志；
//   - 同一帧、同一个音效的几处字（3050 导出时本来就合成一声）算一次。
// “同一个音效”按音频文件算（和 3050 一样用素材哈希），不同编号指向同一个文件算同一个。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {studio, studioImport, appendLog} from './env.mjs';

export const SFX_MAX_USES = 2;
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** 按一种排法走一遍。keep：能留原音效就留（改动最少）；spread：每处挑同类里剩余次数最多的（同类少时不至于提前用光、后面只能静音）。 */
function allocateOnce(cues, {maxUses, strategy}) {
  const counts = new Map(), out = [];
  let last = null;
  const left = c => maxUses - (counts.get(c.key) || 0);
  const usable = c => c && left(c) > 0 && c.key !== last;
  cues.forEach((cue, i) => {
    const next = cues[i + 1]?.key ?? null, current = {id:cue.id, key:cue.key};
    const seen = new Set(), pool = [];
    for (const c of [current, ...(cue.candidates || [])]) if (!seen.has(c.key)) { seen.add(c.key); if (usable(c)) pool.push(c); }
    const score = c => strategy === 'spread' ? [-left(c), Number(c.key !== cue.key), Number(c.key === next)] : [Number(c.key !== cue.key), Number(c.key === next), -left(c)];
    pool.sort((a, b) => { const x = score(a), y = score(b); for (let k = 0; k < x.length; k += 1) if (x[k] !== y[k]) return x[k] - y[k]; return 0; });
    const chosen = pool[0] || null, action = !chosen ? 'mute' : chosen.key === cue.key ? 'keep' : 'replace';
    let reason = '';
    if (action !== 'keep') {
      const why = !usable(current) ? (left(current) <= 0 ? `「${cue.id}」全片已经用了 ${maxUses} 次` : `「${cue.id}」和前一处相同`) : `留着「${cue.id}」会让后面同类的音效不够用`;
      reason = chosen ? `${why}，换成同类的「${chosen.id}」` : `${why}，同类的音效都用满或和前一处相同，这处不出声`;
    }
    if (chosen) { counts.set(chosen.key, (counts.get(chosen.key) || 0) + 1); last = chosen.key; }
    out.push({action, id:chosen?.id ?? null, key:chosen?.key ?? null, reason});
  });
  return out;
}

/**
 * 纯规则：cues 按成片时间排好，每处 {key 当前音频, id 当前音效, candidates:[{id, key}] 同类可换的}。
 * 返回每处的决定 {action:'keep'|'replace'|'mute', id, key, reason}。两种排法各走一遍，取不出声的少的；一样多取改动少的。
 * “相邻”只管前一处出声的（不出声的那处不算）。
 */
export function allocateFilmSfx(cues, {maxUses = SFX_MAX_USES} = {}) {
  const tries = ['keep', 'spread'].map(strategy => allocateOnce(cues, {maxUses, strategy}));
  const cost = r => [r.filter(d => d.action === 'mute').length, r.filter(d => d.action !== 'keep').length];
  return tries.sort((a, b) => cost(a)[0] - cost(b)[0] || cost(a)[1] - cost(b)[1])[0];
}

/** 统计：每个音效用了几次、相邻重复几处（按音频文件算）。cues 只要 {key, id}。 */
export function sfxStats(cues) {
  const uses = {};
  for (const c of cues) (uses[c.key] ||= {id:c.id, 次:0}).次 += 1;
  const adjacent = cues.filter((c, i) => i > 0 && c.key === cues[i - 1].key).length;
  return {共几处:cues.length, 每个音效:Object.values(uses).sort((a, b) => b.次 - a.次).map(u => `${u.id}×${u.次}`), 超过2次的:Object.values(uses).filter(u => u.次 > SFX_MAX_USES).map(u => `${u.id}×${u.次}`), 相邻重复:adjacent};
}

/** 3050 的音效库（和合并时排音效同一份）：音效、贴纸、素材哈希、标签。 */
export async function readSfxCatalog(root = studio().root) {
  const lib = await studioImport('pipeline-studio/lib/project-text-sound-selection.mjs');
  const pick = await studioImport('src/text-emotion-sound-selection.mjs');
  return {catalog:lib.readProjectTextSoundCatalog(root), selectTextEmotionSound:pick.selectTextEmotionSound, TEXT_SOUND_EMOTIONS:pick.TEXT_SOUND_EMOTIONS};
}

/**
 * 从合并稿里按成片时间取出每一处有声的大字和贴纸（和 3050 合并时排音效同一个口径：soundEffectId 为 null 的不出声；
 * 贴纸没写 soundEffectId 时用它自带的声音或入场音效）。receipt：3050 合并回执的 soundSelection（每处要的情绪），没有就按当前音效自己的情绪标签。
 */
export function filmCues(merged, {catalog, selectTextEmotionSound, TEXT_SOUND_EMOTIONS}, receipt = null) {
  const sounds = new Map((catalog.soundEffects || []).map(s => [s.id, s])), hashes = new Map((catalog.assets || []).map(a => [a.id, a.sha256]));
  const audible = s => s && s.muted !== true && Number(s.volume ?? 1) > 0;
  const registry = {...catalog.registry, soundEffectIds:(catalog.registry?.soundEffectIds || []).filter(id => audible(sounds.get(id)))};
  const keyOf = id => id.startsWith('@embedded:') ? (hashes.get(id.slice(10)) || id) : (hashes.get(id) || sounds.get(id)?.uri || id);
  const wanted = new Map((receipt?.assignments || []).map(a => [`${a.runId}|${a.elementId}`, a.matchedEmotion ? [a.matchedEmotion] : a.requestedEmotions || []]));
  const raw = [];
  for (const shot of merged.contentShots || []) {
    for (const e of shot.authoring?.elements || []) {
      if (!['text', 'sticker'].includes(e.type) || e.soundEffectId === null) continue;
      const sticker = e.type === 'sticker' ? (catalog.stickers || []).find(s => s.id === e.stickerId) : null;
      const embedded = sticker?.hasEmbeddedAudio === true && e.soundEffectId === undefined;
      const id = e.type === 'text' ? e.soundEffectId : embedded ? `@embedded:${sticker.id}` : e.soundEffectId || sticker?.entrySoundEffectId;
      if (!id || (embedded ? sticker.audioEnabled === false || Number(sticker.audioVolume ?? 1) <= 0 : !audible(sounds.get(id)))) continue;
      const tags = (catalog.registry?.atomTags?.soundEffects?.[id] || []).filter(x => TEXT_SOUND_EMOTIONS.includes(x));
      const emotions = wanted.get(`${shot.runId}|${e.id}`) || (sticker ? [sticker.emotion].filter(Boolean) : tags);
      let candidates = [];
      for (const emotion of emotions) { const s = selectTextEmotionSound({registry, emotions:[emotion], shotId:shot.shotId, elementId:e.id}); if (s.candidateIds?.length) { candidates = s.candidateIds; break; } }
      raw.push({shot, element:e, shotId:shot.shotId, elementId:e.id, type:e.type, frame:(shot.startFrame || 0) + e.startFrame, order:shot.order ?? 0, id, key:keyOf(id), emotions,
        candidates:candidates.map(c => ({id:c, key:keyOf(c)}))});
    }
  }
  raw.sort((a, b) => a.frame - b.frame || a.order - b.order || a.elementId.localeCompare(b.elementId));
  // 同一帧、同一个音效的几处合成一处（3050 导出时本来就只出一声）
  const groups = [];
  for (const r of raw) {
    const g = groups.find(x => x.frame === r.frame && x.key === r.key);
    if (g) { g.members.push(r); g.candidates = g.candidates.filter(c => r.candidates.some(o => o.key === c.key)); }
    else groups.push({frame:r.frame, key:r.key, id:r.id, candidates:r.candidates, members:[r]});
  }
  return groups;
}

/** 在合并稿上执行规则（改 merged，改过的镜头重算校验值），返回前后统计和每处改动。 */
export function applyFilmSfxRule(merged, lib, receipt = null) {
  const cues = filmCues(merged, lib, receipt), before = sfxStats(cues);
  const decisions = allocateFilmSfx(cues), changes = [], touched = new Set();
  decisions.forEach((d, i) => {
    if (d.action === 'keep') return;
    for (const m of cues[i].members) {
      m.element.soundEffectId = d.action === 'mute' ? null : d.id;
      touched.add(m.shot);
      changes.push({镜:m.shotId, 元素:m.elementId, 类型:m.type === 'text' ? '大字' : '贴纸', 原来:cues[i].id, 改成:d.action === 'mute' ? '不出声' : d.id, 原因:d.reason});
    }
  });
  for (const shot of touched) shot.authoringSha256 = digest(shot.authoring);
  if (touched.size && Array.isArray(merged.timelineItems)) merged.timelineItems = merged.timelineItems.map(item => item.kind === 'content' ? (merged.contentShots.find(c => c.runId === item.runId) || item) : item);
  const after = sfxStats(cues.map((c, i) => ({key:decisions[i].key, id:decisions[i].id})).filter(c => c.key));
  return {改前:before, 改后:after, 改动:changes};
}

/** 合并那一步用：读 3050 音效库和这次合并回执，执行规则，改动写进本片日志 state/sfx-rule.jsonl。 */
export async function enforceSfxRule({merged, projectDir}) {
  const lib = await readSfxCatalog();
  const receiptFile = path.join(projectDir, 'runtime', 'merge-receipt.json');
  const receipt = fs.existsSync(receiptFile) ? JSON.parse(fs.readFileSync(receiptFile, 'utf8')).soundSelection || null : null;
  const result = applyFilmSfxRule(merged, lib, receipt);
  appendLog('sfx-rule.jsonl', {projectId:merged.projectId, before:result.改前, after:result.改后, changes:result.改动});
  return result;
}
