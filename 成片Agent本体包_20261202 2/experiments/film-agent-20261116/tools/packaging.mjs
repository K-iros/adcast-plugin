// 包装落地工具：Agent 给标签和 0–1000 的框，代码落地。用的都是 3050 现成的规则函数（不重写）：
//   样式 lib/case-labels.mjs pickStyle（本片字体包 × 角色）、入场 pickEffect（强度档 × 用途，同镜不重复、全片按镜头序号轮换）、
//   每处字的强度 lib/case-layer4.mjs elementIntensities、框 → 字号和最小调整 adjustCaseBoxes（框内收缩、挪进安全区，不挪到 Agent 没画的地方）、
//   覆盖率 lib/case-packaging.mjs measureKeyText、读速 caseReadingTiming。规则表 data/atom-labels.json，原子 atom-library/compiled-catalog.v1.json。
// 时间：念到 at 那几个字时出字（逐字时间来自切镜那一步），until=next 时下一处字出现就撤，默认留到换镜。
// 音效（v2.9.3）：大字和贴纸默认不出声，给 sound:true 才响；全片有音效、有贴纸的镜头数和贴纸扎堆、同镜两处大字字面重合只算只提示（lib/packaging-density.mjs），不拦。
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {serve, withImages} from './lib/mcp.mjs';
import {setSpokenForm} from './lib/anchor.mjs';
import {spokenForm} from './lib/spoken.mjs';
setSpokenForm(spokenForm); // v3.0（D10）：asr_phrase 写数字原样或念法都认
import {family, alias, combine} from './lib/family.mjs';
import {frameAt, contactSheet} from './lib/media.mjs';
import {studio, studioImport, readJson, readState, writeState, appendLog, shotOf, stateFile, caseValue, caseEntry, RUN_DIR, withLock} from './lib/env.mjs';
import {outlineVersion} from './lib/outline.mjs';
import {resolveAnchor} from './lib/anchor.mjs';
import {fixKeyTextDwell, keyTextMinSeconds} from './lib/key-text-dwell.mjs';
import {validateShot} from './lib/studio-check.mjs';
import {judgeTexts, judgeShots} from './lib/text-judge.mjs';
import {packagingRefs} from './lib/packaging-refs.mjs';
import {viewedVia, viewedShots, refMisses, FILM_PRACTICE} from './lib/viewed.mjs';
import {fulfillment} from './lib/assembly.mjs';
import {STORYBOARD_FILE, planOf} from './lib/storyboard.mjs';
import {wantsSound, filmDensity, duplicateHints, shotHasSound, shotHasSticker, frequencyVsCase, paragraphQuota} from './lib/packaging-density.mjs';
import {caseFacts, combineFacts} from './lib/case-facts.mjs';
import {currentOutline} from './lib/outline.mjs';
import {requestPrerender} from './lib/prerender.mjs';

const FPS = 30;
const ROLES = ['main', 'emphasis', 'number', 'aux'], BEATS = ['peak', 'support'], LEVELS = ['quiet', 'accent', 'strong'];
const EMOTIONS = ['正常', '肯定', '否定', '疑惑', '惊讶', '提醒', '吐槽'];
const catalog = () => readJson(path.join(studio().root, 'atom-library/compiled-catalog.v1.json'));

let cache = null;
async function context() {
  if (cache) return cache;
  const labelsLib = await studioImport('pipeline-studio/lib/case-labels.mjs');
  const packagingLib = await studioImport('pipeline-studio/lib/case-packaging.mjs');
  const layer4 = await studioImport('pipeline-studio/lib/case-layer4.mjs');
  const rules = await studioImport('pipeline-studio/lib/case-rules.mjs');
  const cat = catalog(), labels = labelsLib.readAtomLabels(), value = caseValue(), entry = caseEntry();
  const assets = readJson(path.join(entry.dir, 'packaging-assets.json'));
  const bound = packagingLib.caseBoundAtoms({...value, packagingAssets:assets}, cat);
  const boundIds = group => new Set(bound.filter(a => a.group === group).map(a => a.id));
  // 和 3050 案例驱动同一套：样式、音效只用主案例绑定过的；入场特效用规则表里有档位和动作类的
  const styles = cat.textStyles.filter(s => s.selectable !== false && !s.replacedBy && boundIds('textStyles').has(s.id) && labels.styles[s.id]?.role);
  const effects = cat.textEffects.filter(e => e.selectable !== false && !e.replacedBy && labelsLib.autoPickEffect(labels, e.id))
    .map(({id, label, tags, animation, detail}) => ({id, label, tags, seconds:Math.max(detail?.seconds || 0, ...(animation?.steps || []).map(s => s.offset + s.duration))}));
  const boundSounds = boundIds('soundEffects');
  const effectSounds = Object.fromEntries(bound.filter(a => a.group === 'textEffects' && a.trigger?.soundEffectId && boundSounds.has(a.trigger.soundEffectId)).map(a => [a.id, a.trigger.soundEffectId]));
  const taxonomy = readJson(path.join(studio().pipeline, 'data/packaging-taxonomy.json'));
  const kits = [...new Set(styles.map(s => labels.styles[s.id].fontKit).filter(Boolean))];
  cache = {labelsLib, packagingLib, layer4, rules, cat, labels, value, styles, effects, effectSounds, taxonomy, kits, reading:packagingLib.caseReadingTiming(value) || {}, describe:packagingLib.describeCasePackaging(value)};
  return cache;
}
const STICKER_MAX_USES = 2; // 和 3050 合并同一条规则：同一张贴纸全片最多 2 次、相邻镜头不重复
// v3.1.1：一镜最多 2 张贴纸（sticker 给数组；老的单个对象照收）。全片贴纸频率（约不超过 1/3 镜头）照旧按有贴纸的镜头数算（packaging-density.mjs）
const STICKERS_PER_SHOT = 2;
const stickersOf = input => (input?.sticker == null ? [] : Array.isArray(input.sticker) ? input.sticker : [input.sticker]).filter(Boolean);
/** 贴纸是抠图还是带底方图：代码看图片有没有透明背景（透明占三成以上的像素或两个角以上透明算抠图；jpg、mp4 没有透明通道，算带底）。 */
const SHAPES = new Map();
function stickerShapes(files) {
  const todo = files.filter(f => !SHAPES.has(f));
  const images = todo.filter(f => !/\.(mp4|mov|webm)$/iu.test(f));
  for (const f of todo.filter(f => /\.(mp4|mov|webm)$/iu.test(f))) SHAPES.set(f, '带底方图（动图）');
  if (images.length) {
    const r = spawnSync('python3', [path.join(path.dirname(fileURLToPath(import.meta.url)), 'lib', 'sticker_alpha.py')], {input:images.join('\n'), encoding:'utf8'});
    const out = r.status === 0 ? JSON.parse(r.stdout || '{}') : {};
    for (const f of images) { const v = out[f]; SHAPES.set(f, !v || v.错误 ? '看不出' : (v.透明占比 >= 3 || v.四角透明 >= 2) ? '抠图' : '带底方图'); }
  }
  return files.map(f => SHAPES.get(f));
}
const stickerFile = a => path.resolve(studio().root, 'atom-library', a.uri);
const selectableStickers = ctx => ctx.cat.stickers.filter(a => a.selectable !== false && !a.replacedBy && a.emotion);
/** 全片每张贴纸用在哪几镜（不算 exceptShot 这一镜）。 */
function stickerUsage(exceptShot = null) {
  const dir = stateFile('packaging'), out = new Map();
  if (!fs.existsSync(dir)) return out;
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.json'))) {
    const v = readJson(path.join(dir, f)); if (!v || v.shotId === exceptShot) continue;
    for (const e of (v.resolved?.elements || []).filter(x => x.type === 'sticker')) out.set(e.stickerId, [...(out.get(e.stickerId) || []), v.shotId]);
  }
  return out;
}
const neighbors = shotId => { const ids = (readState('shots.json')?.shots || []).map(s => s.id), i = ids.indexOf(shotId); return [ids[i - 1], ids[i + 1]].filter(Boolean); };
const filmFontKit = ctx => readState('packaging-film.json')?.fontKit || (ctx.kits.includes('topcase') ? 'topcase' : ctx.kits[0]);

