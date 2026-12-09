// 生成画面工具：调 Seedance（3050 lib/seedance-video.mjs 的 buildSeedanceRequest / seedanceRequest / downloadVideo，钥匙串里的 Key）。
// 附案例镜头的参考截图（v2.8 按本镜题材选：映射引的那一镜题材不同就在案例对应段里找题材相同的，lib/style-ref.mjs；先去掉压在画面上的字、人脸重度模糊，再整张轻度模糊），
// 可选附本片另一镜的画面当人物参考（同一个角色保持长相衣服）。3050 每次提交都会加“无文字底片”约束。
// 提交和收结果分开：generate_videos 提交后马上返回，collect_videos 出来一镜收一镜，Agent 对照完要重做就马上再交，不等整批。
// 被拒自动补救（lib/seedance-rescue.mjs，不经过 Agent、不算重做次数，记进 generation-rescues.jsonl）：
//   参考图被判含真人 → 去掉被点名的那张再交，再拒就去掉全部参考图；版权 → 照原文重交一次，再失败改写提示词（代码核对）再交；限流 → 等一会儿再交。
// 预算由代码强制（lib/ledger.mjs）：设了上限时，提交前预估 + 已花超过上限就拒绝（任务单可以不设上限，照旧记账）。
// 重做次数由代码卡：每镜最多生成几次、全片重做合计最多几次，在装配表 limits，任务单 limits 可以覆盖。
// v3.2：参考图交出去前先让便宜的看图模型对照本镜提示词核一遍（lib/ref-check.mjs，冲突就换同题材的下一张，最多看 3 张，都不行就不附）；
//   私有外观（本品实物和包装、App 界面、门店、具体真人）只能按产品资料登记的外观素材生成：每项 appearance 点名编号，代码把参考图当商品参考图带上，
//   点名了却没有参考图的提交前就拒（lib/appearance.mjs）；万相带参考图交的视频，一下载完就剪掉开头的参考图帧（lib/ref-trim.mjs，原片留成 .orig.mp4），
//   申请秒数时把要剪的帧算进去。
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {serve, withImages, isEntry} from './lib/mcp.mjs';
import {family, alias, combine} from './lib/family.mjs';
import {post as postInbox} from './lib/inbox.mjs';
import {studioImport, stateFile, readState, writeState, appendLog, shotOf, caseEntry, caseValue, RUN_DIR, env, readJson, ROOT} from './lib/env.mjs';
import {storyboardProblems, STORYBOARD_FILE, samePersonAs, designTextOf} from './lib/storyboard.mjs';
import {task, codexBrain} from './lib/env.mjs';
import {framesOf, frameAt, contactSheet, probe, sha} from './lib/media.mjs';
import {reserve, settle, ledger, estimateYuan, yuanOfTokens} from './lib/ledger.mjs';
import {filmRedosUsed, allocateRedos} from './lib/redo.mjs';
import {classifyRefusal, checkRewrite, REWRITE_RULES, downloadWithRetry} from './lib/seedance-rescue.mjs';
import {secondsRange} from './lib/video-model.mjs';
import {validateShot} from './lib/studio-check.mjs';
import {pickStyleRef, pickCheckedStyleRef} from './lib/style-ref.mjs';
import {videoPrompt} from './lib/image-gen.mjs';
import {trimLeadingRef, padFrames, TRIM} from './lib/ref-trim.mjs';
import {isWan} from './lib/video-model.mjs';
import {product} from './lib/product-facts.mjs';
import {resolveAppearance, productReferencesOf, refusalText, APPEARANCE_PARAM} from './lib/appearance.mjs';
import {claimAutoRequests} from './lib/auto-generate.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const limitOf = key => task().limits?.[key] ?? env().limits?.[key];
const MAX_ATTEMPTS = limitOf('generationsPerShot') || 3, FILM_REDOS = limitOf('filmRedos') ?? 10, CONCURRENCY = limitOf('seedanceConcurrency') || 6;
const POLL_MS = 6000, MAX_POLL_MINUTES = 25, RATE_WAIT_MS = 30_000, RATE_WAIT_TIMES = 20;
const DOWNLOAD_RETRY_MS = [5_000, 15_000, 30_000]; // 下载出错后隔多久重下（每次先重新查一次任务）
const tmp = () => path.join(RUN_DIR, 'tmp', 'generate');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// 单段生成秒数照 3050 生成库实际收的范围（tools/lib/video-model.mjs 的 secondsRange，按当前生成模型）；镜头不到下限按下限生成再截。
// v3.2：要剪开头的（pad 帧，见 lib/ref-trim.mjs）申请时算进去：至少镜头秒数 + pad 帧，向上取整不够就多要 1 秒（不超过上限，超了剪的时候少跳）
// v3.2（11/26 指挥会话定）：申请时仍至少 4 秒（REQUEST_MIN_SECONDS）。万相能收 2 秒，但按 2–3 秒生成会改变动作节奏，对成片效果拿不准，先照旧。
const SHOT_FPS = 30, REQUEST_MIN_SECONDS = 4;
const durationFor = (shot, wanted, {min, max}, pad = 0) => {
  if (shot.seconds > max) throw new Error(`${shot.id} ${shot.seconds} 秒，超过生成上限 ${max} 秒，先重切`);
  const base = Math.ceil(shot.seconds - 1e-9), withPad = pad && base - shot.seconds < pad / SHOT_FPS - 1e-9 ? base + 1 : base;
  const need = Math.max(min, Math.min(max, REQUEST_MIN_SECONDS), Math.min(max, withPad));
  return wanted ? Math.max(need, Math.min(max, Math.round(wanted))) : need;
};
// 哪些视频剪开头的参考图帧：默认只有万相（1706 万相 44 条里 23 条第 0 帧就是参考图；1354 Seedance 带参考图的 6 条开头都没有）；limits.refTrimAllModels=true 时所有模型都剪
const trimApplies = model => isWan(model) || limitOf('refTrimAllModels') === true;
// 不带参考图交的视频开头固定跳几帧（开关 limits.refTrimNoRefFrames，默认 0，依据见 lib/ref-trim.mjs 的 NO_REF_NOTE）
const trimOptions = () => ({noRefFixedFrames:Number(limitOf('refTrimNoRefFrames') ?? TRIM.noRefFixedFrames) || 0});
const padFor = (model, withRef) => (trimApplies(model) ? padFrames(withRef, {...TRIM, ...trimOptions()}) : 0);
/** 每个生成位置成功生成的记录：主画面是 visuals/<镜>.json 的 generationHistory（键是镜头号），叠层视频是 videos/*.json（键是“镜头号@layer”）。 */
const slotOf = it => (it.as_layer ? `${it.shot_id}@layer` : it.shot_id);
const layerHistories = () => { const dir = stateFile('videos'), out = {}; for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter(x => x.endsWith('.json')) : []) { const r = readJson(path.join(dir, f)); if (r?.shotId) (out[`${r.shotId}@layer`] ||= []).push({file:r.file, at:r.at}); } return out; };
const mainHistories = () => { const dir = stateFile('visuals'); return Object.fromEntries((fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.json')) : []).map(f => [path.basename(f, '.json'), readJson(path.join(dir, f))?.generationHistory || []])); };
const histories = () => ({...mainHistories(), ...layerHistories()});
const redoStatus = () => { const used = filmRedosUsed(Object.values(histories())); return {每镜最多生成:MAX_ATTEMPTS, 全片重做上限:FILM_REDOS, 全片已重做:used, 全片还能重做:Math.max(0, FILM_REDOS - used)}; };
const rescueLog = entry => appendLog('generation-rescues.jsonl', entry);

/** 本片另一镜的画面当人物参考：在那一镜生成视频里取不露正脸的一帧（人物不露正脸，参考图里有正脸也容易被判含真人）。
 *  从中间往两头找，第一张检测不到正脸的就用；每帧都露正脸就返回 null，这一镜不附人物参考。 */
function characterRef(shotId) {
  const v = readState(`visuals/${shotId}.json`);
  if (!v?.file || v.kind !== 'generated') throw new Error(`${shotId} 还没有生成好的画面，不能当人物参考`);
  const d = probe(v.file).duration, key = sha(v.file).slice(0, 8);
  const files = [0.5, 0.35, 0.65, 0.2, 0.8, 0.1, 0.9].map(k => frameAt(v.file, d * k, path.join(tmp(), `char-${shotId}-${key}-${Math.round(k * 100)}.jpg`), 1280));
  const r = spawnSync('/usr/bin/python3', [path.join(path.dirname(fileURLToPath(import.meta.url)), 'lib', 'frontal_faces.py'), ...files], {encoding:'utf8'});
  const checked = r.status === 0 ? JSON.parse(r.stdout || '[]') : [];
  return checked.find(x => x.faces === 0)?.file || null;
}

// 全片通用的生成要求（比如不开口、不出可读文字、不冒充真人）按打法写在装配表 playbooks.<打法>.generationRules，生成时自动加在提示词后面
const generationRules = () => (env().playbooks?.[task().playbook]?.generationRules || []);
// v2.9.24：放在提示词最前面的原创要求（装配表 playbooks.<打法>.originalityLead）：形象写成原创通用的样子，不描写现成作品、角色、名人、赛事、品牌。只写进提示词，不做代码拦截（用户 11/16 定）
export const originalityLead = () => String(env().playbooks?.[task().playbook]?.originalityLead || '').trim();
/** 分镜里这一镜写了“同 shot_xxx 的人物”，没给 character_from 时自动带上那一镜的人物参考。 */
const characterFromStoryboard = shotId => samePersonAs(readJson(stateFile(STORYBOARD_FILE))?.shots?.[shotId]);
const designOf = shotId => designTextOf(readJson(stateFile(STORYBOARD_FILE))?.shots?.[shotId]);

/** v3.2 交之前定好这一镜带哪些参考图（只定一次，补救时按 flags 去掉）：
 *  外观素材（点名了才带，当商品参考图）、画风参考图（按本镜题材选，交出去前看图核过）、人物参考图（本片另一镜）。 */
// 看图核对参考图只用在万相（11/26：万相会照搬同类参考图的主体；Seedance 没见照搬，照旧不核）；limits.refCheckAllModels=true 时所有模型都核
const refCheckApplies = model => isWan(model) || limitOf('refCheckAllModels') === true;
async function planRefs(item, model = null) {
  const look = refCheckApplies(model) ? await pickCheckedStyleRef(item.shot_id, item.case_shot_id || null, item.prompt) : pickStyleRef(item.shot_id, item.case_shot_id || null, {keepUnfit:true});
  const style = look?.file ? look : null, notes = [];
  if (!style && look) notes.push(look.why);
  const charFile = item.character_from ? characterRef(item.character_from) : null;
  if (item.character_from && !charFile) notes.push(`${item.character_from} 每一帧都露正脸，不附人物参考图，人物只按提示词写`);
  const {refs:appearance} = resolveAppearance(item.appearance, productOrNull());  // 提交时已经核过点名的都有参考图
  return {style, styleWhy:look?.why || '', checks:look?.checks || [], charFile, appearance, note:notes.join('；') || null};
}
const productOrNull = () => { try { return product(); } catch { return null; } };
/** 生成记录里和参考图有关的几项（主画面、叠层视频共用）。 */
const refRecord = (refs, r) => ({...(refs.checks.length ? {styleRefChecks:refs.checks} : {}), ...(refs.appearance.length ? {appearance:refs.appearance.map(a => ({id:a.id, what:a.what}))} : {}), ...(r.leadTrim ? {leadTrim:r.leadTrim} : {})});

/** 拼请求：useStyle / useCharacter 控制附不附画风、人物两种参考图（被判含真人时去掉）；外观素材（商品参考图）不去掉。返回 body 和每张参考图在 content 里的位置。 */
// 一次最多附几张参考图（万相官方 reference_image 最多 10 张）；超了按 外观素材 > 人物参考 > 画风参考 的先后留（11/26 审查后加）
const MAX_REFS = 10;
function buildBody(lib, item, shot, duration, refs, {useStyle = true, useCharacter = true} = {}, model = null) {
  const prompt = videoPrompt({prompt:item.prompt, rules:generationRules(), lead:originalityLead(), ownAppearance:refs.appearance.length > 0});
  const room = MAX_REFS - refs.appearance.length, keepCharacter = Boolean(useCharacter && refs.charFile && room >= 1);
  const style = useStyle && refs.style && room - (keepCharacter ? 1 : 0) >= 1 ? refs.style : null;
  const asset = {generationKind:'video', generationPrompt:prompt, aspectRatio:'16:9', visualContent:''};
  const built = lib.buildSeedanceRequest(asset, {timeline:{fps:30, totalFrames:Math.round(shot.seconds * 30)}}, {durationSeconds:duration, resolution:'720p', productReferences:productReferencesOf(refs.appearance), styleReference:style, ...(model ? {model} : {})});
  const body = structuredClone(built.body), slots = {};
  // 3050 生成库排的顺序：先商品参考图（外观素材），再画风参考图
  let k = 0; body.content.forEach((x, i) => { if (x.type === 'image_url') { slots[i] = k < refs.appearance.length ? 'appearance' : 'style'; k += 1; } });
  const charFile = keepCharacter ? refs.charFile : null;
  if (charFile) {
    const index = body.content.filter(x => x.type === 'image_url').length + 1;
    body.content[0].text += `\n\n【人物参考图】图片${index}里的人物就是本镜的同一个角色：长相、发型、衣服保持一致；构图、动作、机位、背景按上文重新生成，不照搬这张图。`;
    body.content.push({type:'image_url', image_url:{url:`data:image/jpeg;base64,${fs.readFileSync(charFile).toString('base64')}`}, role:'reference_image'});
    slots[body.content.length - 1] = 'character';
  }
  const usedStyle = Boolean(style), usedCharacter = Object.values(slots).includes('character'), usedAppearance = refs.appearance.length > 0;
  const dropped = [useCharacter && refs.charFile && !charFile ? '人物参考图' : '', useStyle && refs.style && !style ? '画风参考图' : ''].filter(Boolean);
  const styleNote = [refs.note, dropped.length ? `参考图超过 ${MAX_REFS} 张，没附${dropped.join('、')}（外观素材优先）` : ''].filter(Boolean).join('；') || null;
  return {body, slots, styleNote, usedStyle, usedCharacter, usedAppearance, styleRef:style?.file || null, styleRefShot:style?.caseShotId || null, styleRefWhy:refs.styleWhy,
    trim:{withRef:usedStyle || usedCharacter || usedAppearance, compare:usedStyle ? [style.file] : []}};
}

/** 版权补救第二次：让模型改写提示词（本机 Codex 便宜档），代码核对，不合格带着问题退回改一次。 */
async function rewritePrompt({shotId, prompt, reason}) {
  const brain = await import(pathToFileURL(path.join(ROOT, codexBrain().adapter)).href);
  const model = env().limits?.rewriteModel || 'gpt-6.1-terra', design = designOf(shotId);
  let problems = [], last = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const runDir = path.join(RUN_DIR, 'tmp', 'rewrite', `${shotId}-${Date.now()}`);
    fs.mkdirSync(runDir, {recursive:true});
    const input = {拒绝原因:reason, 原提示词:prompt, 分镜里这一镜的画面设计:design, ...(problems.length ? {上一次改写的问题:problems, 上一次改写:last} : {})};
    const r = await brain.run({brain:{...codexBrain(), model}, effort:'medium', instructions:REWRITE_RULES, prompt:JSON.stringify(input, null, 1), servers:[], runDir, timeoutMs:180_000, finishOnTurn:true,
      schema:{type:'object', additionalProperties:false, required:['content', 'changes'], properties:{content:{type:'string'}, changes:{type:'string'}}}});
    if (r.failed || !r.result) { problems = [`改写没交回结果：${r.failed || '空'}`]; continue; }
    last = String(r.result.content || '').trim();
    problems = checkRewrite({before:prompt, after:last, design});
    if (!problems.length) return {prompt:last, changes:String(r.result.changes || '').slice(0, 80), model};
  }
  throw new Error(`改写提示词没通过核对：${problems.join('；')}`);
}

/** 交一次并等结果：返回 {ok, value} 或 {ok:false, error, refusal}。限流在这里等着重交，不算失败。 */
async function submitAndWait(connection, item, body, duration, note) {
  const {lib, apiKey, model, baseUrl} = connection;
  for (let wait = 0; ; wait += 1) {
    const entryId = await reserve({shotId:item.shot_id, seconds:duration, note, model});
    let remote;
    try { remote = await lib.seedanceRequest('/contents/generations/tasks', {method:'POST', body, apiKey, model, baseUrl, signal:undefined}); }
    catch (error) {
      const refusal = classifyRefusal(error.message);
      await settle(entryId, {status:refusal?.kind === 'rate-limit' ? 'failed' : error.definitiveRejection ? 'refused-by-provider' : 'failed', error:String(error.message).slice(0, 300)});
      if (refusal?.kind === 'rate-limit' && wait < RATE_WAIT_TIMES) { rescueLog({shotId:item.shot_id, kind:'限流', action:`等 ${RATE_WAIT_MS / 1000} 秒再交`, message:String(error.message).slice(0, 160)}); await sleep(RATE_WAIT_MS); continue; }
      return {ok:false, stage:'submit', error:String(error.message), refusal};
    }
    appendLog('generations.jsonl', {shotId:item.shot_id, jobKey:item.job_key || item.shot_id, asLayer:Boolean(item.as_layer), prompt:item.prompt, duration, caseShotId:item.style_ref_shot ?? item.case_shot_id ?? null, styleRefWhy:item.style_ref_why || '', characterFrom:item.character_from || null, why:item.why || '', ledgerId:entryId, model, baseUrl, remoteTaskId:remote.id, status:'submitted', submittedAt:new Date().toISOString(),
      ...(item.style_ref_checks?.length ? {styleRefChecks:item.style_ref_checks} : {}), ...(item.appearance?.length ? {appearance:item.appearance} : {}), ...(item.trim ? {trim:item.trim} : {})});
    return pollTask(connection, item, remote.id, entryId, duration);
  }
}

async function pollTask({lib, apiKey, model, baseUrl}, item, remoteId, entryId, duration) {
  let response = null;
  const deadline = Date.now() + MAX_POLL_MINUTES * 60_000;
  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    try { response = await lib.seedanceRequest(`/contents/generations/tasks/${encodeURIComponent(remoteId)}`, {apiKey, model, baseUrl, signal:undefined}); } catch { continue; }
    if (response.status === 'succeeded') break;
    if (['failed', 'cancelled', 'expired'].includes(response.status)) {
      const message = [response.error?.code, response.error?.message].filter(Boolean).join('：') || String(response.status); // 错误码也带上（万相的拒绝原因在码里，比如 IPInfringementSuspect）
      if (entryId) await settle(entryId, {status:'failed', remoteTaskId:remoteId, error:message.slice(0, 300)});
      return {ok:false, stage:'generate', error:message, refusal:classifyRefusal(message), remoteTaskId:remoteId};
    }
  }
  if (response?.status !== 'succeeded') { if (entryId) await settle(entryId, {status:'done', remoteTaskId:remoteId, note:'超时没等到，按预估记账'}); return {ok:false, stage:'timeout', error:`${MAX_POLL_MINUTES} 分钟没出结果（远端任务 ${remoteId}），按预估记了账`}; }
  const file = stateFile('media', 'generated', `${item.shot_id}-${Date.now()}.mp4`);
  fs.mkdirSync(path.dirname(file), {recursive:true});
  const tokens = response.usage?.total_tokens || null;
  const billableSeconds = Number(response.usage?.duration);
  const yuan = +(model === 'wan3.0-video'
    ? estimateYuan(billableSeconds > 0 ? billableSeconds : duration, model)
    : tokens ? yuanOfTokens(tokens) : estimateYuan(duration)).toFixed(2);
  // 远端已经生成好（已扣费）：下载出错（断网等）就重新查一次任务拿地址再下，几次都不行按已扣费记账、写明远端任务号，不留着没结的预扣
  const got = await downloadWithRetry({url:response.content?.video_url, download:url => lib.downloadVideo(url, file, fetch, undefined), delays:DOWNLOAD_RETRY_MS, sleep,
    requery:async () => (await lib.seedanceRequest(`/contents/generations/tasks/${encodeURIComponent(remoteId)}`, {apiKey, model, baseUrl, signal:undefined}))?.content?.video_url,
    onRetry:({waitMs, error}) => rescueLog({shotId:item.shot_id, kind:'下载重试', action:`等 ${waitMs / 1000} 秒重新查任务再下`, remoteTaskId:remoteId, message:String(error.message).slice(0, 160)})});
  if (!got.ok) {
    const message = String(got.error?.message).slice(0, 160);
    if (entryId) await settle(entryId, {status:'done', remoteTaskId:remoteId, tokens, actualYuan:yuan, note:`已生成但下载失败：${message}`});
    rescueLog({shotId:item.shot_id, kind:'下载失败', action:`下了 ${got.attempts} 次都没下下来，按已扣费记账`, remoteTaskId:remoteId, message});
    return {ok:false, stage:'download', error:`远端任务 ${remoteId} 已经生成（已扣费），下载 ${got.attempts} 次都失败：${message}`, remoteTaskId:remoteId};
  }
  if (entryId) await settle(entryId, {status:'done', remoteTaskId:remoteId, tokens, actualYuan:yuan});
  return {ok:true, file, tokens, yuan, remoteTaskId:remoteId, leadTrim:trimLead(item, file)};
}
/** v3.2 一下载完就剪开头的参考图帧（只剪这次交的模型要剪的；原片留成 .orig.mp4），之后看图、对照、合成拿到的都是剪过的。剪不成照用原片、记下原因。 */
function trimLead(item, file) {
  if (!item.trim) return null;
  try { return trimLeadingRef({file, withRef:item.trim.withRef, compareRefs:item.trim.compare || [], shotSeconds:shotOf(item.shot_id).seconds, options:trimOptions()}); }
  catch (error) { rescueLog({shotId:item.shot_id, kind:'剪开头', action:'没剪成，照用原片', message:String(error.message).slice(0, 200)}); return {frames:0, error:String(error.message).slice(0, 200)}; }
}

/** 一镜从提交到出结果，带自动补救。成功写 visuals/<镜>.json，生成记录只加一次（补救不算重做）。 */
async function runOne(item, connection) {
  const {lib, model} = connection;
  const layer = Boolean(item.as_layer), shot = shotOf(item.shot_id), before = layer ? null : readState(`visuals/${item.shot_id}.json`), history = layer ? (layerHistories()[slotOf(item)] || []) : before?.generationHistory || [];
  const refs = await planRefs(item, model), withRef = Boolean(refs.style || refs.charFile || refs.appearance.length);
  const duration = durationFor(shot, item.duration, await secondsRange(lib, {model:model ?? null}), padFor(model, withRef)), rescues = [];
  let flags = {useStyle:true, useCharacter:true}, current = {...item}, copyright = 0, privacy = 0;
  for (;;) {
    const built = buildBody(lib, current, shot, duration, refs, flags, model);
    if (model) built.body.model = model;
    if (built.styleNote && !rescues.some(r => r.kind === '参考图')) { rescues.push({kind:'参考图', action:built.styleNote}); rescueLog({shotId:item.shot_id, kind:'参考图', action:built.styleNote}); }
    const r = await submitAndWait(connection, {...current, style_ref_shot:built.styleRefShot, style_ref_why:built.styleRefWhy, style_ref_checks:refs.checks, appearance:refs.appearance.map(a => a.id), trim:trimApplies(model) ? built.trim : null}, built.body, duration, item.why || '');
    if (r.ok && layer) {
      // 叠层视频：只存成一段视频（videos/<编号>.json），不替换这一镜的主画面，用 footage.place（kind=layers） 的 video_id 叠上去
      const id = `vid-${item.shot_id}-${Date.now().toString(36)}`, at = new Date().toISOString();
      const value = {id, shotId:item.shot_id, kind:'generated', asLayer:true, jobKey:item.job_key || null, file:r.file, prompt:current.prompt, duration, caseShotId:built.styleRefShot, styleRefWhy:built.styleRefWhy, styleRef:built.styleRef, why:item.why || '', remoteTaskId:r.remoteTaskId, tokens:r.tokens,
        yuan:r.yuan, rescues, at, ...refRecord(refs, r), generationHistory:[...history, {file:r.file, prompt:current.prompt, at, remoteTaskId:r.remoteTaskId}]};
      writeState(`videos/${id}.json`, value);
      appendLog('generations.jsonl', {shotId:item.shot_id, jobKey:item.job_key || null, asLayer:true, videoId:id, status:'done', file:r.file, tokens:r.tokens, remoteTaskId:r.remoteTaskId, rescues:rescues.length, ...(r.leadTrim ? {leadTrimFrames:r.leadTrim.frames} : {})});
      return value;
    }
    if (r.ok) {
      const value = {shotId:item.shot_id, kind:'generated', file:r.file, prompt:current.prompt, duration, caseShotId:built.styleRefShot, styleRefWhy:built.styleRefWhy, characterFrom:built.usedCharacter ? item.character_from : null, styleRef:built.styleRef,
        why:item.why || '', remoteTaskId:r.remoteTaskId, tokens:r.tokens, yuan:r.yuan, rescues, at:new Date().toISOString(), ...refRecord(refs, r),
        generationHistory:[...history, {file:r.file, prompt:current.prompt, at:new Date().toISOString(), remoteTaskId:r.remoteTaskId}], previous:before && before.kind !== 'generated' ? {kind:before.kind, name:before.name || before.file} : null};
      writeState(`visuals/${item.shot_id}.json`, value);
      appendLog('generations.jsonl', {shotId:item.shot_id, status:'done', file:r.file, tokens:r.tokens, remoteTaskId:r.remoteTaskId, rescues:rescues.length, ...(r.leadTrim ? {leadTrimFrames:r.leadTrim.frames} : {})});
      return value;
    }
    const kind = r.refusal?.kind;
    // 被点名的是外观素材（客户的真实参考）就不去掉它，直接交回（没有参考就不能生成私有外观）
    if ((kind === 'real-person' || kind === 'reference-image') && built.slots[r.refusal.contentIndex] === 'appearance') return fail(item, {...r, appearanceRefused:true}, rescues);
    if ((kind === 'real-person' || kind === 'reference-image') && privacy < 2 && built.slots[r.refusal.contentIndex] !== 'appearance') {
      privacy += 1;
      const label = kind === 'reference-image' ? '参考图不合规' : '含真人';
      const slot = built.slots[r.refusal.contentIndex];
      if (privacy === 1 && slot) flags = {...flags, [slot === 'style' ? 'useStyle' : 'useCharacter']:false}; else flags = {useStyle:false, useCharacter:false};
      const action = privacy === 1 && slot ? `去掉被判含真人的${slot === 'style' ? '案例参考图' : '人物参考图'}，原提示词再交` : '去掉全部参考图，原提示词再交';
      rescues.push({kind:label, action}); rescueLog({shotId:item.shot_id, kind:label, action, message:r.error.slice(0, 200)});
      // 画风、人物参考都去掉了还被拒，而这一镜带着外观素材：问题在外观图上（11/26 审查后改，不再说成“去掉参考图后还是被判含真人”）
      if (!flags.useStyle && !flags.useCharacter && !built.usedStyle && !built.usedCharacter) return fail(item, built.usedAppearance ? {...r, appearanceRefused:true} : r, rescues);
      continue;
    }
    if (kind === 'copyright' && copyright < 2) {
      copyright += 1;
      // 万相的 IPInfringementSuspect 是输入审核（确定的），照原文重交还是同样结果，直接改写
      if (copyright === 1 && !r.refusal.input) { rescues.push({kind:'版权', action:'照原文重交'}); rescueLog({shotId:item.shot_id, kind:'版权', action:'照原文重交', message:r.error.slice(0, 200)}); continue; }
      try {
        const rw = await rewritePrompt({shotId:item.shot_id, prompt:current.prompt, reason:r.refusal.input ? '提示词或参考图被判定疑似涉及知识产权侵权' : '生成的视频被判定可能涉及版权'});
        rescues.push({kind:'版权', action:`改写提示词再交（${rw.changes}）`, model:rw.model}); rescueLog({shotId:item.shot_id, kind:'版权', action:'改写提示词再交', changes:rw.changes, before:current.prompt, after:rw.prompt});
        current = {...current, prompt:rw.prompt};
        continue;
      } catch (error) { rescues.push({kind:'版权', action:`改写没通过：${error.message}`}); rescueLog({shotId:item.shot_id, kind:'版权', action:'改写没通过', message:error.message.slice(0, 300)}); return fail(item, r, rescues); }
    }
    if ((kind === 'real-person' || kind === 'reference-image') && built.usedAppearance && !built.usedStyle && !built.usedCharacter) return fail(item, {...r, appearanceRefused:true}, rescues);
    return fail(item, r, rescues);
  }
}
function fail(item, r, rescues) {
  const kind = r.refusal?.kind;
  const advice = r.appearanceRefused ? `外观素材的参考图被生成平台判${kind === 'real-person' ? '含真人（图里多半有人脸）' : '不合规'}（客户的真实参考不去掉、不换替身），交回给你：换一张只拍产品本身、不带人的图登记进产品资料再交；或者这一镜换成不出现它的画面（使用场景、效果示意、大字或数据卡），或者用客户素材`
    : kind === 'billing' ? '生成平台账户欠费、账单逾期或额度、预算用完，生成停了：要到平台控制台处理（不是提示词的问题），处理好再交'
    : kind === 'copyright' ? (r.refusal.input ? '疑似知识产权侵权，改写提示词再交还是没过，交回给你换做法：换个说法、去掉参考图或换素材' : '版权两次补救（照原文重交、改写提示词再交）都没过，交回给你换做法：保留现有那版或换素材')
    : kind === 'real-person' ? '去掉参考图后还是被判含真人，交回给你：改写人物描写，或者换素材'
    : kind === 'reference-image' ? '去掉参考图后还是被判输入不合规，交回给你：改写描写，或者换素材'
    : r.stage === 'submit' ? '提交被拒（多半是提示词被判敏感，改描写再交）'
    : r.stage === 'download' ? '已经生成（已扣费）但几次都没下载下来，多半是网络问题：网络好了再交这一镜' : '生成失败';
  const error = new Error(`${item.shot_id} ${advice}：${String(r.error).slice(0, 200)}`);
  error.rescues = rescues;
  throw error;
}

// ---- 任务队列：提交后马上返回，后台按并发上限排着跑；收结果的时候出来一镜收一镜 ----
const JOBS = new Map(); // shot_id -> {item, status:queued|running|done|failed, value, error, rescues, isRedo, finishedAt, collected}
let running = 0;
const queue = [];
let wake = null;
const notify = () => { if (wake) { const w = wake; wake = null; w(); } };
const persistJobs = () => writeState('generation-jobs.json', Object.fromEntries([...JOBS].map(([id, j]) => [id, {status:j.status, isRedo:j.isRedo, submittedAt:j.submittedAt, finishedAt:j.finishedAt || null, collected:Boolean(j.collected), posted:Boolean(j.posted), error:j.error || null}])));
// 续跑：上次中断前已经出来、还没收的镜头放回队列表，collect_videos 照常交回。
// 中断时已经交给 Seedance、还没结果的（账本里还是预扣、生成记录里有远端任务号）：远端照样会生成、照样扣钱，所以接着按任务号查结果、下载，不重交；
// 还没交出去的（排队中）没花钱，标成失败写明原因。
const readLines = name => { const f = stateFile(name); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []; };
const RECOVER = [];
for (const [id, j] of Object.entries(readState('generation-jobs.json') || {})) {
  if (j.collected) continue;
  const isLayer = id.includes('@layer'), item = isLayer ? {shot_id:id.split('@')[0], as_layer:true, job_key:id} : {shot_id:id};
  const visual = isLayer ? (fs.existsSync(stateFile('videos')) ? fs.readdirSync(stateFile('videos')).map(f => readJson(stateFile('videos', f))).find(r => r?.jobKey === id) : null) : readState(`visuals/${id}.json`);
  const base = {item, isRedo:j.isRedo, submittedAt:j.submittedAt, finishedAt:j.finishedAt, collected:false, posted:Boolean(j.posted), restored:true};
  if (j.status === 'done' && visual?.kind === 'generated') JOBS.set(id, {...base, status:'done', value:visual});
  else if (j.status === 'failed') JOBS.set(id, {...base, status:'failed', error:j.error});
  else if (['queued', 'running'].includes(j.status)) {
    const entries = new Map((ledger().entries || []).map(e => [e.id, e]));
    const sent = readLines('generations.jsonl').filter(x => (x.jobKey ? x.jobKey === id : x.shotId === id) && x.status === 'submitted' && x.remoteTaskId && entries.get(x.ledgerId)?.status === 'reserved').at(-1);
    if (sent) { const job = {...base, status:'running', recovering:sent}; JOBS.set(id, job); RECOVER.push(job); }
    else JOBS.set(id, {...base, status:'failed', error:'上次运行中断时这一镜还在排队，没交给 Seedance、没花钱；要的话重新提交'});
  }
}
/** 接着查中断前交出去的任务：出结果就和正常生成一样写画面、记账，collect_videos 收得到。 */
async function recoverPending() {
  if (!RECOVER.length) return;
  // 测试用：AGENT_SEEDANCE_MOCK 指向一个假的 Seedance 模块（tests/fixtures/seedance-mock.mjs），只在单测里用，不连真的 Seedance
  const lib = process.env.AGENT_SEEDANCE_MOCK ? await import(pathToFileURL(path.resolve(process.env.AGENT_SEEDANCE_MOCK)).href) : await studioImport('pipeline-studio/lib/seedance-video.mjs');
  await Promise.all(RECOVER.map(async job => {
    const sent = job.recovering, id = job.item.shot_id, layer = Boolean(job.item.as_layer), before = layer ? null : readState(`visuals/${id}.json`), history = layer ? (layerHistories()[`${id}@layer`] || []) : before?.generationHistory || [];
    try {
      const model = sent.model || lib.SEEDANCE_FAST_MODEL, baseUrl = sent.baseUrl || lib.SEEDANCE_BASE_URL;
      const apiKey = process.env.AGENT_SEEDANCE_MOCK ? 'mock' : lib.resolveVideoApiKey({model}).apiKey;
      if (!apiKey) throw new Error('钥匙串里缺少该任务原平台的生成视频 Key');
      const r = await pollTask({lib, apiKey, model, baseUrl}, {shot_id:id, trim:sent.trim || null}, sent.remoteTaskId, sent.ledgerId, sent.duration);
      if (!r.ok) throw new Error(`续跑后接着查，远端任务 ${sent.remoteTaskId} 没成：${r.error}`);
      const rescues = [{kind:'续跑', action:`上次运行中断时远端还在生成，续跑后按任务号 ${sent.remoteTaskId} 接着查到结果，没重交`}];
      const value = {shotId:id, kind:'generated', file:r.file, prompt:sent.prompt, duration:sent.duration, caseShotId:sent.caseShotId || null, characterFrom:sent.characterFrom || null, styleRef:null,
        why:sent.why || '', remoteTaskId:r.remoteTaskId, tokens:r.tokens, yuan:r.yuan, rescues, at:new Date().toISOString(), ...(r.leadTrim ? {leadTrim:r.leadTrim} : {}), ...(sent.appearance?.length ? {appearance:sent.appearance.map(x => ({id:x}))} : {}),
        generationHistory:[...history, {file:r.file, prompt:sent.prompt, at:new Date().toISOString(), remoteTaskId:r.remoteTaskId}], previous:before && before.kind !== 'generated' ? {kind:before.kind, name:before.name || before.file} : null};
      if (layer) { value.id = `vid-${id}-${Date.now().toString(36)}`; value.asLayer = true; value.jobKey = job.item.job_key; delete value.previous; writeState(`videos/${value.id}.json`, value); }
      else writeState(`visuals/${id}.json`, value);
      appendLog('generations.jsonl', {shotId:id, jobKey:job.item.job_key || id, asLayer:layer, ...(layer ? {videoId:value.id} : {}), status:'done', file:r.file, tokens:r.tokens, remoteTaskId:r.remoteTaskId, rescues:1, recovered:true});
      rescueLog({shotId:id, kind:'续跑', action:rescues[0].action});
      Object.assign(job, {status:'done', value, finishedAt:Date.now()});
    } catch (error) { Object.assign(job, {status:'failed', error:error.message, finishedAt:Date.now()}); }
    delete job.recovering;
    persistJobs(); if (isEntry('generate')) postFinishedVideos(); notify();
  }));
}
function pump() {
  while (running < CONCURRENCY && queue.length) {
    const job = queue.shift(); running += 1; job.status = 'running'; persistJobs();
    runOne(job.item, job.connection).then(value => { job.status = 'done'; job.value = value; }, error => { job.status = 'failed'; job.error = error.message; job.rescues = error.rescues || []; job.budget = Boolean(error.budget); })
      .finally(() => { running -= 1; job.finishedAt = Date.now(); persistJobs(); if (isEntry('generate')) postFinishedVideos(); notify(); pump(); });
  }
}

/** 交生成（generate_videos 和分镜过关自动交共用一条路）：分镜关口、每镜生成次数、全片重做上限、排队，花钱时账本上限照卡。 */
async function submitItems(items) {
  // 关口：花钱之前，这次要生成的这几镜（和它们“同 shot_xxx 的人物”引用的那一镜）分镜要齐、映射链完整（只查有没有、格式对不对）。
  // v2.9.10 起按镜查、不等全片：哪段分镜过了就能先生成哪段（按段流水线）；别的段还没写完不拦这几镜。
  const sb = readJson(stateFile(STORYBOARD_FILE)), want = new Set(items.map(it => it.shot_id));
  for (const id of [...want]) { const ref = samePersonAs({...(sb?.shots?.[id] || {}), shotId:id}); if (ref) want.add(ref); }
  const gate = storyboardProblems({storyboard:sb, shots:(readState('shots.json')?.shots || []).filter(s => want.has(s.id)), caseShots:new Set((caseValue()?.shots || []).map(s => s.id)), genres:new Set((caseValue()?.shots || []).map(s => s.visualSystem).filter(Boolean))});
  if (gate.length) throw new Error(`STORYBOARD_GATE：这几镜的分镜还不完整，不能花钱生成。先用 workspace.save_storyboard 补齐（共 ${gate.length} 处）：\n- ${gate.slice(0, 40).join('\n- ')}`);
  const connection = await seedanceLib();
  if (!connection.apiKey) throw new Error('请在 Studio 模型 / API 中保存视频生成 Key');
  const refused = [], accepted = [], range = await secondsRange(connection.lib, {model:connection.model ?? null});
  // 还在排队或生成中的同一镜不能再交；每镜生成次数到上限的不交
  const hist = histories(), pending = id => ['queued', 'running'].includes(JOBS.get(id)?.status);
  // v2.9.38：分镜过关时自动交的叠层视频还在生成，导演再给这一镜交叠层就先拦下（免得同一个元素生成两次），收回来看了再定重不重做
  const autoLayerPending = id => [...JOBS.entries()].some(([key, j]) => j.item?.submitted_by && j.item.as_layer && j.item.shot_id === id && pending(key));
  items = items.filter(it => { if (!it.as_layer && pending(it.shot_id)) { refused.push({shot:it.shot_id, 原因:'这一镜还在排队或生成中，先 collect_videos 收回来'}); return false; }
    if (it.as_layer && !it.submitted_by && autoLayerPending(it.shot_id)) { refused.push({shot:it.shot_id, 原因:'这一镜分镜过关时已经自动交了叠层视频（画师写的提示词），还在生成：先 collect_videos 收回来看，不满意再重做'}); return false; }
    if ((hist[slotOf(it)] || []).length >= MAX_ATTEMPTS) { refused.push({shot:it.shot_id, 原因:`${it.as_layer ? '这一镜的叠层视频' : '这一镜'}已经生成过 ${hist[slotOf(it)].length} 次，到上限了（每镜最多生成 ${MAX_ATTEMPTS} 次，主画面和叠层视频分开算）。还能：保留现有那版、换素材（footage.place（kind=clip））`}); return false; }
    try { durationFor(shotOf(it.shot_id), it.duration, range); } catch (error) { refused.push({shot:it.shot_id, 原因:error.message}); return false; }
    // v3.2 私有外观：点名了却没有参考图，提交前拒（不花钱）
    const look = resolveAppearance(it.appearance, productOrNull());
    if (look.problems.length) { refused.push({shot:it.shot_id, 原因:refusalText(look.problems)}); return false; }
    return true; });
  // 全片重做合计上限：在途的重做也算上，这批里算重做的按顺序占剩下的名额
  const withInflight = Object.fromEntries(Object.entries(hist).map(([slot, h]) => [slot, [...h, ...([...JOBS.entries()].some(([key, j]) => slotOf(j.item) === slot && j.isRedo && pending(key)) ? [{inflight:true}] : [])]]));
  for (const it of allocateRedos(items.map(x => ({...x, slot:slotOf(x)})), withInflight, FILM_REDOS)) {
    if (it._filmRedoRefused) { refused.push({shot:it.shot_id, 原因:it._filmRedoRefused}); continue; }
    const key = it.as_layer ? `${it.shot_id}@layer#${Date.now().toString(36)}${accepted.length}` : it.shot_id;
    const item = {...it, job_key:key, character_from:it.character_from || characterFromStoryboard(it.shot_id) || null};
    const job = {item, connection, status:'queued', isRedo:(hist[slotOf(it)] || []).length > 0, submittedAt:Date.now()};
    JOBS.set(key, job); queue.push(job); accepted.push(it.as_layer ? `${it.shot_id}（叠层视频）` : it.shot_id);
  }
  persistJobs();
  pump();
  return {已提交:accepted, 被拒:refused, 正在生成:[...JOBS.values()].filter(j => j.status === 'running').length, 排队:queue.length, 同时生成最多:CONCURRENCY, 重做次数:redoStatus(),
    说明:'用 collect_videos 收结果：出来一镜收一镜，对照完要重做就马上再交这一镜'};
}
/** Seedance 的库和 Key（单测用 AGENT_SEEDANCE_MOCK 指向假的 Seedance，不连网络、不花钱）。 */
async function seedanceLib() {
  if (process.env.AGENT_SEEDANCE_MOCK) return {lib:await import(pathToFileURL(path.resolve(process.env.AGENT_SEEDANCE_MOCK)).href), apiKey:'mock'};
  const lib = await studioImport('pipeline-studio/lib/seedance-video.mjs');
  const {readSeedanceSettings} = await studioImport('pipeline-studio/lib/seedance-settings.mjs');
  const {model, baseUrl} = readSeedanceSettings();
  return {lib, model, baseUrl, apiKey:lib.resolveVideoApiKey({model}).apiKey};
}

// v2.9.38：分镜过关即交——分镜画师写好的生成（存分镜时过了花钱前关口的，记在 state/auto-generate.jsonl）在这里定时取出来交，
// 和导演调 generate_videos 同一条路；交的人、提示词跟着任务走，collect_videos 收的时候写明。几个进程同时取也只交一次（锁里取）。
const AUTO_EVERY_MS = 5000;
let autoBusy = false;
async function pollAuto() {
  if (autoBusy) return;
  autoBusy = true;
  try {
    const reqs = await claimAutoRequests();
    if (!reqs.length) return;
    const items = reqs.map(r => ({shot_id:r.shotId, prompt:r.prompt, as_layer:r.asLayer, ...(r.caseShotId ? {case_shot_id:r.caseShotId} : {}), ...(r.appearance?.length ? {appearance:r.appearance} : {}), why:r.why, submitted_by:r.by, auto_request:r.id}));
    let out;
    try { out = await submitItems(items); } catch (error) { out = {已提交:[], 被拒:items.map(it => ({shot:it.shot_id, 原因:error.message}))}; }
    appendLog('auto-generate-log.jsonl', {requests:reqs.map(r => r.id), 已提交:out.已提交, 被拒:out.被拒});
    for (const r of out.被拒 || []) AUTO_REFUSED.push({...r, 交的人:reqs.find(q => q.shotId === r.shot)?.by || ''});
  } finally { autoBusy = false; }
}
const AUTO_REFUSED = [];
if (isEntry('generate')) setInterval(() => { pollAuto().catch(error => console.error('分镜过关自动交生成出错', error.message)); }, AUTO_EVERY_MS).unref();

const itemSchema = {type:'object', properties:{shot_id:{type:'string'}, prompt:{type:'string', description:'画面描述：主体、动作、景别机位、场景、光线色调、画风；人物开不开口照打法规矩；不提明星字眼（连否定也不写）；不要写字（字由包装和真实内容元素做）'},
  case_shot_id:{type:'string', description:'从案例哪一镜起选画风参考图（不给就用分镜引的那一镜）；代码按本镜题材定最后附哪张（去字、人脸重度模糊，只学光线色调和质感，不照搬内容）'}, character_from:{type:'string', description:'不给时，分镜里这一镜写了“同 shot_xxx 的人物”就自动带上那一镜。本片另一镜的编号：取它生成画面里的人物当参考，保持同一个角色'},
  duration:{type:'integer', description:'生成秒数；不给由代码按镜头秒数和当前生成模型的范围定（一般不给）'}, appearance:APPEARANCE_PARAM, as_layer:{type:'boolean', description:'true：只存成一张图或一段视频（返回编号），给 footage.place 的 layers 叠层或换底用，不替换这一镜的主画面；生成次数和主画面分开算'}, why:{type:'string', description:'这镜文案意图 → 用的哪条映射规则 → 为什么这么画'}}, required:['shot_id', 'prompt', 'why']};

/** 一镜的生成结果给大脑看的样子（collect_videos 和结果信箱共用）：out 里加一条，成功的三帧加进 sheetItems。 */
function videoOut(id, j, out, sheetItems) {
    const restored = j.restored ? {说明:'上次运行中断前出的结果，这次续跑交回'} : {};
    const by = j.item?.submitted_by ? {交的人:`${j.item.submitted_by}（分镜过关后代码自动交的）`, 提示词:j.item.prompt} : {};
    if (j.status === 'failed') { out.push({shot:id, 结果:'失败', 原因:j.error, ...by, ...(j.rescues?.length ? {自动补救:j.rescues} : {}), ...restored}); return; }
    const shotId = j.item.shot_id, asLayer = Boolean(j.item.as_layer);
    framesOf(j.value.file, [0.1, 0.5, 0.9], tmp(), 480, `${shotId}-${Date.now()}`).forEach((f, k) => sheetItems.push({file:f.file, label:`${shotId}${asLayer ? ' 叠层视频' : ''} ${['开头', '中间', '结尾'][k]}`}));
    if (asLayer) { out.push({shot:shotId, 结果:'成功', ...by, 用在:`叠层视频 ${j.value.id}（用 footage.place（kind=layers） 的 video_id 叠上去）`, 生成秒:j.value.duration, 元:j.value.yuan, 参考图:j.value.caseShotId ? `${j.value.caseShotId}（${j.value.styleRefWhy || ''}）` : (j.value.styleRefWhy || '不附'), ...(j.value.rescues?.length ? {自动补救:j.value.rescues} : {}), ...restored}); return; }
    const rejected = validateShot(id); // 存画面时也查一遍：画面本身不会被拒，查出来的是这镜的包装
    out.push({shot:id, 结果:'成功', ...by, 生成秒:j.value.duration, 元:j.value.yuan, 第几次:j.value.generationHistory.length, ...(j.value.appearance?.length ? {外观素材:j.value.appearance.map(a => a.id)} : {}), 参考图:j.value.caseShotId ? `${j.value.caseShotId}（${j.value.styleRefWhy || ''}）` : (j.value.styleRefWhy || '不附'), ...(j.value.rescues?.length ? {自动补救:j.value.rescues} : {}), ...restored, ...(rejected.length ? {注意_3050会拒:rejected} : {})});
}
// v3.0 结果信箱：一镜出了结果（成功或失败）马上投一份到 state/inbox/，subagents.wait 统一收；投过的记 posted（存进 generation-jobs.json，续跑不重投）
function postVideo(id, j) {
  if (!j || j.posted || !['done', 'failed'].includes(j.status)) return;
  const out = [], sheetItems = [];
  try { videoOut(id, j, out, sheetItems); } catch (error) { out.push({shot:id, 结果:j.status === 'done' ? '成功' : '失败', 说明:`整理结果出错：${error.message}`}); }
  const images = sheetItems.length ? [{file:contactSheet(sheetItems, path.join(tmp(), `inbox-${id.replace(/[^\w.-]/gu, '_')}-${Date.now()}.jpg`), {cols:3, width:420, title:`${id}（开头 / 中间 / 结尾）`})}] : [];
  postInbox({kind:'video', id, shot:j.item?.shot_id || id, text:out[0] || {shot:id}, images});
  j.posted = true;
}
const postFinishedVideos = () => { for (const [id, j] of JOBS) if (!j.collected) postVideo(id, j); persistJobs(); };
export const TOOLS = [
  {name:'estimate_generation', description:'提交前算钱：每镜生成几秒、大概多少钱、总共多少、预算还剩多少（这条任务可能不设上限），以及重做次数还剩多少。不提交任何任务。',
    inputSchema:{type:'object', properties:{shot_ids:{type:'array', items:{type:'string'}}}, required:['shot_ids']},
    run: async ({shot_ids}) => { const {model, lib} = await seedanceLib(), range = await secondsRange(lib, {model:model ?? null});
      // 估价时不看图、不处理参考图（11/26：原来每镜同步跑参考图处理，要等 20–40 秒）：只有要剪开头的模型（万相）才看分镜里引没引案例镜头、有没有人物参考，多留几帧
      const sbNow = trimApplies(model) ? readJson(stateFile(STORYBOARD_FILE)) : null;
      const likelyRef = id => { if (!sbNow) return false; try { return Boolean(String(sbNow.shots?.[id]?.caseShot || '').trim() || characterFromStoryboard(id)); } catch { return false; } };
      const rows = shot_ids.map(id => { const s = shotOf(id), d = durationFor(s, null, range, padFor(model, likelyRef(id))); return {shot:id, 镜头秒:s.seconds, 生成秒:d, 约元:+estimateYuan(d, model).toFixed(2)}; });
      const sb = readJson(stateFile(STORYBOARD_FILE)), real = shot_ids.filter(id => String(sb?.shots?.[id]?.realSource || '').trim()).map(id => `${id}：${sb.shots[id].realSource}`);
      const l = ledger(); return {镜头:rows, 合计约元:+rows.reduce((a, r) => a + r.约元, 0).toFixed(2), 预算:{上限:l.capYuan ?? '这条任务不设上限', 已花含在途:l.spentYuan, 剩:l.remainingYuan ?? '不设上限'}, 重做次数:redoStatus(), 同时生成最多:CONCURRENCY, ...(real.length ? {提示_不拦:{说明:'这几镜分镜写了真实来源要求，先确认生成能满足，满足不了就召回客户素材（准确的文字和数字交给包装大字）', 镜头:real}} : {})}; }},
  {name:'generate_videos', description:'内容长（参数超过约 3000 字）就分几次交，短的一次交完（v2.9.52）。提交 Seedance 生成镜头画面，提交完马上返回（不等出结果）；结果用 collect_videos 收，出来一镜收一镜，对照完要重做就马上再交这一镜，不用等整批。后台同时生成的数量有上限，多的排队。被拒的代码会先自动补救（参考图被判含真人就去掉那张再交；判可能涉及版权就照原文重交、再改写提示词重交，最多两次；限流就等一会儿再交），补救不算重做次数，结果里会写明。设了预算上限时，超预算的会被拒绝提交——这时停下来汇报，不要换别的办法绕过。重做次数有上限：每镜最多生成几次、全片重做合计最多几次（estimate_generation 和这里的返回都写着现在用了多少），到上限的镜头不提交、直接拒，可以保留现有那版或换素材。花钱之前代码会查分镜：现在切镜里的每一镜都要在 workspace.save_storyboard 存的分镜里有完整的链和结构化映射，缺了就拒绝并写清缺哪一镜哪一栏。',
    inputSchema:{type:'object', properties:{items:{type:'array', items:itemSchema}}, required:['items']},
    run: async ({items}) => submitItems(items)},
  {name:'collect_videos', description:'收生成结果：等到至少有一镜出结果（或者没有在途的了、或者等满 wait_seconds）就返回这次新出来的几镜——成功的给开头、中间、结尾三帧拼成的对照图，失败的给原因，自动补救过的写明怎么补救的；另列还在排队、生成中的镜头。出来一镜就对照一镜，要重做马上用 generate_videos 再交。',
    inputSchema:{type:'object', properties:{wait_seconds:{type:'integer', description:'最多等多久，默认 900 秒'}}},
    run: async ({wait_seconds = 900}) => {
      const deadline = Date.now() + Math.max(10, wait_seconds) * 1000;
      const fresh = () => [...JOBS.entries()].filter(([, j]) => ['done', 'failed'].includes(j.status) && !j.collected);
      const inflight = () => [...JOBS.values()].filter(j => ['queued', 'running'].includes(j.status)).length;
      while (!fresh().length && inflight() && Date.now() < deadline) await new Promise(resolve => { wake = resolve; setTimeout(resolve, 15_000); });
      const sheetItems = [], out = [];
      for (const [id, j] of fresh()) {
        j.collected = true;
        videoOut(id, j, out, sheetItems);
      }
      persistJobs();
      const l = ledger();
      const refusedAuto = AUTO_REFUSED.splice(0);
      const text = {这次出来的:out, ...(refusedAuto.length ? {分镜过关自动交没交上:refusedAuto} : {}), 还在生成:[...JOBS.entries()].filter(([, j]) => j.status === 'running').map(([id]) => id), 还在排队:queue.map(j => j.item.shot_id),
        预算:{上限:l.capYuan ?? '这条任务不设上限', 已花:l.spentYuan, 剩:l.remainingYuan ?? '不设上限'}, 重做次数:redoStatus(),
        ...(!out.length && !inflight() ? {说明:'没有在途的生成任务'} : {}), ...([...JOBS.values()].some(j => j.budget) ? {注意:'有镜头因为超预算被拒绝提交：停下来，在交付里写明哪些镜头没出画面，等人决定'} : {})};
      if (!sheetItems.length) return text;
      return withImages(text, [{file:contactSheet(sheetItems, path.join(tmp(), `collect-${Date.now()}.jpg`), {cols:3, width:420, title:'这次出来的画面（每镜开头 / 中间 / 结尾）'})}]);
    }},
];
// v3.0 工具家族：生成只挂 generate，items 每项 kind 选 image（生图）或 video（生视频）；dry_run 只估价不交
{
  const videos = TOOLS.find(t => t.name === 'generate_videos'), estimate = TOOLS.find(t => t.name === 'estimate_generation');
  const imagesTool = (await import('./lib/mcp.mjs')).toolsOf;
  const images = (await imagesTool('images')).find(t => t.name === 'generate_images');
  const strip = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
  TOOLS.push({name:'generate', description:'生成画面：items 每项一镜，kind=image 生图（免费，约 1 分钟一张）或 video 生视频（Seedance，花钱）；交了就回，结果用 subagents.wait 收；dry_run=true 只估钱。分镜过关后视频代码已自动交，这里用来重做、补交。',
    inputSchema:{type:'object', properties:{items:{type:'array', items:{type:'object', properties:{kind:{type:'string', enum:['image', 'video']}, ...images.inputSchema.properties.items.items.properties, ...videos.inputSchema.properties.items.items.properties}, required:['kind', 'shot_id']}},
      dry_run:{type:'boolean', description:'true：只估视频的钱，不交'}}, required:['items']},
    logAs:args => (args?.dry_run ? 'estimate_generation' : [...new Set((args?.items || []).map(i => (i.kind === 'image' ? 'generate_images' : 'generate_videos')))].join('+') || 'generate'),
    run:async ({items = [], dry_run}) => {
      const img = items.filter(i => i.kind === 'image').map(i => strip(i, ['kind'])), vid = items.filter(i => i.kind === 'video').map(i => strip(i, ['kind']));
      if (items.some(i => !['image', 'video'].includes(i.kind))) throw new Error('每项 kind 只能是 image 或 video');
      if (dry_run) return vid.length ? estimate.run({shot_ids:vid.map(i => i.shot_id)}) : '生图不花钱，不用估';
      const parts = [];
      if (img.length) parts.push({label:'生图', value:await images.run({items:img})});
      if (vid.length) parts.push({label:'生视频', value:await videos.run({items:vid})});
      return combine(parts);
    }});
}
serve({name:'generate', tools:TOOLS});
// v3.0：被别的服务 import 时（家族工具复用）不接着查、不自动交生成，只有真正当生成服务跑的那个进程做
if (isEntry('generate')) recoverPending().catch(error => console.error('续跑接着查生成结果出错', error.message));
if (isEntry('generate')) { try { postFinishedVideos(); } catch (error) { console.error('续跑投结果信箱出错', error.message); } }
