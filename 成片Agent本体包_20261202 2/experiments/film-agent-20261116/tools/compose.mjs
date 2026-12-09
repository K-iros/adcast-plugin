// 合成导出工具：在 3050 建项目、上传整条配音（3050 逐字对齐、按镜切开，只用来对齐时间）、把每镜画面和包装写成 3050 单镜头 authoring、
// 不加转场、配乐照主案例、合并（3050 mergeProjectAuthorings，整条配音直接进合成）、原生逐帧导出（3050 buildMultiShotRenderBundle + renderMultiShotProject）。
// 3050 的能力都直接调用，不重写；这里只做把 Agent 的产物接到 3050 结构上的那一层。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import {spawnSync} from 'node:child_process';
import {serve, withImages} from './lib/mcp.mjs';
import {family, alias, combine} from './lib/family.mjs';
import {studio, studioImport, readState, writeState, stateFile, appendLog, readJson, writeJson, caseValue, task, RUN_DIR, FILM_DIR} from './lib/env.mjs';
import {normalizeClip, frameAt, contactSheet, sha, probe, concatClips} from './lib/media.mjs';
import {mergeProject, silentStickers} from './lib/studio-film.mjs';
import {overlaysOf, layersOf, baseSegments, shotElements, validateShot, validateAuthoring, phraseIndex} from './lib/studio-check.mjs'; // overlaysOf 只为旧调用方保留导出
import {fromBase, layerWindows, swapStarts, MIN_SWAP_FRAMES} from './lib/from-base.mjs';
import {fulfillment} from './lib/assembly.mjs';
import {packagingOpen} from './lib/delivery.mjs';
import {stepRange} from '../runtime/assemble.mjs';
import {renderClean, addBgm, withoutBgm} from './lib/film-render.mjs';
import {takeLock, releaseLock, waitRenderFree, requestedSince} from './lib/prerender.mjs';
export {overlaysOf};

const FPS = 30;
const BUILD_WAIT_MS = 30 * 60_000;  // 合成最多等前面那份渲染多久（一整片先渲通常几分钟，留足余量）
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function api(route, body) {
  const res = await fetch(`${studio().api}${route}`, body ? {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(body)} : {});
  const text = await res.text();
  let value; try { value = JSON.parse(text); } catch { value = {error:text.slice(0, 300)}; }
  return {status:res.status, value};
}

/** 结构检查（合成前）：配音、切镜、每镜画面和叠层画面都在，文件存在；每镜用 3050 的 validate 查一遍（3050 编译会拒的这里就列出来）。返回问题清单。 */
export function preflight() {
  const problems = [], voice = readState('voice.json'), shots = readState('shots.json');
  if (!voice || !fs.existsSync(voice.file)) problems.push('没有配音');
  if (!shots?.shots?.length) problems.push('没有切镜');
  if (shots?.stale) problems.push(shots.stale);
  for (const s of shots?.shots || []) {
    const v = readState(`visuals/${s.id}.json`);
    if (!v) problems.push(`${s.id} 没有画面`);
    else if (!fs.existsSync(v.file || v.source)) problems.push(`${s.id} 画面文件不在：${v.file || v.source}`);
    for (const l of layersOf(s.id)) if (!fs.existsSync(l.file)) problems.push(`${s.id} 的叠层画面「${l.name}」文件不在：${l.file}`);
    if (!fs.existsSync(stateFile('alignment', `${s.id}.json`))) problems.push(`${s.id} 没有逐字时间`);
    problems.push(...validateShot(s.id).map(x => `${s.id}：${x}`));
  }
  return problems;
}

function layersFor(shots, voice, caseId) {
  const byParagraph = new Map();
  for (const s of shots) { if (!byParagraph.has(s.paragraph)) byParagraph.set(s.paragraph, []); byParagraph.get(s.paragraph).push(s); }
  const paragraphs = [...byParagraph.entries()].sort((a, b) => a[0] - b[0]);
  const layer1 = {完整ASR:voice.asrText, 镜头段落:paragraphs.map(([no, list], i) => ({镜头段落ID:`paragraph_${String(i + 1).padStart(3, '0')}`, 对应ASR:list.map(s => s.text).join(''), 镜头段落内容总结:`第 ${no} 段`,
    最小分镜:list.map(s => ({分镜ID:s.id, 对应ASR:s.text, 最小分镜内容总结:s.note || s.text.trim()}))}))};
  const kinds = {generated:'生成视频', footage:'客户素材', card:'制卡'};
  const shotOutputs = Object.fromEntries(shots.map(s => { const v = readState(`visuals/${s.id}.json`) || {};
    return [s.id, {画面描述:`成片 Agent 已做好本镜画面（${kinds[v.kind] || v.kind}）：${String(v.prompt || v.name || v.cardName || '').slice(0, 300)}`, 借鉴说明:String(v.why || '见成片 Agent 运行记录').slice(0, 300), 画面关系概述:s.text.trim(), 人物露脸:'露脸', 露脸理由:'', 用客户真实材料:v.kind === 'footage', 真实材料类型:v.kind === 'footage' ? v.name : ''}]; }));
  const plan = {schemaVersion:'montage.case-plan.v2', source:'film-agent', caseId, 全片画面表现策略:{素材类型:'成片 Agent 按段自定', 判断依据:'见运行记录', 总体表现方式:'见运行记录', 目标观感:'见运行记录', 逐镜选择偏好:'见运行记录'},
    分镜规划:shots.map(s => ({分镜ID:s.id, 画面体系:null, 案例段:null, 案例段们:[], 本片段:layer1.镜头段落.find(p => p.最小分镜.some(x => x.分镜ID === s.id)).镜头段落ID, 交接镜头:s.id, 画风:'', 核心意思:s.text.trim(), 映射策略:'', 参考镜头:[], 参考镜头画面体系:null, 人物编号:[], 场景编号:null, route:'其他连续性实体画面', abstract:false, medium:'真实'})), codeNotes:[], createdAt:new Date().toISOString()};
  return {layer1, plan, shotOutputs};
}