/** 口播里 at 这几个字第一次出现的位置（跳过空白和换行），返回第一个字的序号；找不到返回 -1。 */
function anchorIndex(chars, at) {
  const target = Array.from(String(at).replace(/\s+/gu, ''));
  if (!target.length) return -1;
  const text = chars.map(c => c.character);
  for (let i = 0; i + target.length <= text.length; i += 1) if (target.every((ch, k) => text[i + k] === ch)) return i;
  return -1;
}

/** 包装映射查齐（v2.7，和分镜关口一样）：表意权重、配合方式在词表里；参考的案例镜头存在、在 case_packaging_refs 里看过（这种配合方式案例里一镜都找不到时可以写“全片包装做法”）；写了学了什么。 */
function mappingProblems(input) {
  const caseId = caseValue()?.caseId, refs = caseId ? packagingRefs(caseId) : null, m = input.mapping || {}, out = [];
  if (!refs) return out;
  if (!refs.roles[m.visual_role]) out.push(`表意权重（mapping.visual_role）只能是 ${Object.keys(refs.roles).join(' / ')}`);
  if (!refs.modes[m.mode]) out.push(`图文配合方式（mapping.mode）只能是 ${Object.keys(refs.modes).join(' / ')}`);
  const shotIds = new Set((caseValue()?.shots || []).map(x => x.id)), plain = !(input.texts || []).length && !stickersOf(input).length;
  // v2.9.45：case_packaging_refs 按这种配合方式一镜都找不到时，可以引用“全片包装做法”；找得到同类镜头时照旧要引用镜头
  if (m.case_shot === FILM_PRACTICE) { if (!refMisses(caseId).has(m.mode)) out.push(`「${FILM_PRACTICE}」只在 case.read（what=packaging_refs） 按这种配合方式（${refs.modes[m.mode] || m.mode || '没写'}）一镜都找不到时用：先按这一镜的配合方式召回，找得到同类镜头就引用镜头`); }
  else if (!shotIds.has(m.case_shot)) out.push(`参考的案例镜头（mapping.case_shot）不存在：${m.case_shot || '没写'}`);
  else if (!m.auto && !(plain ? viewedShots(caseId) : viewedVia(caseId, 'case_packaging_refs')).has(m.case_shot)) out.push(`参考的案例镜头 ${m.case_shot} 这次还没看过：先用 case.read（what=packaging_refs） 按这一镜的配合方式召回同类镜头，看过再引用`);
  if (String(m.learned || '').trim().length < 6) out.push('学了它什么（mapping.learned）要写清：拎哪类词、几个字、放哪、多大、什么样式和入场');
  return out;
}

