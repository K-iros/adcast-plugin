// 案例讲述人画像（v3.2）：离线算好存 case-library/<案例>/narrator.json，3040 新建成片任务时按它把音色默认设成推荐音色；运行时不调模型。
//   node scripts/case-narrator.mjs <案例编号...>|--all [--model cosyvoice-v2] [--dry]
//   1. 性别：代码量讲述人音高。ffmpeg 取音频（案例目录有 demucs 分好的人声 audio/vocals.wav 就用它，没有用原片音轨：装配表 source，
//      源视频不在时用同目录的 audio16k.wav），8 kHz 单声道、50–1500 Hz 带通，YIN 逐 10 毫秒算基频，只取够响（不低于全片最响 5% 那档 30 dB 以内）
//      又有周期（YIN 差值 < 0.15）的帧，取基频中位数。界线 165 Hz：低于判男声、不低于判女声；150–180 Hz 算接近界线，这时案例卡里明说了男声 / 女声就照它。
//      依据：成年人说话基频的常用参考范围，男声约 85–180 Hz、女声约 165–255 Hz（Baken《Clinical Measurement of Speech and Voice》、Titze《Principles of Voice Production》），
//      两段在 165–180 Hz 有重叠，取女声下沿 165 Hz 当界线；广告口播语气上扬会比日常偏高，重叠区只标出来，不硬判。
//   2. 音色：本机 Codex 便宜档（装配表 limits.judgeModel）读案例卡的讲述描述（caseCard.voice 的 narratorForm、tone、persona），
//      从同性别的预置音色清单（tools/lib/cosyvoice-voices.json，和 voice 工具、3040 新建表单同一份）里挑 1 个首选、2 个备选，各一句理由。
//      代码核对：挑的音色在这个模型的清单里、性别和量出来的一致、三个不重复；不对就带着问题再问一次，还不对就不写。
//   模型默认 cosyvoice-v2：3040 新建表单默认和此前所有 Studio 任务都用它；--model 可换（要在试调通过的模型里）。
//   --dry：只量音高、列候选，不调 Codex、不写文件。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {ROOT, env, readJson, writeJson, resolveFromRoot, codexBrain} from '../tools/lib/env.mjs';

export const SR = 8000;
export const GENDER_LINE_HZ = 165, NEAR_LINE_HZ = [150, 180];
export const PITCH_BASIS = '成年人说话基频常用参考范围：男声约 85–180 Hz、女声约 165–255 Hz（Baken、Titze）。两段在 165–180 Hz 重叠，取女声下沿 165 Hz 当界线：低于判男声、不低于判女声；150–180 Hz 算接近界线（广告口播语气上扬会偏高），这时案例卡明说了男声 / 女声就照它。';
export const DEFAULT_MODEL = 'cosyvoice-v2';
export const VOICES_FILE = path.join(ROOT, 'tools', 'lib', 'cosyvoice-voices.json');