// ---- 3050 工作项目：一条运行一个，配音和切镜不变就一直沿用（预览、各版合成都在它上面），改了才建新的 ----
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const projectKey = (shots, voice, caseId) => sha256(JSON.stringify({voice:sha(voice.file), caseId, shots:shots.map(s => [s.id, s.paragraph, s.text, s.startFrame, s.endFrame])}));

const reusable = (S, key) => { const old = readState('studio-project.json'); return old?.key === key && fs.existsSync(path.join(S.root, 'multi-shot-projects', old.projectId, 'project-manifest.json')) ? old : null; };
// 建项目这一段同一时间只一个进程做（v2.9.31：后台先渲、合成、预览可能同时要项目，以前同时建会报 PROJECT_ALREADY_EXISTS）；别人在建就等它建完，建好的配音和切镜一样就直接复用
const PROJECT_LOCK = () => stateFile('project.lock.json');
const PROJECT_WAIT_MS = 20 * 60_000;  // 建一个项目（含 3050 对齐整条配音）通常几分钟，留足余量
const takeProjectLock = () => {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try { fs.writeFileSync(PROJECT_LOCK(), JSON.stringify({pid:process.pid, at:new Date().toISOString()}), {flag:'wx'}); return true; }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      let holder = null; try { holder = JSON.parse(fs.readFileSync(PROJECT_LOCK(), 'utf8')); } catch {}
      let alive = false; try { if (holder?.pid) { process.kill(holder.pid, 0); alive = true; } } catch {}
      if (alive) return false;
      fs.rmSync(PROJECT_LOCK(), {force:true});
    }
  }
  return false;
};
const releaseProjectLock = () => { try { if (JSON.parse(fs.readFileSync(PROJECT_LOCK(), 'utf8'))?.pid === process.pid) fs.rmSync(PROJECT_LOCK(), {force:true}); } catch {} };
async function ensureProject({shots, voice, caseId, steps}) {
  const S = studio(), key = projectKey(shots, voice, caseId);
  const hit = reusable(S, key);
  if (hit) { steps.push(`沿用 3050 项目 ${hit.projectId}`); return hit; }
  fs.mkdirSync(path.dirname(PROJECT_LOCK()), {recursive:true});
  for (const started = Date.now(); !takeProjectLock(); await sleep(2000)) if (Date.now() - started > PROJECT_WAIT_MS) throw new Error('另一个进程建 3050 项目太久没建完，等一会儿再试');
  try {
    const again = reusable(S, key);
    if (again) { steps.push(`沿用 3050 项目 ${again.projectId}（刚由另一个进程建好）`); return again; }
    return await createProject({S, key, shots, voice, caseId, steps});
  } finally { releaseProjectLock(); }
}
/** 第 1 步 FunASR 对好的整条逐字时间，收拾成 3050 对齐结果的格式（只留格式里有的字段），上传配音时交给 3050 直接用（v2.9.53）。
 *  字或音频和这条配音对不上（比如配音换过、时间没跟着换）就不交，由 3050 自己对齐。 */