async function resolveShot(input) {
  const ctx = await context(), shot = shotOf(input.shot_id), alignment = readJson(stateFile('alignment', `${input.shot_id}.json`));
  if (!alignment) throw new Error(`${input.shot_id} 没有逐字时间，先切镜`);
  const total = alignment.totalFrames, chars = alignment.characters, warnings = [];
  const shotLevel = LEVELS.includes(input.intensity) ? input.intensity : 'accent';
  const texts = (input.texts || []).map((t, i) => {
    if (!String(t.text || '').trim()) throw new Error(`第 ${i + 1} 处字是空的`);
    if (/[\r\n]/u.test(String(t.text))) throw new Error(`第 ${i + 1} 处字「${String(t.text).replace(/[\r\n]+/gu, '⏎')}」有换行：一个元素只放一行字，要两行就拆成两处、分两次出（第二处锚在后面念到的字）`);
    if (t.font_kit && !ctx.kits.includes(t.font_kit)) throw new Error(`第 ${i + 1} 处 font_kit 只能是 ${ctx.kits.join('/')}`);
    if (!ROLES.includes(t.role)) throw new Error(`第 ${i + 1} 处 role 只能是 ${ROLES.join('/')}`);
    // 出现时间：Agent 指定 asr_phrase + sync_char，代码只检查、换算成帧（不过就拒绝，错误里写明原因）
    const spoken = chars.map(c => c.character).join('');
    const k = resolveAnchor({spoken, display:String(t.text).trim(), phrase:t.asr_phrase, syncChar:t.sync_char, pairs:readState('voice.json')?.displayPairs || []}).index;
    return {id:`text_${String(i + 1).padStart(3, '0')}`, kind:'text', input:t, display:String(t.text).trim(), chars:Array.from(String(t.text).trim()).length, role:t.role, use:t.use || '*', beat:BEATS.includes(t.beat) ? t.beat : 'support',
      start:k < 0 ? 0 : chars[k].startFrame, end:total, until:t.until || 'shotEnd', box:t.box, emotion:EMOTIONS.includes(t.emotion) ? t.emotion : null, sound:wantsSound(t.sound), fontKit:t.font_kit || null};
  }).sort((a, b) => a.start - b.start);
  texts.forEach((t, i) => { if (t.until === 'next' && texts[i + 1] && texts[i + 1].start > t.start) t.end = texts[i + 1].start; });
  // 样式：字体包 × 角色（字体包默认本片的；某处字的用途要换样式时给 font_kit，按用途配，不锁定一个包）
  const fontKit = filmFontKit(ctx), log = [];
  // v2.9.39 大字停留下限：全片一个底线（装配表 limits.keyTextMinSeconds，用户 11/23 定，不分案例、不分字数）。不够的代码自己补，不拒存：
  // 先把结束往后补；超出这一镜就把开始往前挪；这一镜本身不够长就去掉这处字（tools/lib/key-text-dwell.mjs）
  const dwellFixes = fixKeyTextDwell(texts, total, {fps:FPS});
  log.push(...dwellFixes);
  for (const t of texts) { const kit = t.fontKit || fontKit; const pick = ctx.labelsLib.pickStyle({labels:ctx.labels, styles:ctx.styles, fontKit:kit, role:t.role, caseId:ctx.value?.caseId || null}); t.styleId = pick.id; t.style = ctx.styles.find(s => s.id === pick.id) || {}; t.kit = kit; log.push(`${t.id} 样式 ${pick.id}（字体包 ${kit}）：${pick.rule}`); }
  // 贴纸：sticker_id 指定具体哪一张（先用 preview_stickers 看候选）；只给 emotion 时由代码挑这类情绪里全片没用过的第一张（兜底）。
  // v3.1.1：一镜最多 STICKERS_PER_SHOT 张、两张不同，每张各自锚点、框、声音，框和大字走同一套错开、最小尺寸检查
  const stickerInputs = stickersOf(input), stickers = [];
  if (stickerInputs.length > STICKERS_PER_SHOT) throw new Error(`一镜最多 ${STICKERS_PER_SHOT} 张贴纸，这次给了 ${stickerInputs.length} 张`);
  const usage = stickerInputs.length ? stickerUsage(input.shot_id) : null, pool = stickerInputs.length ? selectableStickers(ctx) : [];
  for (const [n, s] of stickerInputs.entries()) {
    const k = s.at ? anchorIndex(chars, s.at) : -1, taken = new Set(stickers.map(x => x.stickerId));
    let chosen = null;
    if (s.sticker_id) {
      chosen = pool.find(a => a.id === s.sticker_id);
      if (!chosen) throw new Error(`没有这张贴纸：${s.sticker_id}（用 packaging.stickers 看能用的贴纸和 id）`);
      if (taken.has(chosen.id)) throw new Error(`这一镜两张贴纸都是 ${chosen.id}（${chosen.label}），一镜两张要不同，换一张`);
      const usedIn = usage.get(chosen.id) || [];
      if (usedIn.length >= STICKER_MAX_USES) throw new Error(`贴纸 ${chosen.id}（${chosen.label}）全片已经用了 ${usedIn.length} 次（${usedIn.join('、')}），同一张最多 ${STICKER_MAX_USES} 次，换一张`);
      const near = neighbors(input.shot_id).filter(id => usedIn.includes(id));
      if (near.length) throw new Error(`贴纸 ${chosen.id}（${chosen.label}）相邻的 ${near.join('、')} 已经用了，相邻镜头不用同一张，换一张`);
      log.push(`贴纸 ${chosen.id}（${chosen.label}，${stickerShapes([stickerFile(chosen)])[0]}）：按指定用；全片之前用过 ${usedIn.length} 次`);
    } else if (s.emotion) {
      const emotion = s.emotion, near = new Set(neighbors(input.shot_id).flatMap(id => [...usage.entries()].filter(([, ids]) => ids.includes(id)).map(([sid]) => sid)));
      const all = pool.filter(a => a.emotion === emotion).sort((a, b) => a.id.localeCompare(b.id)), cands = all.filter(a => !taken.has(a.id));
      if (!all.length) warnings.push(`元素库没有「${emotion}」情绪的贴纸，这处贴纸不放（有：${[...new Set(pool.map(a => a.emotion))].join('、')}）`);
      chosen = cands.find(a => !usage.has(a.id) && !near.has(a.id)) || cands.find(a => (usage.get(a.id) || []).length < STICKER_MAX_USES && !near.has(a.id)) || null;
      if (all.length && !chosen) warnings.push(`「${emotion}」情绪的贴纸都用满了、和相邻镜头重复或这一镜已经用了，这处贴纸不放`);
      if (chosen) log.push(`贴纸 ${chosen.id}（${chosen.label}）：只给了情绪「${emotion}」，代码挑的（兜底）；想要具体哪张用 preview_stickers 看了再给 sticker_id`);
    }
    if (chosen) stickers.push({id:`emotion_${String(n + 1).padStart(3, '0')}`, kind:'sticker', stickerId:chosen.id, emotion:chosen.emotion, label:chosen.label, box:s.box, start:k < 0 ? 0 : chars[k].startFrame, end:total, role:'sticker', sound:wantsSound(s.sound)});
  }
  // 框：按框算字号、框内收缩错开、挪进安全区（3050 adjustCaseBoxes），不挪到别处
  // 最小可读字号：交给 3050 调框的仍是通用底线（105×系数，和 v3.1.3.1 一样，3050 会把小于它的字放大到它）。
  // v3.2：案例的字更大时（caseCard.packaging.keyText.sizeTiers.small，算法同 3050 minReadableGlyph）只出提示，不让代码放大（11/26 审查后改：放大会改版面）
  const minGlyph = Math.round(105 * ctx.layer4.MIN_READABLE_FACTOR);
  const caseMinGlyph = ctx.layer4.minReadableGlyph({limits:{sizeTiers:ctx.value.caseCard?.packaging?.keyText?.sizeTiers || null}});
  const items = [...texts, ...stickers];
  for (const it of items) if (!it.box || ![it.box.x, it.box.y, it.box.w, it.box.h].every(Number.isFinite)) throw new Error(`${it.id} 要给 box {x,y,w,h}（0–1000）`);
  // 贴纸最小尺寸：照案例量出的贴纸框高下限（case.json caseCard.packaging.stickerSize.min，和 3050 1→N 第四层同一条规则），小了就放大到下限
  const stickerMin = ctx.value.caseCard?.packaging?.stickerSize?.min || null;
  const adjusted = ctx.layer4.adjustCaseBoxes({items:items.map(it => ({id:it.id, kind:it.kind, box:it.box, display:it.display || null, chars:it.chars || 0, style:it.style || {}, role:it.role, start:it.start, end:it.end})), minGlyph, stickerMin, returned:true, relocate:false});
  for (const it of items) { const placed = adjusted.placed[it.id]; it.finalBox = placed.box; it.glyph = placed.glyph; if (placed.reasons?.length) log.push(`${it.id} 框调整：${placed.reasons.join('；')}`); }
  for (const p of adjusted.problems) warnings.push(`${p.id} 调整后字号 ${p.glyph} 小于最小可读 ${p.minGlyph}：框画大一点或少几个字`);
  if (caseMinGlyph > minGlyph) for (const it of texts) { const g = adjusted.placed[it.id]?.glyph; if (g && g < caseMinGlyph) warnings.push(`${it.id} 字号 ${g} 比案例常用的小号字（约 ${caseMinGlyph}）小，看看是不是要画大一点（只提示）`); }
  for (const u of adjusted.unresolved) warnings.push(`${u.id} 和 ${u.with.join('、')} 同时在屏、框里错不开：改成先后出（until=next）或换个地方`);
  // 入场：每处字的强度（整镜强度 + 主次 + 节拍）→ 强度档 × 用途挑特效；露出时间短过入场动画就换短的或直接出现
  const ordinal = Math.max(0, Number(String(input.shot_id).replace(/\D/gu, '')) - 1);
  const levels = ctx.layer4.elementIntensities(texts.map(t => ({id:t.id, role:t.role, beat:t.beat, start:t.start})), shotLevel);
  const used = new Set(), rotation = {}, rank = {quiet:0, accent:1, strong:2};
  for (const t of texts) {
    const pick = ctx.labelsLib.pickEffect({labels:ctx.labels, effects:ctx.effects, intensity:levels[t.id], use:t.use, usedInShot:used, rotation, offset:ordinal});
    const exposure = t.end - t.start, fits = e => e && exposure > Math.ceil((e.seconds || 0) * FPS);
    let effect = ctx.effects.find(e => e.id === pick.id);
    if (!fits(effect)) effect = ctx.effects.filter(e => ctx.labels.effects[e.id] && rank[ctx.labels.effects[e.id].intensity] <= rank[levels[t.id]] && fits(e) && !used.has(e.id)).sort((a, b) => b.seconds - a.seconds)[0] || null;
    t.effectId = effect?.id || ctx.rules.INSTANT_EFFECT_ID; t.level = levels[t.id]; used.add(t.effectId);
    log.push(`${t.id} 入场 ${t.effectId}：${t.effectId === pick.id ? pick.rule : `${pick.rule}；露出 ${(exposure / FPS).toFixed(2)} 秒不够，换成 ${t.effectId}`}`);
  }
  // 音效：默认不出声（v2.9.3），Agent 判断这处是最该响的拍点就给 sound:true；优先用案例里这款入场绑定的音效，没有就按情绪挑（3050 合并时会按情绪、不重复再排一遍；
  // 之后 lib/sfx-rule.mjs 按全片规则再排：同一个音效全片最多 2 次、相邻不同，用满了换同类，同类都满就不出声）
  for (const t of texts.filter(x => x.sound)) {
    const bound = ctx.effectSounds[t.effectId];
    const byEmotion = ctx.cat.soundEffects.filter(s => (s.emotions || [s.emotion]).includes(t.emotion || '正常')).map(s => s.id).sort()[0];
    t.soundEffectId = bound || byEmotion || ctx.cat.defaultTextEntrySoundEffectIds?.[0] || null;
    log.push(`${t.id} 音效 ${t.soundEffectId}：${bound ? '案例里这款入场绑定的音效' : `按情绪「${t.emotion || '正常'}」挑`}`);
  }
  const {measureKeyText} = ctx.packagingLib;
  const coverage = measureKeyText(shot.text, texts.map(t => t.display));
  const elements = [...texts.map(t => ({id:t.id, startFrame:t.start, endFrame:t.end, box:t.finalBox, z:ctx.layer4.zForRole(t.role), replacementGroupId:null, allowOverlapWith:[], type:'text', text:t.display, styleId:t.styleId, effectId:t.effectId, soundEffectId:t.soundEffectId || null})),
    ...stickers.map(s => ({id:s.id, startFrame:s.start, endFrame:s.end, box:s.finalBox, z:ctx.layer4.zForRole('sticker'), replacementGroupId:null, allowOverlapWith:[], type:'sticker', stickerId:s.stickerId, effectId:'enter.sticker.pop.v1'}))];
  const stickerSound = stickers.filter(s => s.sound).map(s => s.id); // 贴纸默认不出声，给 sound:true 才带库里自带的入场音效
  // 有声的字一律写情绪（没给就“正常”）：3050 合并时按情绪排音效，复制来的项目里旧第三层对不上新元素，没写情绪会报 LAYER3_SOURCE_MISSING
  const emotions = Object.fromEntries([...texts.filter(t => t.sound).map(t => [t.id, {emotion:t.emotion || '正常'}]), ...stickers.map(s => [s.id, {emotion:s.emotion}])]);
  const meta = texts.map(t => ({id:t.id, role:t.role, beat:t.beat, use:t.use, level:t.level, fontKit:t.kit}));
  return {shotId:input.shot_id, totalFrames:total, fontKit, shotIntensity:shotLevel, input, resolved:{elements, emotions, stickerSound}, meta, coverage, log, warnings, dwellFixes, glyphs:Object.fromEntries(items.map(it => [it.id, it.glyph]))};
}