/** ffmpeg 解成 8 kHz 单声道浮点；去掉 50 Hz 以下的低频和 1500 Hz 以上（基频和低次谐波都在这里面）。 */
export function decodeAudio(file) {
  const r = spawnSync('ffmpeg', ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-af', 'highpass=f=50,lowpass=f=1500', '-ar', String(SR), '-f', 'f32le', '-'], {maxBuffer:1 << 30});
  if (r.status !== 0) throw new Error(`ffmpeg 读不了 ${file}：${String(r.stderr).trim().split('\n').at(-1)}`);
  const bytes = new Uint8Array(r.stdout);  // 复制一份，保证按 4 字节对齐
  return new Float32Array(bytes.buffer, 0, bytes.length >> 2);
}

/** YIN 逐帧基频：40 毫秒窗、10 毫秒步，60–500 Hz。返回每帧 {rms, f0|null, ap}。 */
export function yinTrack(x, {win = 0.04, hop = 0.01, fmin = 60, fmax = 500, threshold = 0.15} = {}) {
  const W = Math.round(win * SR), H = Math.round(hop * SR), tMin = Math.floor(SR / fmax), tMax = Math.ceil(SR / fmin);
  const d = new Float64Array(tMax + 1), c = new Float64Array(tMax + 1), out = [];
  for (let s = 0; s + W + tMax < x.length; s += H) {
    let e = 0; for (let i = 0; i < W; i += 1) e += x[s + i] * x[s + i];
    for (let tau = 1; tau <= tMax; tau += 1) { let sum = 0; for (let i = 0; i < W; i += 1) { const dv = x[s + i] - x[s + i + tau]; sum += dv * dv; } d[tau] = sum; }
    let run = 0; c[0] = 1;
    for (let tau = 1; tau <= tMax; tau += 1) { run += d[tau]; c[tau] = run > 0 ? d[tau] * tau / run : 1; }
    let best = -1;
    for (let tau = tMin; tau <= tMax; tau += 1) if (c[tau] < threshold) { while (tau + 1 <= tMax && c[tau + 1] < c[tau]) tau += 1; best = tau; break; }
    let f0 = null;
    if (best > 0) {
      let t = best;
      if (best > 1 && best < tMax) { const a = c[best - 1], b = c[best], n = c[best + 1], den = a - 2 * b + n; if (den > 0) t = best + 0.5 * (a - n) / den; }
      f0 = SR / t;
    }
    out.push({rms:Math.sqrt(e / W), f0, ap:best > 0 ? c[best] : 1});
  }
  return out;
}

const quantile = (list, p) => { const a = [...list].sort((m, n) => m - n); return a.length ? a[Math.min(a.length - 1, Math.max(0, Math.round((a.length - 1) * p)))] : null; };
const r1 = v => (v == null ? null : Math.round(v * 10) / 10);

/** 一个音频文件的基频统计：有声帧 = 够响（最响 5% 那档往下 30 dB 以内）且 YIN 找到了周期。 */
export function measurePitch(file) {
  const x = decodeAudio(file), frames = yinTrack(x);
  const gate = (quantile(frames.map(f => f.rms), 0.95) || 0) * 10 ** (-30 / 20);
  const f0 = frames.filter(f => f.f0 && f.rms >= gate && f.rms > 1e-4).map(f => f.f0);
  return {file, seconds:r1(x.length / SR), voicedSeconds:r1(f0.length * 0.01), median:r1(quantile(f0, 0.5)), p10:r1(quantile(f0, 0.1)), p90:r1(quantile(f0, 0.9))};
}

/** 案例卡里明说的男声 / 女声（只认明说的字眼，接近界线时用）。 */
export function genderFromText(text) {
  const s = String(text || ''), f = /女声|女性|女老师|女主播|女孩|女生/u.test(s), m = /男声|男性|男老师|男主播|男孩|男生/u.test(s);
  return f === m ? null : f ? '女' : '男';
}

/** 按基频中位判男女。text：案例卡讲述描述（接近界线时才看）；other：另一条音轨的中位数（判出来不一样也算拿不准）。 */
export function genderOf(median, {text = '', other = null} = {}) {
  if (!(median > 0)) throw new Error('没量出基频');
  const byPitch = median < GENDER_LINE_HZ ? '男' : '女';
  const near = median >= NEAR_LINE_HZ[0] && median <= NEAR_LINE_HZ[1];
  const disagree = other > 0 && (other < GENDER_LINE_HZ ? '男' : '女') !== byPitch;
  const said = genderFromText(text);
  if ((near || disagree) && said) return {性别:said, 接近界线:true, 依据:`基频中位 ${median} Hz${near ? '，接近界线' : ''}${disagree ? `，另一条音轨 ${other} Hz 判出来不一样` : ''}；案例卡明说是${said}声，照它`};
  return {性别:byPitch, 接近界线:near || disagree, 依据:`基频中位 ${median} Hz，${byPitch === '男' ? `低于 ${GENDER_LINE_HZ} Hz 判男声` : `不低于 ${GENDER_LINE_HZ} Hz 判女声`}${near ? '（接近界线，拿不太准）' : ''}${disagree ? `（另一条音轨 ${other} Hz 判出来不一样，拿不太准）` : ''}`};
}

/** 这个案例要量哪条音频：人声分离的优先，其次原片音轨。 */
export function audioSources(entry, caseDir) {
  const list = [];
  const vocals = path.join(caseDir, 'audio', 'vocals.wav');
  if (fs.existsSync(vocals)) list.push({kind:'人声分离', label:'案例目录 audio/vocals.wav（demucs 从原片分出的人声）', file:vocals});
  const source = entry.source ? resolveFromRoot(entry.source) : null;
  if (source && fs.existsSync(source)) list.push({kind:'原片', label:'原片音轨（装配表 source）', file:source});
  else if (source && fs.existsSync(path.join(path.dirname(source), 'audio16k.wav'))) list.push({kind:'原片', label:'原片音轨（源视频不在，用同目录 audio16k.wav）', file:path.join(path.dirname(source), 'audio16k.wav')});
  return list;
}

export const loadVoices = (file = VOICES_FILE) => readJson(file, {models:{}});
/** 试调通过的模型（没有试调记录就都算），和 voice 工具同一个判法。 */
export const okModels = voices => { const probe = voices.probe?.results; return Object.keys(voices.models || {}).filter(m => !probe || probe.some(r => r.model === m && r.ok)); };
/** 某模型下同性别的音色。 */
export function candidatesFor(voices, model, gender) {
  if (!okModels(voices).includes(model)) throw new Error(`模型 ${model} 不在试调通过的模型里（能用：${okModels(voices).join('、')}）`);
  return (voices.models[model] || []).filter(v => v.性别 === gender);
}

export const PICK_RULES = `你给短视频广告挑配音音色。给你：参考案例讲述人的描述（讲述形式、语气、人设）、代码从原片量出的讲述人性别，以及同一性别的预置音色清单（id｜名称｜风格）。
从清单里挑 1 个最贴近这个讲述人口吻的当首选，再挑 2 个和首选不同的当备选。看重：语气（快慢、松紧、冷热、笃定还是亲和）、年龄感、人设（老师、过来人、科普、损友之类）。
新片是整条画外音口播，音色要撑得住整条、听着自然；卡通、古风、老人、机器人、歌手这类特殊角色音，只有描述里明确是这种讲述人时才选。
每个写一句理由，说清贴在描述的哪一点。voice 照清单里的 id 抄，不要编。`;
const PICK_SCHEMA = {type:'object', additionalProperties:false, required:['首选', '备选'], properties:{
  首选:{type:'object', additionalProperties:false, required:['voice', '理由'], properties:{voice:{type:'string'}, 理由:{type:'string'}}},
  备选:{type:'array', items:{type:'object', additionalProperties:false, required:['voice', '理由'], properties:{voice:{type:'string'}, 理由:{type:'string'}}}}}};

/** 代码核对挑的结果：在清单里、性别对、三个不重复。返回 {ok, problems, pick}。 */
export function checkPick(result, candidates, gender) {
  const problems = [], byId = new Map(candidates.map(v => [v.id, v]));
  const all = [result?.首选, ...(Array.isArray(result?.备选) ? result.备选 : [])].filter(Boolean);
  if (!result?.首选?.voice) problems.push('没给首选');
  if (!Array.isArray(result?.备选) || result.备选.length < 2) problems.push('备选要 2 个');
  for (const p of all) {
    const v = byId.get(String(p.voice || '').trim());
    if (!v) problems.push(`「${p.voice}」不在给的${gender}声清单里`);
    else if (v.性别 !== gender) problems.push(`「${p.voice}」是${v.性别}声，讲述人是${gender}声`);
    if (!String(p.理由 || '').trim()) problems.push(`「${p.voice}」没写理由`);
  }
  const ids = all.slice(0, 3).map(p => String(p.voice || '').trim());
  if (new Set(ids).size !== ids.length) problems.push('首选和备选有重复');
  if (problems.length) return {ok:false, problems};
  const pack = p => { const v = byId.get(String(p.voice).trim()); return {voice:v.id, 名称:v.名称, 风格:v.风格, 理由:String(p.理由).trim()}; };
  return {ok:true, problems:[], pick:{首选:pack(result.首选), 备选:result.备选.slice(0, 2).map(pack)}};
}

/** 本机 Codex 便宜档挑音色（一问一答，拿到结果就收工）。 */
export async function codexJudge({instructions, prompt, schema, tag}) {
  const brain = await import(pathToFileURL(path.join(ROOT, codexBrain().adapter)).href), model = env().limits?.judgeModel || 'gpt-6.1-terra';
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), `case-narrator-${tag}-`));
  try {
    const r = await brain.run({brain:{...codexBrain(), model, reasoningSummary:'none'}, effort:'low', instructions, schema, servers:[], runDir, timeoutMs:180_000, finishOnTurn:true, prompt});
    return {result:r.result, failed:r.failed, model};
  } finally { fs.rmSync(runDir, {recursive:true, force:true}); }
}