function providedAlignment(S, voice, wav) {
  const a = readState('alignment-global.json');
  if (!a?.characters?.length || a.asrText !== voice.asrText || a.audioSha256 !== sha256(wav)) return null;
  const schema = readJson(path.join(S.root, 'schemas', 'montage-tts-character-frame-alignment.v1.schema.json'), null);
  const top = schema?.properties, item = schema?.properties?.characters?.items?.properties;
  if (!top || !item) return null;
  const pick = (o, props) => Object.fromEntries(Object.entries(o).filter(([k]) => Object.hasOwn(props, k)));
  return {...pick(a, top), characters:a.characters.map(c => pick(c, item))};
}
/** 下一个能用的项目号（baseId-pN，从 from 起）：目录已有的不用；3050 删过的也不用（3050 永久不让再用删过的号，用了新建能成、之后访问都 410，v3.1）。 */
export function freeProjectId(root, baseId, from = 1) {
  const receipts = path.join(root, '.project-deletions'), deleted = new Set(fs.existsSync(receipts) ? fs.readdirSync(receipts).filter(n => n.endsWith('.json')).map(n => n.slice(0, -5)) : []);
  let n = from, id = `${baseId}-p${n}`;
  while (fs.existsSync(path.join(root, 'multi-shot-projects', id)) || deleted.has(id)) { n += 1; id = `${baseId}-p${n}`; }
  return {n, id};
}
async function createProject({S, key, shots, voice, caseId, steps}) {
  const old = readState('studio-project.json');
  const baseId = `film-agent-${path.basename(FILM_DIR).replace(/[^A-Za-z0-9]/gu, '').slice(0, 13)}`.toLowerCase();
  const free = from => freeProjectId(S.root, baseId, from);
  // 1. 建项目（和页面新建一样：主案例、Prompt 包、字体样式、素材库快照），写第一、二层；3050 说编号已经有了（目录还没出来），就换下一个编号
  let {n, id:projectId} = free(1), created;
  for (let tries = 0; ; tries += 1) {
    created = await api('/api/projects', {projectId, displayName:`${task().name || '成片 Agent'} ${projectId.slice(-2)}`, asrText:voice.asrText, fps:FPS, concurrency:6, tts:{enabled:true}, caseDriven:{caseId}});
    if (created.status === 201 || created.value?.error !== 'PROJECT_ALREADY_EXISTS' || tries >= 3) break;
    ({n, id:projectId} = free(n + 1));
  }
  if (created.status !== 201) throw new Error(`3050 建项目失败（3050 开着吗？${S.api}）：${created.status} ${JSON.stringify(created.value).slice(0, 300)}`);
  const projectDir = path.join(S.root, 'multi-shot-projects', projectId);
  steps.push(`建 3050 项目 ${projectId}${old ? `（配音或切镜变了，不再用 ${old.projectId}）` : ''}`);
  const mp = await studioImport('pipeline-studio/lib/multi-shot-projects.mjs');
  const cd = await studioImport('pipeline-studio/lib/case-driven.mjs');
  const {layer1, plan, shotOutputs} = layersFor(shots, voice, caseId);
  mp.saveMultiShotPlan(projectDir, layer1);
  const validated = Object.fromEntries(Object.entries(shotOutputs).map(([id, out]) => [id, cd.validateCaseShotOutput(out)]));
  writeJson(path.join(projectDir, 'outputs', '02-case-plan.json'), plan);
  mp.saveMultiShotLayer2(projectDir, cd.assembleCaseLayer2({layer1, plan, shotOutputs:validated}));
  // 2. 上传整条配音：3050 建子镜头、按镜切开。逐字时间用第 1 步 FunASR 已经对好的那份（切镜也是按它切的），一起交给 3050 直接用，
  //    不再让 3050 用 Whisper 重听一遍（v2.9.53；11/24 测试片 3050 重听只对上 66.9%，导演改语速重配，白绕一圈）。
  const wav = fs.readFileSync(voice.file), alignment = providedAlignment(S, voice, wav);
  const up = await api(`/api/projects/${projectId}/tts-audio`, {fileName:'full-voiceover.wav', mimeType:'audio/wav', base64:wav.toString('base64'), voice:voice.voice, ...(alignment ? {alignment} : {})});
  if (up.status !== 202 && up.status !== 200) throw new Error(`上传配音失败：${up.status} ${JSON.stringify(up.value).slice(0, 300)}`);
  for (let i = 0; ; i += 1) {
    await sleep(3000);
    let job = {};
    try { job = (await api(`/api/projects/${projectId}`)).value?.job || {}; } catch { continue; } // 3050 对齐时偶尔连不上，下一轮再查
    if (job.stage === 'ttsUploadReady') break;
    if (job.status === 'failed') throw new Error(`3050 对齐配音失败：${job.error || job.label}。这是对齐的问题，不是配音的问题：不要重配音、不要改语速，把这条报错原样写进交付说明`);
    if (i > 400) throw new Error('3050 对齐配音超时');
  }
  steps.push(alignment ? '上传整条配音和第 1 步 FunASR 对好的逐字时间，3050 直接用这份时间切镜完成（没有重听）' : '上传整条配音，3050 对齐、切镜完成（第 1 步的逐字时间和这条配音对不上，交给 3050 自己对齐）');
  // 3. 不加转场（用户定）；配乐照主案例（3050 pickCaseBgm，和 Studio applyCaseBgm 同一套）
  const manifest = readJson(path.join(projectDir, 'project-manifest.json'));
  mp.saveTransitionPlan(projectDir, S.root, mp.noTransitionPlan(manifest.childRuns));
  const {createBgmLibrary} = await studioImport('pipeline-studio/lib/bgm-library.mjs');
  const profiles = readJson(path.join(S.root, 'bgm-library', 'profiles.json'), {tracks:{}}).tracks;
  const choice = cd.pickCaseBgm({caseValue:caseValue(), tracks:readJson(path.join(S.root, 'bgm-library', 'catalog.json'), {tracks:[]}).tracks, profiles});
  if (choice) {
    const track = createBgmLibrary({studioRoot:S.root}).resolve(choice.trackId);
    mp.saveProjectBackgroundMusic({projectDir, fileName:track.originalFileName || path.basename(track.file), mimeType:'audio/wav', base64:fs.readFileSync(track.file).toString('base64'), label:`照主案例：${choice.label}`, volume:choice.volume});
    writeJson(path.join(projectDir, 'runtime', 'case-bgm.json'), {...choice, at:new Date().toISOString()});
    steps.push(`配乐照主案例：${choice.label}（音量 ${choice.volume}）`);
  }
  const value = {projectId, key, createdAt:new Date().toISOString(), shots:{}, renders:[], ...(old ? {replaces:old.projectId} : {})};
  writeState('studio-project.json', value);
  return value;
}

/** 一镜写进 3050 要用的全部内容的指纹：画面文件和取法、包装元素和叠层画面、情绪、镜头帧数、画面整理的版本。没变就不重写这一镜。 */
const MEDIA_VERSION = 'v2.8-smooth-zoom-blur-fill'; // 画面整理（缓推、模糊底）改了算法时换这个，旧项目再合成会重写每镜
function shotFingerprint(shotId, alignment) {
  const v = readState(`visuals/${shotId}.json`) || {}, file = v.file || v.source, st = file && fs.existsSync(file) ? fs.statSync(file) : null;
  const p = readState(`packaging/${shotId}.json`), {elements} = shotElements(shotId, alignment);
  const layers = layersOf(shotId).map(l => ({...l, size:fs.existsSync(l.file) ? fs.statSync(l.file).size : null}));
  return sha256(JSON.stringify({media:MEDIA_VERSION, visual:{file, size:st?.size, mtime:st?.mtimeMs, start:v.start || 0, fit:v.fit || 'cover', zoom:Boolean(v.zoom)}, elements, layers, emotions:p?.resolved?.emotions || {},
    frames:alignment.totalFrames, ...(layers.some(l => l.fill) ? {swaps:baseSegments(layersOf(shotId), alignment).map(x => x.from)} : {})})); // 有换底的镜头才带（2026-11-26 换底规则改了，这些镜头要重写；别的镜头指纹不变）
}