/** 全片统计：每段大字覆盖口播、处数、贴纸、音效、强档占比，和计划（plan_numbers）对照。 */
/** 分镜合成方案要包装担的元素，这次落实了几处（set_packaging 返回）。 */
function planPackagingView(shotId, plan) {
  const want = (plan.elements || []).filter(e => e.kind === '大字' || e.kind === '表情包'), f = fulfillment(shotId), open = f.没落实.filter(m => m.类.startsWith('包装'));
  return {要担的:want.map(e => `${e.kind}：${e.content}（作用：${e.role}）`), 落实:open.length ? open.map(m => `${m.类.slice(3)}方案 ${m.方案} 处、放了 ${m.实际} 处、写了原因 ${m.写了原因的 || 0} 处，还差：${m.缺的.join('、')}`) : '都落实了（或写了原因）'};
}
async function stats() {
  const ctx = await context(), shots = readState('shots.json')?.shots || [], plan = readState('plan-numbers.json');
  const rows = {};
  for (const s of shots) {
    const p = readState(`packaging/${s.id}.json`), r = rows[s.paragraph] ||= {段:s.paragraph, 镜头:0, 有字镜头:0, 处:0, 贴纸:0, 音效:0, 有音效的镜头:0, 有贴纸的镜头:0, 强档:0, 口播字:0, 被大字覆盖:0};
    r.镜头 += 1;
    const texts = (p?.resolved?.elements || []).filter(e => e.type === 'text'), cover = ctx.packagingLib.measureKeyText(s.text, texts.map(e => e.text));
    r.口播字 += cover.spokenChars; r.被大字覆盖 += cover.matchedChars; r.处 += texts.length; r.有字镜头 += texts.length ? 1 : 0;
    r.贴纸 += (p?.resolved?.elements || []).filter(e => e.type === 'sticker').length; r.音效 += texts.filter(e => e.soundEffectId).length + (p?.resolved?.stickerSound || []).length;
    r.有音效的镜头 += shotHasSound(p) ? 1 : 0; r.有贴纸的镜头 += shotHasSticker(p) ? 1 : 0;
    r.强档 += (p?.log || []).filter(line => /入场 .*：strong/u.test(line)).length;
    const f = fulfillment(s.id), want = f.有合成方案 ? (f.方案.大字 || 0) + (f.方案.表情包 || 0) : 0, open = f.没落实.filter(m => m.类.startsWith('包装')).reduce((a, m) => a + m.方案 - m.实际 - (m.写了原因的 || 0), 0);
    r.分镜要求的包装 = (r.分镜要求的包装 || 0) + want; r.没落实 = (r.没落实 || 0) + Math.max(0, open);
  }
  const out = Object.values(rows).map(r => ({...r, 覆盖率:r.口播字 ? +(r.被大字覆盖 / r.口播字).toFixed(2) : 0, 计划上限:plan?.paragraphs?.find(p => p.no === r.段)?.大字覆盖口播上限 ?? null}));
  const all = out.reduce((a, r) => ({字:a.字 + r.口播字, 盖:a.盖 + r.被大字覆盖}), {字:0, 盖:0});
  const {counts, ...density} = filmDensity(shots.map(s => s.id), id => readState(`packaging/${id}.json`));
  const outline = currentOutline(), facts = outline ? await caseFacts(caseEntry().id).catch(() => null) : null;
  const vsCase = outline && facts ? frequencyVsCase({shots, packagingOf:id => readState(`packaging/${id}.json`), paragraphs:outline.paragraphs || [], facts, combine:combineFacts}) : '没有总纲或案例数据，不对照';
  const quota = outline && facts ? paragraphQuota({shots, paragraphs:outline.paragraphs || [], facts, combine:combineFacts}) : [];
  for (const r of out) { const q = quota.find(x => Number(x.段) === Number(r.段)); if (q) { r.音效额度 = q.音效额度; r.贴纸额度 = q.贴纸额度; } }
  return {音效和贴纸对照案例:vsCase, 全片音效和贴纸:density, 全片覆盖率:all.字 ? +(all.盖 / all.字).toFixed(2) : 0, 案例全片覆盖率:plan?.全片大字覆盖口播?.案例 ?? null, 每段:out, 没做包装的镜头:shots.filter(s => !readState(`packaging/${s.id}.json`)).map(s => s.id)};
}