/** 挑音色：带着上一次的问题最多问 2 次。judge 可换成假的（单测）。 */
export async function pickVoice({caseCard, caseCps = null, gender, model, candidates, judge = codexJudge, tag = 'case'}) {
  const voice = caseCard?.voice || {};
  const desc = typeof voice === 'string' ? {描述:voice} : {讲述形式:voice.narratorForm || '', 语气:voice.tone || '', 人设:voice.persona || ''};
  let problems = [], usedModel = null;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const prompt = JSON.stringify({讲述人:desc, ...(caseCps ? {案例口播每秒字数:caseCps} : {}), 讲述人性别:`${gender}声（代码按原片音高量的）`, 配音模型:model,
      音色清单:candidates.map(v => `${v.id}｜${v.名称}｜${v.风格}`), ...(problems.length ? {上一次的问题:problems} : {})}, null, 1);
    const r = await judge({instructions:PICK_RULES, prompt, schema:PICK_SCHEMA, tag});
    usedModel = r.model || usedModel;
    if (r.failed || !r.result) { problems = [`没交回结果：${r.failed || '空'}`]; continue; }
    const checked = checkPick(r.result, candidates, gender);
    if (checked.ok) return {...checked.pick, model:usedModel, attempts:attempt};
    problems = checked.problems;
  }
  throw new Error(`挑音色两次都没过核对：${problems.join('；')}`);
}