/** 把每镜写成 3050 单镜头 authoring（画面 + 包装 + 这一镜的配音），只写改过的；写之前用 3050 编译时的 validate 原样查。 */
async function writeShots({project, shots, version, steps}) {
  const S = studio(), projectDir = path.join(S.root, 'multi-shot-projects', project.projectId), runDirOf = runId => path.join(S.root, 'runs', runId);
  const manifest = readJson(path.join(projectDir, 'project-manifest.json'));
  const mismatched = [], written = [], problems = [];
  for (const child of manifest.childRuns) {
    const runDir = runDirOf(child.runId), authoringFile = path.join(runDir, 'runtime', 'authoring.v4.json');
    const alignment = readJson(path.join(runDir, 'character-frames.json')), mine = readJson(stateFile('alignment', `${child.shotId}.json`));
    if (alignment.totalFrames !== mine.totalFrames || alignment.characters.some((c, i) => c.startFrame !== mine.characters[i]?.startFrame)) mismatched.push(child.shotId);
    const fingerprint = shotFingerprint(child.shotId, alignment);
    if (project.shots[child.shotId]?.fingerprint === fingerprint && fs.existsSync(authoringFile)) continue;
    const v = readState(`visuals/${child.shotId}.json`);
    const tmpClip = path.join(RUN_DIR, 'tmp', 'compose', `${child.shotId}-${version}.mp4`);
    // 一镜里换底（合成方案里列了几个底）：主画面到第一次换底，之后每段换成那一层（铺满整屏），整理好后首尾接成这一镜的底
    const segs = baseSegments(layersOf(child.shotId), alignment);
    // 句尾才换、离镜尾不到 MIN_SWAP_FRAMES 帧的换底合成时不换：过程里写一行（只是说明，不拦）
    for (const d of swapStarts(layersOf(child.shotId), alignment.characters || [], alignment.totalFrames, phraseIndex).dropped)
      steps.push(`${child.shotId} 换底「${d.layer.name}」念到「${d.layer.at}」才换，离镜尾 ${alignment.totalFrames - d.from} 帧（不到 ${MIN_SWAP_FRAMES} 帧），没换`);
    if (!segs.length) normalizeClip({source:v.file || v.source, out:tmpClip, frames:alignment.totalFrames, fps:FPS, start:v.start || 0, fit:v.fit || 'cover', zoom:Boolean(v.zoom)});
    else {
      const cuts = [0, ...segs.map(x => x.from), alignment.totalFrames], parts = [];
      cuts.slice(0, -1).forEach((from, i) => { const frames = cuts[i + 1] - from, part = tmpClip.replace(/\.mp4$/u, `-base${i}.mp4`), seg = i ? segs[i - 1].layer : null;
        // 换底用的 from_base（照案例虚化底）：按现在的对齐，从整理好的主画面上截这一段，和前后段一帧一帧接上
        const fb = seg?.source?.kind === 'from_base' ? fromBase({shotId:child.shotId, box:seg.source.box, blur:seg.source.blur, startFrame:from, endFrame:cuts[i + 1], totalFrames:alignment.totalFrames}) : null;
        if (fb?.problem) problems.push(`${child.shotId}：${fb.problem}`);
        const l = seg && fb?.file ? {...seg, file:fb.file} : seg;
        normalizeClip(l ? {source:l.file, out:part, frames, fps:FPS, start:0, fit:l.fit || 'cover', zoom:/\.(png|jpe?g|webp)$/iu.test(l.file)} : {source:v.file || v.source, out:part, frames, fps:FPS, start:v.start || 0, fit:v.fit || 'cover', zoom:Boolean(v.zoom)});
        parts.push(part); });
      concatClips(parts, tmpClip);
      steps.push(`${child.shotId} 一镜里换底 ${segs.length} 次（第 ${segs.map(x => x.from).join('、')} 帧）`);
    }
    const name = `${child.shotId}-agent-${sha(tmpClip).slice(0, 12)}.mp4`, target = path.join(runDir, 'assets', 'generated-images', name);
    fs.mkdirSync(path.dirname(target), {recursive:true}); fs.copyFileSync(tmpClip, target);
    // 3050 渲染打包要认生成素材的回执（assets/generated-assets.json）：登记这个文件、时长、尺寸
    const receiptFile = path.join(runDir, 'assets', 'generated-assets.json'), old = readJson(receiptFile, {schemaVersion:'montage.generated-visual-assets.v1', shotId:child.shotId, assets:[]});
    const media = probe(target);
    writeJson(receiptFile, {...old, generatedAt:new Date().toISOString(), assets:[...(old.assets || []).filter(a => a.fileName !== name),
      {sourceRef:'画面A', role:'baseVisual', assetId:`generated:${name}`, fileName:name, relativePath:`assets/generated-images/${name}`, aspectRatio:'16:9', kind:'video', contentType:'video/mp4', bytes:fs.statSync(target).size, sha256:sha(target), provider:`film-agent-${v.kind}`, durationSec:+media.duration.toFixed(6), width:media.width, height:media.height, source:v.file || v.source}]});
    const receipt = readJson(path.join(runDir, 'runtime', 'tts-receipt.json')) || {};
    const voiceFile = path.join(runDir, 'assets', 'audio', 'voiceover.wav');
    const p = readState(`packaging/${child.shotId}.json`);
    // 包装（大字、贴纸）+ 叠层画面：和存包装、存画面、存叠层时的检查同一份拼法（tools/lib/studio-check.mjs）
    // 叠层用 from_base 的：从上面这一镜整理好的底（含换底）按元素出现到消失的那几帧截下来裁框，和底一帧一帧对上（11/26 审查后改）
    const rawLayers = layersOf(child.shotId), wins = layerWindows(rawLayers, alignment.characters || [], alignment.totalFrames, phraseIndex), fromBaseFiles = new Set();
    const syncedLayers = rawLayers.map((l, i) => { if (l.source?.kind !== 'from_base' || l.fill) return l;
      const r = fromBase({shotId:child.shotId, box:l.source.box, blur:l.source.blur, startFrame:wins[i].startFrame, endFrame:wins[i].endFrame, totalFrames:alignment.totalFrames, baseClip:tmpClip});
      if (r.problem) { problems.push(`${child.shotId}：叠层「${l.name}」${r.problem}`); return l; }
      fromBaseFiles.add(r.file); return {...l, file:r.file}; });
    const {elements, overlays} = shotElements(child.shotId, alignment, {layers:syncedLayers});
    // 叠层画面的文件拷进这一镜的生成素材目录；视频要登记进回执（3050 渲染打包按回执认视频的时长和尺寸）
    const layerVideos = [];
    for (const o of overlays) {
      const dest = path.join(runDir, 'assets', 'generated-images', o.file);
      fs.copyFileSync(o.source, dest);
      if (o.kind === 'video') { const m = probe(dest); layerVideos.push({sourceRef:`叠层画面「${o.name}」`, role:'overlay', assetId:`generated:${o.file}`, fileName:o.file, relativePath:`assets/generated-images/${o.file}`,
        aspectRatio:`${m.width}:${m.height}`, kind:'video', contentType:'video/mp4', bytes:fs.statSync(dest).size, sha256:sha(dest), provider:'film-agent-layer', durationSec:+m.duration.toFixed(6), width:m.width, height:m.height,
        ...(fromBaseFiles.has(o.source) ? {timelinePrepared:true} : {})}); } // from_base 已按元素窗口截好：3050 不变速、从头播
    }
    if (layerVideos.length) { const cur = readJson(receiptFile); writeJson(receiptFile, {...cur, assets:[...(cur.assets || []).filter(a => !layerVideos.some(x => x.fileName === a.fileName)), ...layerVideos]}); }
    const authoring = {schemaVersion:'montage.single-shot.authoring.v4', shotId:child.shotId, timeline:{fps:FPS, totalFrames:alignment.totalFrames},
      background:{elementId:'background', assetId:`generated:${name}`, fit:'cover', blurPx:0}, elements,
      voiceover:{label:`${child.shotId} · TTS 口播`, kind:'audio', uri:`/runs/${child.runId}/assets/audio/voiceover.wav`, loop:false, volume:1, muted:false, playbackRate:1, preload:'auto', crossOrigin:'anonymous',
        durationSeconds:+probe(voiceFile).duration.toFixed(6), sha256:receipt.audio?.sha256 || sha(voiceFile), timebase:'shot-local'}};
    const errors = validateAuthoring(authoring, overlays);
    if (errors.length) { problems.push(...errors.map(e => `${child.shotId}：${e}`)); continue; }
    writeJson(authoringFile, authoring);
    writeJson(path.join(runDir, 'runtime', 'element-emotions.json'), {schemaVersion:'montage.element-emotions.v1', elements:p?.resolved?.emotions || {}});
    writeJson(path.join(runDir, 'runtime', 'film-agent-source.json'), {from:RUN_DIR, version, visual:v, layers:syncedLayers, packaging:p ? {input:p.input, log:p.log} : null});
    project.shots[child.shotId] = {fingerprint, runId:child.runId, at:new Date().toISOString()};
    written.push(child.shotId);
  }
  writeState('studio-project.json', project);
  if (problems.length) throw new Error(`3050 会拒（和它编译时同一套检查），还没合成：\n- ${problems.join('\n- ')}`);
  steps.push(written.length === manifest.childRuns.length ? `写入全部 ${written.length} 镜` : written.length ? `写入改过的 ${written.length} 镜：${written.join('、')}；其余沿用` : '每镜都没变，沿用');
  if (mismatched.length) steps.push(`注意：${mismatched.join('、')} 的逐字时间和切镜时算的不一样，包装按切镜时的帧写的`);
  return {projectDir, manifest};
}