// 定一镜包装（v2.9.7 拆成三步，set_packaging 和 set_packaging_batch 共用）：先查（映射、3050 同一套检查；停留不够代码自己补），再判大字，判过了存。
async function prepareShot(input) {
      // 包装映射要先查齐（和分镜关口一样）
      const unmapped = mappingProblems(input);
      if (unmapped.length) throw new Error(`包装映射没写齐，没存：\n- ${unmapped.join('\n- ')}`);
      const value = await resolveShot(input);
      // v2.9.39：停留不够由代码补齐（见 resolveShot），不再拒存
      // 存之前用 3050 编译时同一套检查（studio/runtime.js 的 validate）查这一镜：会被 3050 拒的当场打回，不存
      const rejected = validateShot(input.shot_id, {packaging:value});
      if (rejected.length) throw new Error(`3050 会拒这一镜（和它编译时同一套检查），没存：\n- ${rejected.join('\n- ')}\n改框或去掉冲突的那个再存。`);
      return value;
}
const textsOf = input => (input.texts || []).map(t => ({text:String(t.text).trim(), asr_phrase:t.asr_phrase}));
async function commitShot(input, value, judged) {
      const bad = judged.items.filter(x => !x.意思一致 || !x.是关键);
      if (bad.length) throw new Error(`大字没过意思和关键性检查，没存：\n- ${bad.map(x => `「${x.text}」${!x.意思一致 ? '意思和口播不一致' : '不是这句的关键'}：${x.原因}`).join('\n- ')}\n大字单独看要和口播意思一致（否定词、程度词不能丢），拎这句里观众最该记住的点。`);
      if (judged.没判成) value.warnings.push(`大字意思和关键性检查这次没判成（${judged.没判成}），已经存了，自己再对一遍`);
      const plan = planOf(readJson(stateFile(STORYBOARD_FILE))?.shots?.[input.shot_id]);
      if (plan?.weight && input.mapping?.visual_role && plan.weight !== input.mapping.visual_role && !String(input.mapping.role_why || '').trim()) value.warnings.push(`表意权重写的是 ${input.mapping.visual_role}，分镜的合成方案是 ${plan.weight}：不一样就在 mapping.role_why 写原因（只提示）`);
      writeState(`packaging/${input.shot_id}.json`, {...value, why:input.why || '', outlineVersion:outlineVersion(), at:new Date().toISOString()});
      const dupes = duplicateHints(value.resolved.elements.filter(e => e.type === 'text').map(e => e.text));
      const allShots = readState('shots.json')?.shots || [], d = filmDensity(allShots.map(s => s.id), id => readState(`packaging/${id}.json`));
      const facts = await caseFacts(caseEntry().id).catch(() => null), fv = facts && currentOutline() ? frequencyVsCase({shots:allShots, packagingOf:id => readState(`packaging/${id}.json`), paragraphs:[], facts, combine:combineFacts}).全片 : null;
      appendLog('packaging.jsonl', {shotId:input.shot_id, texts:(input.texts || []).map(t => t.text), sticker:stickersOf(input).map(s => s.sticker_id || s.emotion).join('、') || null, warnings:value.warnings});
      // v2.9.28：每镜画面和包装都齐了，就在后台先整片渲一遍（第 5 步合成时没改的直接用）
      try { requestPrerender(); } catch {}
      return {shot:input.shot_id, 元素:value.resolved.elements.map(e => ({id:e.id, 内容:e.text || e.stickerId, 帧:`${e.startFrame}–${e.endFrame}`, 框:e.box, 字号:value.glyphs[e.id], 样式:e.styleId, 入场:e.effectId, 音效:e.soundEffectId || null})),
        这镜覆盖率:value.coverage.ratio, ...(plan ? {合成方案的包装:planPackagingView(input.shot_id, plan)} : {}), ...(dupes.length ? {可能意思重复:dupes} : {}), 全片音效和贴纸:`${fv ? `音效每分钟本片 ${fv.音效.本片每分钟}、案例 ${fv.音效.案例每分钟 ?? '没标注'}；贴纸每分钟本片 ${fv.贴纸.本片每分钟}、案例 ${fv.贴纸.案例每分钟}；` : ''}有音效的镜头 ${d.有音效的镜头}，有贴纸的镜头 ${d.有贴纸的镜头}${d.连着有贴纸.length ? `；连着有贴纸：${d.连着有贴纸.join('、')}` : ''}（参考，只提示；分段对照看 packaging_stats）`, ...(value.dwellFixes?.length ? {停留补齐:value.dwellFixes} : {}), 提示:value.warnings, 规则记录:value.log};
}
/** 查过就先存一份（v2.9.9 加锁）：几个包装师同时定包装时，贴纸“全片最多两次、相邻不重复”要算上别人刚定的，查和先存放在一把锁里。 */
const prepareLocked = input => withLock('packaging-stickers', async () => {
  const value = await prepareShot(input), old = readState(`packaging/${input.shot_id}.json`);
  writeState(`packaging/${input.shot_id}.json`, {...value, why:input.why || '', outlineVersion:outlineVersion(), at:new Date().toISOString(), pending:'大字还没判'});
  return {value, old};
});
const restore = (shotId, old) => { if (old) writeState(`packaging/${shotId}.json`, old); else fs.rmSync(stateFile('packaging', `${shotId}.json`), {force:true}); };
async function saveShot(input) {
  const {value, old} = await prepareLocked(input);
  // 每处大字：意思和口播一致吗、是不是这句的关键（本机 Codex 便宜档判，代码只看结果打回）
  const judged = await judgeTexts({shotId:input.shot_id, shotText:shotOf(input.shot_id).text, texts:textsOf(input)});
  try { return await commitShot(input, value, judged); } catch (error) { restore(input.shot_id, old); throw error; }
}
/** 一次交一段（v2.9.7）：逐镜先查，查过的先存一份（后面几镜算贴纸次数、相邻时要算上前面的），大字一次判完；判没过的镜头恢复成原来的样子。 */
async function saveBatch({shots}) {
  const order = new Map((readState('shots.json')?.shots || []).map((x, i) => [x.id, i]));
  const list = [...(shots || [])].sort((x, y) => (order.get(x.shot_id) ?? 1e9) - (order.get(y.shot_id) ?? 1e9));
  if (!list.length) throw new Error('shots 是空的：一项一镜，字段和 set_packaging 一样');
  const ready = [], out = [];
  for (const input of list) {
    try {
      const {value, old} = await prepareLocked(input);
      ready.push({input, value, old});
    } catch (error) { out.push({shot:input.shot_id, 没存:error.message}); }
  }
  const judged = await judgeShots(ready.map(r => ({shotId:r.input.shot_id, shotText:shotOf(r.input.shot_id).text, texts:textsOf(r.input)})));
  for (const r of ready) {
    try { const {规则记录, 全片音效和贴纸, ...row} = await commitShot(r.input, r.value, judged[r.input.shot_id] || {items:[], 没判成:'没判到'}); out.push(row); }
    catch (error) {
      restore(r.input.shot_id, r.old);
      out.push({shot:r.input.shot_id, 没存:error.message});
    }
  }
  out.sort((x, y) => (order.get(x.shot) ?? 1e9) - (order.get(y.shot) ?? 1e9));
  const all = readState('shots.json')?.shots || [], d = filmDensity(all.map(x => x.id), id => readState(`packaging/${id}.json`));
  return {存了:out.filter(x => !x.没存).length, 没存:out.filter(x => x.没存).map(x => x.shot), 每镜:out, 全片音效和贴纸:`有音效的镜头 ${d.有音效的镜头}，有贴纸的镜头 ${d.有贴纸的镜头}${d.连着有贴纸.length ? `；连着有贴纸：${d.连着有贴纸.join('、')}` : ''}（参考，只提示；和案例分段对照看 packaging_stats）`};
}

