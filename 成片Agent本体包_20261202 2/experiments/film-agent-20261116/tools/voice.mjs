// 配音工具：整条配音 + 逐字对齐，都包 3050 现成的能力。
//   配音：默认只走百炼 CosyVoice 预置音色（3050 scripts/cosyvoice-preset-voiceover.mjs，按段合成、统一到 -16 LUFS），不先试 MiniMax、也不回落到 MiniMax；
//   能用的模型和音色在 lib/cosyvoice-voices.json（官方清单 + 试调结果）。MiniMax（3050 lib/minimax-tts.mjs）代码保留，装配表或任务单的 providers 里有 minimax 才开。不做声音克隆。
//   配法（v2.9.9）：整条一次配完，没有段间接缝；整条一次配不成才按段配。
//   对齐（v2.9.4 起）：以脚本原文为准。本机 FunASR 听一遍当锚点，没对上的字按前后锚点推算（lib/voice-align.mjs）；漏念的那一句单独配、补进整条（最多 2 次），
//   还不行按估算兜底、标明是估算。识别不准、个别字对不上都不报错，也不退回改脚本；识别和稿子对不上的词列出来留给人听。
//   时长（v2.9.29）：不卡时长——按任务语速整条配一遍，多长就多长，照实报；不重配、不调速、不让导演删字（目标时长只用来定脚本字数）。
//   数字、单独的字母配音前由代码转成念法，字幕照原样显示（lib/spoken.mjs）。
// 成片合成只用这一整条配音；切镜时切开的片段只用来对齐时间。
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {serve, callTool} from './lib/mcp.mjs';
import {family, alias, combine} from './lib/family.mjs';
import {studio, studioImport, writeState, readState, stateFile, appendLog, readJson, caseValue, task, env} from './lib/env.mjs';
import {probe} from './lib/media.mjs';
import {spokenForm, displayPairsFor, scriptWriterOn, scriptReadings} from './lib/spoken.mjs';
import {alignFull, fitAndAlign} from './lib/voice-align.mjs';
import {voiceKey, awaitPrepared, markRunning, markDone} from './lib/voice-cache.mjs';
const PREPARE = process.env.FILM_VOICE_PREPARE === '1';  // v2.9.26：脚本存好后在后台提前配（runtime/voice-prepare.mjs），结果放缓存，不改正式配音