/** 合并，再把合并稿里每一镜用 3050 的 validate 查一遍（和 3050 浏览器编译同一个函数），不过不渲染。 */
async function mergeChecked({projectDir, manifest, voice, steps}) {
  const {merged, muted, captions, sfx} = await mergeProject({projectDir, silent:silentStickers(readState, manifest.childRuns.map(c => c.shotId)), displayPairs:voice.displayPairs || []});
  const problems = merged.contentShots.flatMap(c => validateAuthoring(c.authoring).map(e => `${c.shotId}：${e}`));
  if (problems.length) throw new Error(`合并后 3050 会拒，还没渲染：\n- ${problems.join('\n- ')}`);
  const swapped = (captions?.applied || []).map(x => x.from + '→' + x.to).join('、'), missed = (captions?.skipped || []).join('、');
  if (swapped) steps.push(`字幕按显示的字换了 ${captions.applied.length} 处（${swapped}），配音和逐字时间照念的字`);
  if (missed) steps.push(`注意：${captions.skipped.length} 处显示 / 念法没换成（找不到这句，或逐字对不上）：${missed}`);
  if (!merged.continuousVoiceover) steps.push('注意：合成没用上整条配音');
  if (sfx?.改动?.length) { const muteN = sfx.改动.filter(x => x.改成 === '不出声').length; steps.push(`音效规则（同一个音效全片最多 2 次、相邻不同）：换了 ${sfx.改动.length - muteN} 处，${muteN} 处同类用满不出声（明细在 state/sfx-rule.jsonl）`); }
  steps.push(`合并完成：${merged.timeline.totalFrames} 帧${muted ? `，${muted} 张贴纸按标签不出声` : ''}`);
  return merged;
}

/** v2.9.1 硬关口：任务跑到第 4 步时，分镜合成方案要包装担的大字、表情包没放、也没在 set_packaging 的 skipped 写原因，就不合成。 */
export function packagingGate() {
  if (!stepRange(task()).includes(4)) return [];
  const open = packagingOpen();
  return open.length ? [`分镜合成方案要包装担的大字、表情包没落实（${open.length} 镜），先用 packaging.save 放上，或在 skipped 里写不放的原因：`, ...open.slice(0, 20), ...(open.length > 20 ? [`……还有 ${open.length - 20} 镜`] : [])] : [];
}