export const TOOLS = [
  {name:'packaging_guide', description:'包装前先看：案例的全片包装规律（大字频率、覆盖口播的比例、版式、动效、音效、梗图）、读速（案例每个字数档停多久，只作参考）、大字停留底线（全片统一一个数，不够代码自动补）、能用的标签（角色、用途、节拍、强度档、贴纸情绪、字体包）、本片字体包、坐标怎么画（0–1000，安全区和字幕带）。',
    inputSchema:{type:'object', properties:{}},
    run: async () => {
      const ctx = await context();
      const d = structuredClone(ctx.describe), secs = d.time?.duration?.recordedTextStateSeconds || [];
      // v2.9.40：切镜规律（案例卡 rhythm）是分镜的事，挪进分镜与画面总纲的“切镜”（case_overview、compare_outline、分镜画师开工材料），包装说明里不再带
      if (d.time) delete d.time.rhythm;
      if (d.time?.duration) d.time.duration = {有字画面停留秒中位:secs.length ? [...secs].sort((a, b) => a - b)[Math.floor(secs.length / 2)] : null, 说明:d.time.duration.estimate};
      return {案例包装规律:d, 读速_参考:ctx.reading, 大字停留底线:`每处大字至少停 ${keyTextMinSeconds()} 秒（全片统一，不分案例、不分字数）。不够的存包装时代码自己补：先往后补，超出这一镜就往前挪，这一镜本身不够长就去掉这处字；补了什么写在返回的“停留补齐”里`, 本片字体包:filmFontKit(ctx), 可选字体包:ctx.kits, 样式:ctx.styles.map(s => ({id:s.id, 名字:s.label, 字体包:ctx.labels.styles[s.id].fontKit, 角色:ctx.labels.styles[s.id].role})),
        标签:{role:'main 主字 / emphasis 强调 / number 数字 / aux 辅助（每种角色对应什么样式见下面的样式表）', beat:'peak 重拍 / support 铺垫', intensity:'整镜强度 quiet 安静 / accent 点缀 / strong 强（重拍才给强，铺垫多给安静和点缀）', use:ctx.taxonomy?.layers?.use?.values?.map(v => `${v.id} ${v.label || ''}`) || '见 taxonomy', 贴纸情绪:[...new Set(ctx.cat.stickers.filter(a => a.selectable !== false && !a.replacedBy).map(a => a.emotion).filter(Boolean))], 字的情绪:EMOTIONS},
        坐标:'框 {x,y,w,h} 用 0–1000（x 是画面宽的千分比，y 是画面高的千分比）。安全区 x 50–950、y 50–820；y 820 以下是字幕带，不放字。字号按框的高度算（一行字），框画多大字就多大；一个元素只放一行字，要两行就拆成两处、分两次出。代码只在你的框里收缩错开、出界就近挪进来，不会挪到别处，不查人脸——避开人脸和要看清的画面内容是你的事。',
        音效:'字和贴纸默认都不出声，给 sound:true 才响：留给最该响、情绪最强的拍点（转折、反转、笑点、重击结论），不是每处大字都配；有音效的镜头最好不超过全片镜头数的 1/3（审美建议，不是硬上限），贴纸自带的入场音效也算。响的字优先用案例里这款入场绑定的音效，没有就按情绪挑；贴纸用它自带的（合并时按情绪、不重复再排）。合并时代码再按全片规则排一遍：同一个音效全片最多 2 次，相邻两处不同，用满了换同类的，同类都用满这处就不出声（记在 state/sfx-rule.jsonl）。这里看到的音效编号只是初选，以成片为准。音效疏密和用法对照案例对应段来（case.read（what=facts） 的音效、case.read（what=packaging） 逐镜的音效，都是案例音效标注，判不准的没算进去），在上面的建议里具体哪几处响你定。'};
    }},
  {name:'set_film_style', description:'定本片默认的字体包，默认照主案例；某处字要按用途换样式，在 set_packaging 那处给 font_kit。', inputSchema:{type:'object', properties:{font_kit:{type:'string', description:'本片默认字体包，默认照主案例（能用的字体包见资料地图的包装说明）；某处字要按用途换样式，在那处大字给 font_kit'}, why:{type:'string', description:'为什么用这个'}}, required:['font_kit']},
    run: async ({font_kit, why = ''}) => { const ctx = await context(); if (!ctx.kits.includes(font_kit)) throw new Error(`可选：${ctx.kits.join('、')}`); writeState('packaging-film.json', {fontKit:font_kit, why, at:new Date().toISOString()}); return `本片字体包定为 ${font_kit}`; }},
  {name:'set_packaging', description:'给一镜定包装（覆盖这一镜原来的包装）：texts 每处大字给 text（上屏的字，一行；有换行会被拒绝）、asr_phrase 和 sync_char（出现时间：asr_phrase 是这一镜口播里能唯一定位的一段原文，按配音念的字写；sync_char 是大字从这段里哪个字开始出现。大字在口播念到它说的那件事时出现，不提前到句首、前导词或“也就是 / 所以”这类引导词；大字是口播原文的，从大字第一个字出现；因为数字读法或改写不是原文的，从开始念这件事的那个字出现，比如数字从读出来的第一个字出现。代码检查，不过就拒绝并说明原因）、until（shotEnd 留到换镜 / next 下一处字出来就撤）、role、beat、use、box（0–1000 的框）、可选 emotion 和 sound（音效默认不出声，这一处是最该响的拍点才给 true）；intensity 是整镜强度；sticker 可选 {sticker_id 或 emotion, box, at, sound}（贴纸默认不出声，sound:true 才带它自带的入场音效，也算音效）：sticker_id 指定具体哪一张（先用 preview_stickers 看候选；同一张全片最多 2 次、相邻镜头不重复），只给 emotion 时代码挑（兜底）；贴纸框高小于案例下限会被放大到下限。不想上字就给空 texts。代码选样式、入场、音效、贴纸，算字号和出字时间，返回落地结果、这镜的大字覆盖率、全片有音效和有贴纸的镜头数（审美建议各不超过全片镜头数的 1/3，只提示）、同镜两处大字字面重合的提示（可能意思重复，确认一下），和别的提示。',
    inputSchema:{type:'object', properties:{shot_id:{type:'string'}, intensity:{type:'string', enum:LEVELS}, texts:{type:'array', items:{type:'object', properties:{text:{type:'string'}, asr_phrase:{type:'string', description:'这一镜口播里能唯一定位的一段原文（按配音念的字写）'}, sync_char:{type:'string', description:'大字从 asr_phrase 里哪个字开始出现（一个字）'}, until:{type:'string', enum:['shotEnd', 'next']}, role:{type:'string', enum:ROLES}, beat:{type:'string', enum:BEATS}, use:{type:'string'}, box:{type:'object', properties:{x:{type:'number'}, y:{type:'number'}, w:{type:'number'}, h:{type:'number'}}, required:['x', 'y', 'w', 'h']}, emotion:{type:'string', enum:EMOTIONS}, sound:{type:'boolean', description:'默认不出声；这一处是最该响的拍点才给 true'}, font_kit:{type:'string', description:'可选：这处字换个字体包（按字的用途配样式）；不给用本片字体包'}}, required:['text', 'asr_phrase', 'sync_char', 'role', 'beat', 'box']}},
      sticker:{type:'array', maxItems:2, description:'贴纸，可选：一镜最多 2 张、两张不同；全片贴纸频率（约不超过 1/3 镜头）按有贴纸的镜头算', items:{type:'object', properties:{sticker_id:{type:'string', description:'具体用哪一张（先用 packaging.stickers 看候选）'}, emotion:{type:'string', description:'不给 sticker_id 时按情绪由代码挑（兜底）'}, at:{type:'string'}, sound:{type:'boolean', description:'贴纸默认不出声；要它自带的入场音效给 true（也算音效）'}, box:{type:'object', properties:{x:{type:'number'}, y:{type:'number'}, w:{type:'number'}, h:{type:'number'}}, required:['x', 'y', 'w', 'h']}}, required:['box']}}, why:{type:'string', description:'这镜包装的想法（参考了案例哪种做法）'},
      mapping:{type:'object', description:'包装映射：看实际画面定表意权重和配合方式，照召回的案例同类镜头做', properties:{visual_role:{type:'string', enum:['packaging', 'shared', 'visual'], description:'表意权重：packaging 字为主 / shared 图文共担 / visual 画面为主'}, mode:{type:'string', enum:['card', 'backdrop', 'character', 'annotate', 'walkthrough', 'action-closeup'], description:'图文配合方式'}, case_shot:{type:'string', description:'参考的案例镜头（case.read 的 packaging_refs 召回、看过的那一镜）；这种配合方式一镜都找不到时写「全片包装做法」'}, learned:{type:'string', description:'学了它什么：拎哪类词、几个字、放哪、多大、什么样式和入场'}, role_why:{type:'string', description:'表意权重和分镜写的 weight 不一样时写为什么'}}, required:['visual_role', 'mode', 'case_shot', 'learned']},
      skipped:{type:'array', description:'分镜要包装担、这次不放的元素和原因（不写交付关口不过；控制密度、意思重复都是正当原因）', items:{type:'object', properties:{kind:{type:'string', enum:['大字', '表情包']}, element:{type:'string', description:'分镜里那一条的内容'}, why:{type:'string'}}, required:['kind', 'element', 'why']}}}, required:['shot_id', 'texts', 'mapping']},
    run: input => saveShot(input)},
  {name:'set_packaging_batch', description:'内容长（参数超过约 3000 字）就分几次交，短的一次交完（v2.9.52）。一次交一段（几镜）的包装：shots 每项一镜，字段和 set_packaging 一样（shot_id、texts、mapping，可选 intensity、sticker、why、skipped）。代码逐镜做和 set_packaging 一样的检查，大字意思和关键性一次判完；过了的存，没过的写明原因不存，其他镜照存。返回每镜结果和全片音效、贴纸的数。按段交更快；个别镜头返工用 set_packaging。',
    inputSchema:{type:'object', properties:{shots:{type:'array', items:{type:'object', description:'一镜的包装，字段和 set_packaging 的参数一样'}}}, required:['shots']},
    run: input => saveBatch(input)},
  {name:'preview_stickers', description:'看贴纸候选：按情绪或关键词筛选，把候选拼成一张带编号的缩略图对照图，每张标库里现成的名称和标签、样子（抠图 / 带底方图，代码看有没有透明背景判断），以及全片已经用过几次。看完用 sticker_id 在 set_packaging 里指定具体用哪一张。贴纸大多带着自己的字和语气，名称、标签和缩略图上的字一起看，意思和这句话对得上再用。',
    inputSchema:{type:'object', properties:{emotion:{type:'string', description:'情绪：肯定、否定、疑惑、提醒、吐槽、惊讶'}, keyword:{type:'string', description:'关键词，在名称和标签里找，几个词用空格分开'}, limit:{type:'integer', description:'最多几张，默认 24'}}},
    run: async ({emotion = null, keyword = null, limit = 24}) => {
      const ctx = await context(), usage = stickerUsage(), words = String(keyword || '').split(/\s+/u).filter(Boolean);
      const list = selectableStickers(ctx).filter(a => (!emotion || a.emotion === emotion) && (!words.length || words.some(w => [a.label, ...(a.tags || [])].join(' ').includes(w)))).slice(0, Math.min(48, limit));
      if (!list.length) return `没有对得上的贴纸（情绪有：${[...new Set(selectableStickers(ctx).map(a => a.emotion))].join('、')}）`;
      const dir = path.join(RUN_DIR, 'tmp', 'stickers'); fs.mkdirSync(dir, {recursive:true});
      const shapes = stickerShapes(list.map(stickerFile));
      const rows = list.map((a, i) => ({编号:i + 1, id:a.id, 名称:a.label, 标签:(a.tags || []).join(' / '), 情绪:a.emotion, 样子:shapes[i], 全片已用:(usage.get(a.id) || []).length, ...((usage.get(a.id) || []).length ? {用在:usage.get(a.id)} : {})}));
      const images = list.map((a, i) => ({file:frameAt(stickerFile(a), 0, path.join(dir, `${a.id.replace(/[^\w.-]/gu, '_')}.jpg`), 240), label:`${i + 1}. ${a.label}｜${shapes[i]}\n${(a.tags || []).join('/')}｜已用 ${(usage.get(a.id) || []).length}`}));
      return withImages({候选:rows, 说明:'用 sticker_id 指定；同一张全片最多 2 次、相邻镜头不重复。样子：抠图是透明背景的贴纸；带底方图自带底色，放进画面就是一块小画面'}, [{file:contactSheet(images, path.join(dir, `sheet-${Date.now() % 1e6}.jpg`), {cols:6, width:240, title:`贴纸候选${emotion ? `（${emotion}）` : ''}${keyword ? `（${keyword}）` : ''}`})}]);
    }},
  // v3.0（D16）：导演自己做包装时也拿到每段额度（和开工带给包装师的同一份算法，tools/lib/packaging-density.mjs 的 paragraphQuota），不用自己算频率
  {name:'packaging_quota', description:'每段的额度：大字几处，有贴纸、有音效的镜头各几镜（一镜几张贴纸都算一镜）；代码按案例对应段分好（参考，不是硬规定），有贴纸、有音效的镜头全片各不超过镜头数的 1/3。',
    inputSchema:{type:'object', properties:{paragraph:{type:'integer', description:'只看这一段；不给是全片每段'}}},
    run: async ({paragraph} = {}) => {
      const outline = currentOutline(), shots = readState('shots.json')?.shots || [];
      if (!outline || !shots.length) return '还没有总纲或切镜，算不了额度';
      const facts = await caseFacts(caseEntry().id), rows = paragraphQuota({shots, paragraphs:outline.paragraphs || [], facts, combine:combineFacts});
      const pick = paragraph == null ? rows : rows.filter(r => Number(r.段) === Number(paragraph));
      return {说明:'代码按案例对应段分好的，参考，不是硬规定；贴纸、音效的额度是“有贴纸、有音效的镜头几镜”；音效宁少勿多，只给最关键的拍点。', 全片镜头:shots.length, 有贴纸或有音效的镜头各建议上限:Math.floor(shots.length / 3),
        每段:pick.map(r => ({段:r.段, 镜头数:r.镜头数, 秒:r.秒, 大字额度:r.大字额度 ?? '照案例', 有贴纸的镜头额度:r.贴纸额度, 有音效的镜头额度:r.音效额度, 案例对应段:{每10秒大字:r.案例每10秒大字, 有贴纸的镜头占比:r.案例有贴纸的镜头占比, 有音效的镜头占比:r.案例有音效的镜头占比}}))};
    }},
  {name:'packaging_stats', description:'全片包装统计：先给音效和贴纸对照案例——本片和这次的案例并排列全片每分钟音效、每分钟贴纸、有音效 / 有贴纸的镜头占比，以及按总纲段落对应关系的每段每 10 秒音效、每 10 秒贴纸，明显比案例密的标出来；再给全片有音效的镜头、有贴纸的镜头各几镜（整体建议各不超过全片镜头数的 1/3）和连着 3 镜以上都有贴纸的段落。都只算只提示，不拦。之后是每段大字覆盖口播的比例（和计划上限、案例对照）、处数、有字镜头、贴纸、音效、分镜合成方案要求的包装元素几处、几处没落实；还有哪些镜头没做包装。', inputSchema:{type:'object', properties:{}},
    run: () => stats()},
];
// v3.0 工具家族：存包装只挂 save（字体包、逐镜包装一次交），贴纸库 stickers
{
  const style = TOOLS.find(t => t.name === 'set_film_style'), batch = TOOLS.find(t => t.name === 'set_packaging_batch'), single = TOOLS.find(t => t.name === 'set_packaging'), stickers = TOOLS.find(t => t.name === 'preview_stickers');
  // v3.0（D17）：不上字的镜头只列镜头和一句原因，映射由代码照分镜补（表意权重取分镜 weight；参考镜头取分镜引的第一个案例镜头；配合方式取那一镜在案例包装标注里的 mode）；
  // 分镜要包装担的大字、表情包，按这句原因记成没放的说明。这几项只给对照自评配样张用，不影响成片；有字的镜头照旧逐镜写映射。
  const ROLE_OF = {visual:'visual', shared:'shared', packaging:'packaging'};
  const noTextInput = it => {
    const row = readJson(stateFile('docs', 'storyboard.json'))?.shots?.[it.shot_id], plan = row?.plan || {}, refs = packagingRefs(caseValue()?.caseId) || {labels:{}};
    if (!row) throw new Error(`${it.shot_id} 没有分镜，补不了映射`);
    const ref = it.case_shot || String(row.caseShot || '').split(/[,，、\s]+/u)[0];
    const want = (plan.elements || []).filter(e => ['大字', '表情包'].includes(e?.kind));
    return {shot_id:it.shot_id, texts:[], mapping:{visual_role:ROLE_OF[plan.weight] || 'visual', mode:it.mode || refs.labels?.[ref]?.mode || 'backdrop', case_shot:ref, learned:`不上字：${String(it.why || '').trim()}`, auto:true},
      ...(want.length ? {skipped:want.map(e => ({kind:e.kind, element:String(e.content || e.kind).slice(0, 60), why:String(it.why || '').trim()}))} : {})};
  };
  TOOLS.push({name:'save', description:'存包装：film_style 定本片字体包（第 4 步开头先定）；shots 交有字或有贴纸的几镜（每项一镜）；no_text 交不上字的镜头和一句原因（映射由代码照分镜补）。三样可以一次一起交，内容长、参数超过约 3000 字就分几次交，短的一次交完。',
    inputSchema:{type:'object', properties:{film_style:{type:'object', properties:style.inputSchema.properties, required:style.inputSchema.required, description:'本片字体包（第 4 步开头先定）'}, shots:{type:'array', description:'有字或有贴纸的镜头，每项一镜；不上字的放 no_text', items:{type:'object', properties:single.inputSchema.properties, required:single.inputSchema.required}},
      no_text:{type:'array', description:'不上字、不放贴纸的镜头：每项一镜和一句原因；映射由代码照分镜补（可给 mode、case_shot 改），分镜要包装担的元素按这句原因记成没放',
        items:{type:'object', properties:{shot_id:{type:'string'}, why:{type:'string', description:'为什么不上字（一句）'}, mode:{type:'string', description:'图文配合方式（不给就取参考镜头的标注）'}, case_shot:{type:'string', description:'参考的案例镜头（不给就取分镜引的第一个）'}}, required:['shot_id', 'why']}}}},
    logAs:args => [args?.film_style ? 'set_film_style' : null, args?.shots?.length || args?.no_text?.length ? 'set_packaging_batch' : null].filter(Boolean).join('+') || 'save',
    run:async ({film_style, shots = [], no_text = []}) => {
      if (!film_style && !shots?.length && !no_text?.length) throw new Error('film_style、shots、no_text 至少给一样');
      if (film_style && process.env.AGENT_NAME && !['导演', 'main', 'selftest'].includes(process.env.AGENT_NAME)) throw new Error('本片字体包由导演定，这里只交这段的包装');
      const parts = [], plain = [];
      for (const it of no_text || []) { try { plain.push(noTextInput(it)); } catch (error) { parts.push({label:`${it.shot_id} 不上字`, value:`出错：${error.message}`}); } }
      if (film_style) parts.push({label:'字体包', value:await style.run(film_style)});
      const all = [...(shots || []), ...plain];
      if (all.length) parts.push({label:`包装${plain.length ? `（其中 ${plain.length} 镜不上字，映射代码补）` : ''}`, value:await batch.run({shots:all})});
      return combine(parts);
    }});
  TOOLS.push(alias(stickers, 'stickers', {description:'看贴纸候选：按情绪或关键词筛，拼成带编号的缩略图，标名称、标签、样子（抠图 / 带底方图）和全片已用几次；挑中的在 packaging.save 里用 sticker_id 指定。'}));
}
serve({name:'packaging', tools:TOOLS});