/** 一个案例的讲述人画像。entry：装配表 cases 里这一条；返回要写进 narrator.json 的内容。 */
export async function narratorFor({caseId, entry, model = DEFAULT_MODEL, voices = loadVoices(), judge = codexJudge, dry = false, now = () => new Date()}) {
  const caseDir = resolveFromRoot(entry.dir), caseJson = readJson(path.join(caseDir, 'case.json'));
  if (!caseJson) throw new Error(`读不到 ${caseId} 的 case.json`);
  const sources = audioSources(entry, caseDir);
  if (!sources.length) throw new Error(`${caseId} 找不到能量音高的音频（audio/vocals.wav、source 都不在）`);
  const measured = sources.map(s => ({...s, ...measurePitch(s.file)}));
  const main = measured[0], other = measured.find(m => m !== main) || null;
  if (!(main.voicedSeconds >= 5)) throw new Error(`${caseId} 有声帧只有 ${main.voicedSeconds} 秒，量不准`);
  const v = caseJson.caseCard?.voice || {}, text = typeof v === 'string' ? v : [v.narratorForm, v.tone, v.persona].filter(Boolean).join('；');
  const g = genderOf(main.median, {text, other:other?.median ?? null});
  const candidates = candidatesFor(voices, model, g.性别);
  if (candidates.length < 3) throw new Error(`${model} 的${g.性别}声音色不到 3 个`);
  const measure = {音频:main.label, 有声秒数:main.voicedSeconds, 基频P10:main.p10, 基频P90:main.p90, ...(other ? {对照音轨:{音频:other.label, 基频中位:other.median, 有声秒数:other.voicedSeconds}} : {}),
    界线:`${GENDER_LINE_HZ} Hz（低于判男声、不低于判女声；${NEAR_LINE_HZ[0]}–${NEAR_LINE_HZ[1]} Hz 算接近界线）`, 依据:PITCH_BASIS, 判断:g.依据, 接近界线:g.接近界线};
  if (dry) return {caseId, 性别:g.性别, 基频中位:main.median, 量法:measure, 候选:candidates.map(c => `${c.id}｜${c.名称}｜${c.风格}`)};
  const pick = await pickVoice({caseCard:caseJson.caseCard, caseCps:caseJson.spokenCharsPerSecond || null, gender:g.性别, model, candidates, judge, tag:caseId});
  return {caseId, 性别:g.性别, 基频中位:main.median,
    推荐音色:{model, voice:pick.首选.voice, 名称:pick.首选.名称, 风格:pick.首选.风格, 理由:pick.首选.理由},
    备选:pick.备选.map(p => ({model, voice:p.voice, 名称:p.名称, 风格:p.风格, 理由:p.理由})),
    算于:now().toISOString(), 量法:measure,
    讲述描述:typeof v === 'string' ? {描述:v} : {narratorForm:v.narratorForm || '', tone:v.tone || '', persona:v.persona || ''},
    挑选:{方式:'本机 Codex 便宜档按讲述描述从同性别清单里挑，代码核对在清单里、性别一致、不重复', 判断模型:pick.model || null, 候选:`${model} 的${g.性别}声 ${candidates.length} 个`, 问了几次:pick.attempts}};
}