async function build({name}) {
  const problems = [...preflight(), ...packagingGate()];
  if (problems.length) throw new Error(`合成前检查没过：\n${problems.join('\n')}`);
  // v2.9.28：后台在先渲（或别的渲染在跑）就等它渲完，再接着用它的结果；同一时间只渲一份
  // v2.9.30：等完刚要占锁，恰好又起了一份先渲，就接着等它（总共最多等 BUILD_WAIT_MS），不直接报错
  let waited = 0;
  for (;;) {
    waited += await waitRenderFree({waitMs:Math.max(BUILD_WAIT_MS - waited, 0)});
    if (takeLock('build_film')) break;
    if (waited >= BUILD_WAIT_MS) throw new Error('还有一份渲染没结束，等一会儿再合成');
  }
  try { return await buildLocked({name, waited}); }
  catch (error) { throw explainBuildError(error); }
  finally { releaseLock(); }
}

/** 合成报错写清是哪一类（2026-11-26：教育片 1306 的 3050 背景检查卡住报 VIDEO_BACKGROUND_..._SOURCE_SAMPLE_FAILED，导演读成“某镜视频源坏了”，去改了 shot_030）。
 *  只有确定是渲染环境本身出的错，才在前面加一句“不是分镜、画面、素材、包装的问题，镜头不要动”；2026-11-30 复核后收窄成下面这张表，
 *  以前按 MULTI_SHOT_RENDER_ 前缀和 ffmpeg/ffprobe 字样认，会把内容问题（画面黑、素材缺、生成视频下载不全）也说成“别动镜头”，其实重新生成那一镜就能好。
 *  内容类（CONTENT_*、ASSET_*、AUTHORING_*、“3050 会拒”、合成前检查没过）和表外的一律原样交回，按提示改。 */
export const RENDER_ENV_ERRORS = [
  ['HyperFrames 渲染、检查没跑成', /MULTI_SHOT_RENDER_HYPERFRAMES_(?:RENDER_FAILED|CHECK_FAILED|CLI_MISSING)/u],
  ['渲染场景没准备好', /MULTI_SHOT_RENDER_SCENE_NOT_READY|window\.__hf not ready/u],
  ['背景检查这一批没跑成', /MULTI_SHOT_RENDER_VIDEO_BACKGROUND_BATCH_FAILED/u],
  ['超时', /\btimed? ?out\b|ETIMEDOUT/iu],
  ['进程被停掉', /SIGKILL|SIGTERM/u],
  ['3050 没开', /ECONNREFUSED/u],
  ['分段拼接后时长不对', /^拼完时长/u],
  ['没改的镜头两次渲染对不上', /两次渲染对不上/u],
  ['配乐混音没成', /BGM_MIX_FAILED/u],
  ['开头截取没成', /LEAD_CUT_FAILED/u],
];
const CONTENT_ERROR = /MULTI_SHOT_RENDER_(?:CONTENT|ASSET|AUTHORING)_|^合成前检查没过|^还有一份渲染没结束|会拒/u;
export function explainBuildError(error) {
  const message = String(error?.message || error || '');
  if (CONTENT_ERROR.test(message)) return error;
  const kind = RENDER_ENV_ERRORS.find(([, re]) => re.test(message));
  if (!kind) return error;
  return new Error(`渲染环境出错（${kind[0]}：3050 渲染这一步本身的问题，不是分镜、画面、素材或包装的问题，镜头和素材都不要动）：${message.slice(0, 800)}\n`
    + '处理：直接再调一次 compose.build；连着两次都这样，就停下，在交付说明里写明合成卡在渲染环境，不要为了这个报错换素材、重新生成或改分镜和包装。');
}
async function buildLocked({name, waited}) {
  const shots = readState('shots.json').shots, voice = readState('voice.json'), caseId = caseValue().caseId;
  const film = readState('film.json', {versions:[]});
  const version = `v${film.versions.length + 1}`, steps = waited > 2000 ? [`等后台先渲的那一遍渲完：${Math.round(waited / 1000)} 秒`] : [], started = Date.now();
  const project = await ensureProject({shots, voice, caseId, steps});
  const {projectDir, manifest} = await writeShots({project, shots, version, steps});
  const merged = await mergeChecked({projectDir, manifest, voice, steps});
  // 原生逐帧导出：不带配乐渲（只重渲改过的镜头），配乐最后混
  const cacheDir = stateFile('render-cache', project.projectId), last = project.renders.at(-1);
  fs.mkdirSync(cacheDir, {recursive:true});
  const clean = path.join(cacheDir, `${version}-clean.mp4`), snapshot = path.join(cacheDir, `${version}.authoring.json`);
  const previous = last && fs.existsSync(last.clean) && fs.existsSync(last.authoring) ? {clean:last.clean, authoring:readJson(last.authoring)} : null;
  const rendered = await renderClean({projectId:project.projectId, merged, previous, out:clean});
  steps.push(`渲染：${rendered.mode}。${rendered.说明}`);
  if (rendered.颜色提示?.length) steps.push(`画面颜色：${rendered.颜色提示.join('；')}`);  // 渲染打包时视频颜色换算没成（照常用原文件出片）
  const out = stateFile('films', `${name || '成片'}_${version}.mp4`);
  fs.mkdirSync(path.dirname(out), {recursive:true});
  steps.push(addBgm({clean, merged, projectId:project.projectId, out}));
  writeJson(snapshot, withoutBgm(merged));
  // 只留最近两版不带配乐的渲染（下一版拼接用上一版的）
  for (const r of project.renders.slice(0, -1)) { fs.rmSync(r.clean, {force:true}); fs.rmSync(r.authoring, {force:true}); }
  project.renders = [...project.renders.slice(-1), {version, clean, authoring:snapshot, mode:rendered.mode, changed:rendered.改动镜头, at:new Date().toISOString()}];
  writeState('studio-project.json', project);
  const entry = {version, file:out, projectId:project.projectId, seconds:+probe(out).duration.toFixed(2), frames:merged.timeline.totalFrames, continuousVoiceover:Boolean(merged.continuousVoiceover), steps,
    render:{mode:rendered.mode, changed:rendered.改动镜头, seconds:Math.round((Date.now() - started) / 1000)},
    shots:merged.contentShots.map(c => ({id:c.shotId, text:c.asrText, startFrame:c.startFrame, endFrame:c.endFrame})), at:new Date().toISOString()};
  writeState('film.json', {versions:[...film.versions, entry]});
  appendLog('films.jsonl', {version, file:out, projectId:project.projectId, seconds:entry.seconds, render:entry.render});
  return entry;
}