const FPS = 30;
const VOICES = () => readJson(path.join(path.dirname(fileURLToPath(import.meta.url)), 'lib', 'cosyvoice-voices.json')) || {models:{}};
/** 这次能用的配音服务：任务单 voice.providers > 装配表 tools.voice.providers > 只有百炼。 */
const providers = () => task().voice?.providers || env().tools?.voice?.providers || ['cosyvoice'];
/** 试调通过的百炼模型（没有试调记录就都算）。 */
const okModels = () => { const v = VOICES(), probe = v.probe?.results; return Object.keys(v.models).filter(m => !probe || probe.some(r => r.model === m && r.ok)); };
/** 音色属于哪个模型：先看给没给模型，再按音色找（v3-flash 优先）。 */
function modelFor(voice, model) {
  const v = VOICES(), models = okModels();
  if (model) { if (!models.includes(model)) throw new Error(`百炼模型 ${model} 这次不能用（能用：${models.join('、')}）`); if (voice && !(v.models[model] || []).some(x => x.id === voice)) throw new Error(`音色 ${voice} 不在 ${model} 的预置音色里（资料地图里的配音音色 看能用的）`); return model; }
  const hit = ['cosyvoice-v3-flash', 'cosyvoice-v3-plus', 'cosyvoice-v2'].filter(m => models.includes(m)).find(m => (v.models[m] || []).some(x => x.id === voice));
  if (voice && !hit) throw new Error(`音色 ${voice} 不在能用的百炼预置音色里（资料地图里的配音音色 看能用的）`);
  return hit || (models.includes('cosyvoice-v3-flash') ? 'cosyvoice-v3-flash' : models[0]);
}
const cleanEnv = () => { const e = {...process.env}; for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NODE_USE_SYSTEM_CA']) delete e[k]; return e; };

async function minimax({text, voice, speed, out}) {
  const tts = await studioImport('pipeline-studio/lib/minimax-tts.mjs');
  const {resolveTtsApiKey} = await studioImport('pipeline-studio/lib/tts-credentials.mjs');
  const {normalizeTtsLoudness} = await studioImport('pipeline-studio/lib/tts-loudness.mjs');
  const {apiKey} = resolveTtsApiKey({});
  if (!apiKey) throw new Error('钥匙串里没有 MiniMax Key');
  const meta = await tts.synthesizeMinimaxTtsToFile({apiKey, text, model:tts.MINIMAX_TTS_DEFAULT_MODEL, voice:voice || tts.MINIMAX_TTS_DEFAULT_VOICE, tune:{speed:speed || 1, pitch:0}, outputFile:out});
  const loudness = normalizeTtsLoudness(out);
  return {provider:'minimax', model:meta.model, voice:meta.voice, loudness};
}

function cosyvoice({paragraphs, voice, model, speed, out}) {
  const dir = path.dirname(out), scriptFile = path.join(dir, 'cosyvoice-script.json');
  fs.writeFileSync(scriptFile, JSON.stringify({paragraphs:paragraphs.map((text, i) => ({no:i + 1, text})), text:paragraphs.join('\n')}));
  const args = [path.join(studio().pipeline, 'scripts/cosyvoice-preset-voiceover.mjs'), '--script', scriptFile, '--out', out, '--model', model, '--voice', voice, '--rate', String(speed || 1)];
  const r = spawnSync(process.execPath, args, {cwd:studio().root, encoding:'utf8', env:cleanEnv(), timeout:15 * 60_000});
  if (r.status !== 0) throw new Error(`百炼配音失败：${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' / ')}`);
  // 配音脚本按段合成，每段打印“第 i/N 段 X 秒”：记下每段秒数，漏念时只重配那一段、按秒数拼回去
  const paragraphSeconds = [...r.stdout.matchAll(/第 (\d+)\/(\d+) 段 ([\d.]+) 秒/gu)].map(m => Number(m[3]));
  return {provider:'aliyun-cosyvoice', model, voice, paragraphSeconds:paragraphSeconds.length === paragraphs.length ? paragraphSeconds : null, log:r.stdout.trim().split('\n').slice(-2).join(' / ')};
}

/** 每段、每句的起止秒（给 Agent 看节奏用）。 */
export function timingSummary(alignment, paragraphs) {
  const chars = alignment.characters;
  let offset = 0;
  const out = paragraphs.map((text, i) => {
    const n = Array.from(text).length, slice = chars.slice(offset, offset + n);
    const sentences = [];
    let start = 0;
    const arr = Array.from(text);
    arr.forEach((ch, k) => { if (/[。！？!?；;]/u.test(ch) || k === arr.length - 1) { const part = slice.slice(start, k + 1); if (part.length) sentences.push({text:arr.slice(start, k + 1).join(''), start:+part[0].startSeconds.toFixed(2), end:+part.at(-1).endSeconds.toFixed(2)}); start = k + 1; } });
    const row = {段:i + 1, 字数:arr.filter(ch => /[\p{L}\p{N}]/u.test(ch)).length, start:+(slice[0]?.startSeconds || 0).toFixed(2), end:+(slice.at(-1)?.endSeconds || 0).toFixed(2), 句:sentences};
    offset += n + (i < paragraphs.length - 1 ? 1 : 0);
    return row;
  });
  return out;
}

// 建议语速倍数：当前案例的每秒字数 ÷ 音色 1 倍速时的每秒字数。音色的 1 倍速字数先用这次运行里上一条配音实测的（字数 ÷ 秒数 ÷ 当时的倍数），
// 没有就用一个粗估值（常见中文预置音色 1 倍速大约每秒 5.5 字，只是音色的性质，和案例无关）；配完返回实测每秒几字，对不上可以再配一次。
const NATURAL_CPS_GUESS = 5.5;
function suggestedSpeed() {
  const caseCps = caseValue()?.spokenCharsPerSecond, last = readState('voice.json');
  const natural = last?.charsPerSecond && last?.speed ? last.charsPerSecond / last.speed : NATURAL_CPS_GUESS;
  if (!caseCps) return 1;
  return Math.min(1.4, Math.max(0.8, Math.round(caseCps / natural * 20) / 20));
}

// v3.0（D7）：配音换了、字没变（换语速、换音色重配）：代码按新配音把原来的切镜重算一遍帧，镜头和已做好的画面、包装都保留；字变了才要重新切镜。
async function recutAfterVoice(original, texts) {
  const cut = readState('shots.json');
  if (!cut?.shots?.length) return null;
  const flat = list => String((list || []).join('')).replace(/\s+/gu, ''), shotText = flat(cut.shots.map(x => x.text));
  if (shotText !== flat(original) && shotText !== flat(texts)) { writeState('shots.json', {...cut, stale:'配音换了、字也变了，要重新切镜（shots.cut_shots）'}); return '字变了，要重新切镜'; }
  try { await callTool('shots', 'cut_shots', {shots:cut.shots.map(x => ({paragraph:x.paragraph, text:x.text, ...(x.note ? {note:x.note} : {})}))}); return '配音换了、字没变：代码按新配音重算了每镜的帧，镜头和已做好的画面、包装都保留，不用再切镜'; }
  catch (error) { writeState('shots.json', {...readState('shots.json'), stale:`配音换了，代码按原来的切镜重算帧没成（${error.message}），要重新切镜（shots.cut_shots）`}); return `要重新切镜：${error.message}`; }
}
export const TOOLS = [
  {name:'voice_options', description:'能选的配音音色：百炼 CosyVoice 普通话预置音色，按模型列，每个带名称、性别和风格（官方音色列表；模型都试调过）。按案例讲述人的口吻自己选。',
    inputSchema:{type:'object', properties:{model:{type:'string', description:'只看哪个模型的音色；不给就列全部能用的模型'}, gender:{type:'string', description:'只看男 / 女'}}},
    run: ({model = null, gender = null}) => {
      const v = VOICES(), models = okModels().filter(m => !model || m === model), tv = task().voice || {};
      return {能用的模型:models, 音色:Object.fromEntries(models.map(m => [m, (v.models[m] || []).filter(x => !gender || x.性别 === gender).map(x => `${x.id}｜${x.名称}｜${x.性别}｜${x.风格}`)])),
        默认:tv.voice ? `任务单定了：${tv.model || modelFor(tv.voice)} ${tv.voice}，语速 ${tv.speed || '按案例算'}` : `不给模型时用 ${modelFor(null)}；不给音色要自己选一个`,
        ...(providers().includes('minimax') ? {minimax:'这次也开了 MiniMax（provider=minimax 时用）'} : {}), 建议语速倍数:suggestedSpeed(), 说明:'v3 系列听感更自然，优先选；同名音色不同模型声音会有差别。建议倍数按当前案例的语速算；配完看实测每秒几字再调'};
    }},
  {name:'synthesize_voiceover', description:'把定稿的脚本配成一整条配音，并逐字对齐（几分钟）。paragraphs 按段给正文（段与段之间会留短停顿）；默认用百炼 CosyVoice 预置音色（model、voice 从 voice_options 里挑；音色不在那个模型的清单里会拒绝）；任务单定了音色时，不给 model / voice / speed 就用任务单的。统一到 -16 LUFS。paragraphs 按配音要念的字写（符号、字母写成念法）；屏幕上要显示成别的样子的句子（念的和显示的不一样，比如型号、单位符号），在 display 里成对给 {spoken 这句念的字, display 这句显示的字}，只给两份不一样的句子；底部字幕用显示的字，配音和逐字时间照念的字。数字、单独的字母由代码转成念法（字幕照原样显示），不用改稿。逐字对齐以脚本原文为准，识别不准、个别字没听到由代码推算，漏念的段由代码重配，都不报错、不用改稿；按任务语速整条配一遍，多长就多长，时长照实报，不卡时长（不重配、不调速、不让删字）。返回：用的哪个模型哪个音色、语速、总时长、对齐情况、每段每句的起止秒、每秒字数（和案例语速对比）。改了脚本就要重配。',
    inputSchema:{type:'object', properties:{paragraphs:{type:'array', items:{type:'string'}, description:'按段给要念的字（段与段之间留短停顿）；符号、单独的字母写成念法，数字代码会转；显示和念法不一样的句子另在 display 里成对给'}, provider:{type:'string', enum:['cosyvoice', 'minimax'], description:'默认 cosyvoice；minimax 只在这次开了时能用'}, model:{type:'string', description:'百炼模型，比如 cosyvoice-v3-flash'}, voice:{type:'string', description:'音色 id'}, speed:{type:'number', description:'语速倍数；不给就按当前案例的语速自动算（返回里有实际每秒几字和案例的对照）'},
      display:{type:'array', description:'显示和念法不一样的句子，成对给', items:{type:'object', properties:{spoken:{type:'string', description:'这句念的字，要和 paragraphs 里的原文一字不差'}, display:{type:'string', description:'这句在字幕里显示的字'}}, required:['spoken', 'display']}}}, required:['paragraphs']},
    run: async ({paragraphs, provider = null, model = null, voice = null, speed = null, display = []}) => {
      // v2.9：脚本交给写手写时，配音只用写手存的原文（导演只审不改）；单独的英文字母、阿拉伯数字由代码转成念法，字幕照原样显示
      let autoNote = null;
      if (scriptWriterOn() && readState('script.json')) {
        const saved = readState('script.json').paragraphs, flat = list => (list || []).map(t => String(t).replace(/\s+/gu, '')).filter(Boolean).join('\n');
        if ((paragraphs || []).length && flat(paragraphs) !== flat(saved) && flat(paragraphs) !== flat(saved.map(spokenForm))) throw new Error('这次脚本由子 Agent script-writer 写，导演不改稿：配音用 script-writer 存的那一版原文（paragraphs 给空数组，工具自己取）。数字、字母的念法由代码转换，配音和对齐的问题也由代码处理，都不用改稿。');
        paragraphs = saved;
      }
      const original = (paragraphs || []).map(t => String(t).replace(/\s+/gu, '').trim()).filter(Boolean);
      const auto = displayPairsFor(original), texts = original.map(spokenForm), joinedSpoken = texts.join('\n');
      const given = (display || []).map(p => ({spoken:spokenForm(String(p.spoken || '').replace(/\s+/gu, '')), display:String(p.display || '').trim()})).filter(p => !auto.some(a => a.spoken === p.spoken) && joinedSpoken.split(p.spoken).length === 2);
      display = [...auto, ...given];
      autoNote = auto.length ? `数字、字母的念法由代码转换了 ${auto.length} 句（字幕照原样显示）` : null;
      // 任务单定了音色（task.voice）就默认用它；Agent 显式给了就照 Agent 给的
      const tv = task().voice || {};
      provider = provider || (tv.provider === 'minimax' ? 'minimax' : 'cosyvoice');
      const baseSpeed = Number(tv.speed || speed || suggestedSpeed()), agentSpeed = speed != null; speed = Number(speed || baseSpeed);
      if (!providers().includes(provider)) throw new Error(`这次没开 ${provider}（能用：${providers().join('、')}）`);
      if (!texts.length) throw new Error('paragraphs 是空的');
      const asrText = texts.join('\n');
      // 显示 / 念法对照：念的那句要在稿子里能唯一找到，两份一样的不用存
      const displayPairs = display.map(p => ({spoken:String(p.spoken || '').replace(/\s+/gu, '').trim(), display:String(p.display || '').trim()})).filter(p => p.spoken && p.display && p.spoken !== p.display.replace(/\s+/gu, ''));
      for (const p of displayPairs) { const n = asrText.split(p.spoken).length - 1; if (n !== 1) throw new Error(`display 里念的「${p.spoken}」在稿子里${n ? `出现了 ${n} 次，写整句` : '找不到，要和 paragraphs 一字不差'}`); }
      const dir = stateFile('audio'); fs.mkdirSync(dir, {recursive:true});
      if (provider !== 'minimax') { voice = voice || tv.voice || null; if (!voice) throw new Error('要给 voice：用 资料地图里的配音音色 挑一个百炼音色'); model = modelFor(voice, model || tv.model || null); }
      const synth = async (list, rate, name) => {
        const out = path.join(dir, `${name}.wav`);
        return {out, ...(provider === 'minimax' ? await minimax({text:list.join('\n'), voice:voice || tv.voice || null, speed:rate, out}) : cosyvoice({paragraphs:list, voice, model, speed:rate, out}))};
      };
      // v2.9.9：整条一次配完（没有段间接缝，段落停顿交给配音自己）；整条一次配不成（比如太长被拒）才退回按段配
      let mode = '整条一次配';
      const whole = async (rate, name) => { if (mode === '整条一次配') { try { return await synth([texts.join('')], rate, name); } catch (error) { mode = `按段配（整条一次配没成：${String(error.message).slice(0, 80)}）`; } } return synth(texts, rate, name); };
      // v2.9.29：配音不卡时长（用户 11/23 定）——按任务语速整条配一遍，多长就多长，照实报；目标秒数只用来定脚本字数（planner）
      const target = task().targetSeconds;
      // v2.9.26：稿子和配音设置一样，后台已经配好（或正在配）就直接用，不重配
      const key = voiceKey({asrText, displayPairs, provider, model, voice, speed});
      if (!PREPARE) { const ready = await awaitPrepared(key); if (ready?.record && ready?.response) {
        writeState('alignment-global.json', ready.alignment); writeState('voice.json', {...ready.record, at:new Date().toISOString(), prepared:true});
        const recut = await recutAfterVoice(original, texts);
        appendLog('voice.jsonl', {...ready.log, fromPrepared:true, preparedSeconds:ready.seconds});
        return {...ready.response, ...(recut ? {切镜:recut} : {}), 说明:`脚本存好时已经在后台配好（用了 ${ready.seconds} 秒），稿子和设置没变，直接用`}; } }
      if (PREPARE) markRunning(key);
      const prepStarted = Date.now();
      // v2.9.26：语速先算好——按这个音色实测的快慢和字数算第一遍的语速（导演自己给了语速就照给的）
      const plan = {speed, why:agentSpeed ? '导演给了语速' : '任务语速'};
      // 1–3. 配整条、调语速 → 对齐、补漏念 → 补完再核时长，补句挤超了就按“整条 + 补句”重算语速整条重配一次（lib/voice-align.mjs fitAndAlign，v2.9.20）
      //    补句：漏掉的那一句单独配（同一个音色、同样语速）补进原位置；第 2 次补句尾逗号改句号、语速微调 0.02（百炼同样的输入每次配出来一样，原样再配没用）
      const patchSynthAt = rate => async (sentence, n) => (await synth([n >= 2 ? sentence.replace(/[，、；：,;:]$/u, '。') : sentence], n >= 2 ? +(rate + 0.02).toFixed(2) : rate, `voiceover-${Date.now()}-patch${n}`)).out;
      const fit = await fitAndAlign({whole:rate => whole(rate, `voiceover-${Date.now()}`), measure:f => probe(f).duration,
        align:(t, rate) => alignFull({wav:t.out, asrText, voice:t.voice, synth:patchSynthAt(rate), paragraphGap:mode === '整条一次配' ? 0 : 0.35}), speed, base:baseSpeed, target:null});
      const meta = fit.take, aligned = fit.aligned, tried = fit.tried; speed = fit.speed;
      const alignment = aligned.alignment, file = aligned.wav;
      let duration = fit.duration;
      const spoken = Array.from(asrText).filter(ch => /[\p{L}\p{N}]/u.test(ch)).length;
      const record = {file, asrText, paragraphs:texts, scriptParagraphs:original, readings:scriptReadings(), displayPairs, provider:meta.provider, model:meta.model, voice:meta.voice, speed, speedTried:tried, synthMode:mode, patches:aligned.patches, nearMisses:aligned.nearMisses, durationSeconds:+duration.toFixed(3), spokenChars:spoken, charsPerSecond:+(spoken / duration).toFixed(2),
        alignment:{provenance:alignment.timingProvenance, stats:alignment.funasr, warnings:alignment.warnings || [], rounds:aligned.rounds}, at:new Date().toISOString()};
      const log = {provider:meta.provider, voice:meta.voice, speed, firstSpeed:plan.speed, firstSpeedWhy:plan.why, mode, durationSeconds:record.durationSeconds, tried, alignment:alignment.funasr, rounds:aligned.rounds.length, patches:aligned.patches};
      const caseCps = caseValue()?.spokenCharsPerSecond || null;
      const limit = target ? {目标秒数:target, 时长说明:`配音不卡时长：多长就多长（这条 ${record.durationSeconds} 秒，目标约 ${target} 秒，只供参考），不因为时长重配、调速或删字`} : {};
      const st = alignment.funasr;
      const response = {...limit, ...(autoNote ? {念法:autoNote} : {}), 用的:`${meta.provider} ${meta.model} ${meta.voice}`, 语速倍数:speed, 总时长秒:record.durationSeconds, 口播字数:spoken, 每秒字数:record.charsPerSecond, 案例每秒字数:caseCps,
        对齐:`以脚本原文为准逐字对齐好了（本机 FunASR）：${st.念的字} 字里逐字对上 ${st.对上}、同位置听成别的字 ${st.同位置听成别的字}（时间照用）、按前后推算 ${st.推算}${st.漏念估算 ? `、疑似漏念按估算 ${st.漏念估算}` : ''}${aligned.patches.length ? `；漏念 ${aligned.patches.length} 句，单独配了补进去` : ''}。不用改稿`,
        配法:mode, ...(fit.refit ? {补句后重配:fit.refit} : {}), ...(aligned.patches.length ? {漏念补句:aligned.patches.map(p => `第 ${p.段} 段「${p.句}」单独配了补进 ${p.补在秒} 秒处`)} : {}),
        ...(aligned.nearMisses.length ? {识别和稿子对不上的词:{说明:'可能是配音念得不准，也可能只是识别不准；留给人听，不自动改稿', 词:aligned.nearMisses.slice(0, 30).map(x => `第 ${x.段} 段 ${x.秒} 秒「${x.稿子}」听成「${x.听成}」`)}} : {}),
        对齐提示:alignment.warnings || [], 每段:timingSummary(alignment, texts), 第一遍语速:plan.why};
      if (PREPARE) { markDone(key, {record, alignment, response, log, seconds:Math.round((Date.now() - prepStarted) / 1000)}); return response; }
      writeState('alignment-global.json', alignment);
      writeState('voice.json', record);
      { const recut = await recutAfterVoice(original, texts); if (recut) response.切镜 = recut; }
      appendLog('voice.jsonl', log);
      return response;
    }},
  {name:'voice_status', description:'看现在用的配音：哪家、音色、时长、每段起止。', inputSchema:{type:'object', properties:{}},
    run: () => { const v = readState('voice.json'); if (!v) return '还没配音'; const a = readState('alignment-global.json'); return {...v, 每段:a ? timingSummary(a, v.paragraphs) : null}; }},
];
// v3.0：配音挂 synthesize（音色表、配音现状改由资料文件和 workspace.read 取）
TOOLS.push(alias(TOOLS.find(t => t.name === 'synthesize_voiceover'), 'synthesize', {description:'整条配音并逐字对齐（几分钟）。脚本存上时代码已在后台配好，一般不用调；改了脚本要重配、或要换音色和语速时用（音色表在资料文件里）。'}));
serve({name:'voice', tools:TOOLS});