const readJsonSafe = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
export const narratorFile = (caseId, libRoot = path.join(ROOT, 'case-library')) => path.join(libRoot, caseId, 'narrator.json');

async function main() {
  const args = process.argv.slice(2), opt = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : null; };
  const e = env(), model = opt('model') || DEFAULT_MODEL, dry = args.includes('--dry');
  const skip = new Set([opt('model')].filter(Boolean));
  const ids = args.includes('--all') ? Object.keys(e.cases || {}) : args.filter(a => !a.startsWith('--') && !skip.has(a));
  if (!ids.length) { console.error('用法：node scripts/case-narrator.mjs <案例编号...>|--all [--model cosyvoice-v2] [--dry]'); process.exit(1); }
  let failed = 0;
  for (const id of ids) {
    const entry = e.cases?.[id];
    if (!entry) { console.error(`${id}：装配表 cases 里没有`); failed += 1; continue; }
    try {
      const started = Date.now(), out = await narratorFor({caseId:id, entry, model, dry});
      // 人工指定过推荐音色的（narrator.json 里有“人工指定”），重算时只更新量出来的部分，推荐音色、备选和人工指定照旧保留
      const old = readJsonSafe(narratorFile(id));
      if (old?.人工指定) Object.assign(out, {推荐音色:old.推荐音色, 备选:old.备选, 人工指定:old.人工指定});
      if (!dry) writeJson(narratorFile(id), out);
      console.log(`${id}：${out.性别}声，基频中位 ${out.基频中位} Hz（${out.量法.判断}）${out.推荐音色 ? `；推荐 ${out.推荐音色.voice}（${out.推荐音色.名称}·${out.推荐音色.风格}）：${out.推荐音色.理由}；备选 ${out.备选.map(b => `${b.voice}（${b.名称}）`).join('、')}` : `；候选 ${out.候选.length} 个`}（${Math.round((Date.now() - started) / 1000)} 秒）`);
    } catch (error) { console.error(`${id}：没做成：${error.message}`); failed += 1; }
  }
  process.exit(failed ? 1 : 0);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