/** v2.9.28 后台先渲：画面和包装都齐了就整片渲一遍（不混配乐、不出成片版本，只进渲染缓存，合成时没改的直接用）。渲完又有新请求就再渲一次（只渲改过的）。 */
async function prerender() {
  for (let round = 1; round <= 3; round += 1) {
    const started = Date.now();
    const problems = [...preflight(), ...packagingGate()];
    if (problems.length) { console.log(`${new Date().toISOString()} 不先渲：${problems.slice(0, 3).join('；')}`); return; }
    if (!takeLock('prerender')) { console.log(`${new Date().toISOString()} 已经有一份渲染在跑，不重复渲`); return; }
    try {
      const shots = readState('shots.json').shots, voice = readState('voice.json'), caseId = caseValue().caseId, steps = [];
      const project = await ensureProject({shots, voice, caseId, steps});
      const version = `pre${round}-${Date.now().toString(36)}`;
      const {projectDir, manifest} = await writeShots({project, shots, version, steps});
      const merged = await mergeChecked({projectDir, manifest, voice, steps});
      const cacheDir = stateFile('render-cache', project.projectId), last = project.renders.at(-1);
      fs.mkdirSync(cacheDir, {recursive:true});
      const clean = path.join(cacheDir, `${version}-clean.mp4`), snapshot = path.join(cacheDir, `${version}.authoring.json`);
      const previous = last && fs.existsSync(last.clean) && fs.existsSync(last.authoring) ? {clean:last.clean, authoring:readJson(last.authoring)} : null;
      const rendered = await renderClean({projectId:project.projectId, merged, previous, out:clean});
      writeJson(snapshot, withoutBgm(merged));
      for (const r of project.renders.slice(0, -1)) { fs.rmSync(r.clean, {force:true}); fs.rmSync(r.authoring, {force:true}); }
      project.renders = [...project.renders.slice(-1), {version, clean, authoring:snapshot, mode:rendered.mode, changed:rendered.改动镜头, prerender:true, at:new Date().toISOString()}];
      writeState('studio-project.json', project);
      appendLog('prerender.jsonl', {round, mode:rendered.mode, changed:rendered.改动镜头, seconds:Math.round((Date.now() - started) / 1000), ...(rendered.颜色提示?.length ? {颜色提示:rendered.颜色提示} : {})});
      console.log(`${new Date().toISOString()} 先渲好了（第 ${round} 遍，${rendered.mode}，${Math.round((Date.now() - started) / 1000)} 秒）`);
    } finally { releaseLock(); }
    if (!requestedSince(started)) return;
  }
}

/** 几镜在 3050 里实际渲出来的样子：工作项目里写好、合并，打渲染包（不带配乐），用 HyperFrames 按时间截几张图（不出视频）。 */
async function previewShots(ids) {
  const shots = readState('shots.json').shots, voice = readState('voice.json'), caseId = caseValue().caseId, steps = [];
  const problems = preflight();
  if (problems.length) throw new Error(`还不能预览：\n${problems.join('\n')}`);
  const project = await ensureProject({shots, voice, caseId, steps});
  const {projectDir, manifest} = await writeShots({project, shots, version:'preview', steps});
  const merged = await mergeChecked({projectDir, manifest, voice, steps});
  const S = studio(), fps = merged.timeline.fps, items = merged.contentShots.filter(c => ids.includes(c.shotId));
  if (!items.length) throw new Error(`没有这些镜头：${ids.join('、')}`);
  const times = items.flatMap(c => [0.4, 0.85].map(k => +((c.startFrame + (c.endFrame - c.startFrame) * k) / fps).toFixed(3)));
  const {buildMultiShotRenderBundle} = await studioImport('pipeline-studio/lib/multi-shot-render-bundle.mjs');
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'film-agent-preview-')), stageDir = path.join(staging, project.projectId);
  try {
    fs.mkdirSync(path.join(stageDir, 'runtime'), {recursive:true});
    fs.copyFileSync(path.join(projectDir, '00-input.json'), path.join(stageDir, '00-input.json'));
    fs.symlinkSync(path.join(projectDir, 'assets'), path.join(stageDir, 'assets'), 'dir');
    writeJson(path.join(stageDir, 'runtime', 'authoring.multi-shot.v1.json'), withoutBgm(merged));
    buildMultiShotRenderBundle({studioRoot:S.root, projectsRoot:staging, runsRoot:path.join(S.root, 'runs'), projectId:project.projectId});
    const bundle = path.join(stageDir, 'runtime', 'render-bundle'), outDir = path.join(RUN_DIR, 'tmp', 'preview', `${Date.now()}`);
    fs.mkdirSync(outDir, {recursive:true});
    const cli = path.resolve(S.root, '..', '..', 'scripts', 'hyperframes', 'cli.mjs');
    const r = spawnSync(process.execPath, [cli, 'snapshot', bundle, '--at', times.join(','), '-o', outDir, '--no-end', '--describe', 'false', '--timeout', '20000'], {cwd:S.root, encoding:'utf8', maxBuffer:1 << 26, timeout:600_000, env:{...process.env, GEMINI_API_KEY:''}});
    const pngs = fs.readdirSync(outDir).filter(f => f.endsWith('.png')).sort().map(f => path.join(outDir, f));
    if (r.status !== 0 || pngs.length < times.length) throw new Error(`HyperFrames 截图没成：${String(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
    const images = items.flatMap((c, i) => [0, 1].map(k => ({file:pngs[i * 2 + k], label:`${c.shotId} ${k ? '快结束' : '中间'}「${c.asrText.trim().slice(0, 14)}」`})));
    return {images, steps};
  } finally { fs.rmSync(staging, {recursive:true, force:true}); }
}

export const TOOLS = [
  {name:'check_ready', description:'合成前的结构检查：配音、切镜、每镜画面都在，文件存在，任务跑到第 4 步时分镜合成方案要包装担的大字、表情包都落实了，每镜用 3050 编译时同一套检查查一遍（会被拒的直接列出来）。只查一定会让合成失败或丢东西的情况，不评价内容。',
    inputSchema:{type:'object', properties:{}},
    run: () => {
      const p = [...preflight(), ...packagingGate()], sb = readJson(stateFile('docs/storyboard.json'));
      // 合成方案里的画面元素没做出来：只列出来提示（底缺了 preflight 已经拒）
      const hints = (readState('shots.json')?.shots || []).flatMap(s => { const f = fulfillment(s.id, {storyboard:sb}); return [...f.没落实.filter(m => m.类.startsWith('画面')).map(m => `${s.id} ${m.类}：方案 ${m.方案} 个、实际 ${m.实际} 个（${m.缺的.join('、')}）`), ...f.提示.map(x => `${s.id} ${x}`)]; });
      return {...(p.length ? {能合成:false, 问题:p} : {能合成:true}), ...(hints.length ? {合成方案没落实_提示:hints} : {})};
    }},
  {name:'preview_shots', description:'看几镜在 3050 里实际渲出来的样子（大字、贴纸、字幕都在，和成片同一套渲染）：每镜截中间和快结束两张图，不出视频。一次最多 8 镜。存完包装、改完画面，对照自评时用它看真实效果，问题在出整片之前改掉。第一次要在 3050 建工作项目、对齐配音，慢一些；之后只写改过的镜头。',
    inputSchema:{type:'object', properties:{shot_ids:{type:'array', items:{type:'string'}, description:'最多 8 镜'}}, required:['shot_ids']},
    run: async ({shot_ids}) => {
      if (!shot_ids?.length || shot_ids.length > 8) throw new Error('一次给 1–8 镜');
      const {images, steps} = await previewShots(shot_ids);
      const sheet = contactSheet(images, path.join(RUN_DIR, 'tmp', 'compose', `preview-${Date.now()}.jpg`), {cols:4, width:400, title:`3050 实际渲染（${shot_ids.join('、')}）`});
      return withImages({镜头:shot_ids, 过程:steps}, [{file:sheet}]);
    }},
  {name:'build_film', description:'合成导出：在 3050 写入每镜画面和包装、不加转场、配乐照主案例、合并、原生逐帧导出 1920×1080 成片。同一条运行沿用一个 3050 项目，再导出时只重渲改过的镜头（其余沿用之前渲好的），配乐最后混。写入和合并后都用 3050 编译时同一套检查查一遍，会被拒的直接列出来、不渲染。每调一次出一个新版本（v1、v2…），之前的版本保留。返回成片路径和每镜一张的对照图。',
    inputSchema:{type:'object', properties:{name:{type:'string', description:'文件名前缀，如 产品名_成片Agent'}}},
    run: async ({name = '成片Agent'}) => {
      const entry = await build({name});
      const images = entry.shots.map(s => ({file:frameAt(entry.file, (s.startFrame + s.endFrame) / 2 / FPS, path.join(RUN_DIR, 'tmp', 'compose', `${entry.version}-${s.id}.jpg`), 400), label:`${s.id}「${s.text.trim()}」`}));
      const sheets = [];
      for (let i = 0; i < images.length; i += 24) sheets.push({file:contactSheet(images.slice(i, i + 24), path.join(RUN_DIR, 'tmp', 'compose', `${entry.version}-sheet-${i}.jpg`), {cols:4, width:400, title:`成片 ${entry.version}（${i + 1}–${Math.min(images.length, i + 24)}）`})});
      return withImages({版本:entry.version, 成片:entry.file, 秒:entry.seconds, 三〇五〇项目:entry.projectId, 过程:entry.steps}, sheets);
    }},
];
// v3.0 家族工具：见文件末尾 FAMILIES
const FAMILIES = [];
// v3.0 工具家族：合成只挂 build；dry_run 只做合成前检查
{
  const ready = TOOLS.find(t => t.name === 'check_ready'), film = TOOLS.find(t => t.name === 'build_film');
  FAMILIES.push({name:'build', description:'合成导出成片（不加转场、配乐照主案例、原生逐帧），每调一次出一个新版本。dry_run=true 只做合成前检查（配音、切镜、画面都在，合成方案落实了没有）。',
    inputSchema:{type:'object', properties:{...film.inputSchema.properties, dry_run:{type:'boolean', description:'true 只检查不合成'}}},
    logAs:args => (args?.dry_run ? 'check_ready' : 'build_film'),
    run:async ({dry_run, ...rest}) => (dry_run ? ready.run({}) : film.run(rest))});
}
if (process.argv.includes('--prerender')) { prerender().then(() => process.exit(0), error => { console.error(`先渲出错：${error.message}`); releaseLock(); process.exit(1); }); } else serve({name:'compose', tools:[...TOOLS, ...FAMILIES]});
