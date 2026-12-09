// 百炼 CosyVoice 最小试调：每个模型用一个音色合成一句话，确认这个账号能调通哪些模型；结果写进 tools/lib/cosyvoice-voices.json 的 probe 一节。
// 不批量：一共几次调用，每次一句话。调百炼要在沙箱外运行，并去掉 HTTPS_PROXY / NODE_USE_SYSTEM_CA（同 3050 scripts/cosyvoice-preset-voiceover.mjs）。
//   env -u HTTPS_PROXY -u NODE_USE_SYSTEM_CA node scripts/cosyvoice-probe.mjs
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const env = JSON.parse(fs.readFileSync(path.join(root, 'environment.json'), 'utf8'));
const studio = path.resolve(root, env.studio.root);
const libFile = path.join(studio, 'pipeline-studio/lib/cosyvoice-tts.mjs');
const {resolveCosyVoiceApiKey} = await import(pathToFileURL(libFile).href);
const BASE_URL = fs.readFileSync(libFile, 'utf8').match(/const BASE_URL = '([^']+)'/)[1];
const {apiKey} = resolveCosyVoiceApiKey();
if (!apiKey) { console.error('钥匙串里没有百炼 CosyVoice Key'); process.exit(1); }

const TEXT = '同一道题换个问法，你还会做吗？';
const TRIES = [
  {model:'cosyvoice-v3-flash', voice:'longshuo_v3'},
  {model:'cosyvoice-v3-plus', voice:'longanyang'},
  {model:'cosyvoice-v3-plus', voice:'longshuo_v3'},
  {model:'cosyvoice-v2', voice:'longshuo_v2'},
];
const outDir = path.join(root, 'runs', '_preflight-v24', 'voice-probe');
fs.mkdirSync(outDir, {recursive:true});
const results = [];
for (const t of TRIES) {
  const started = Date.now();
  const res = await fetch(`${BASE_URL}/services/audio/tts/SpeechSynthesizer`, {method:'POST', redirect:'error', headers:{authorization:`Bearer ${apiKey}`, 'content-type':'application/json'},
    body:JSON.stringify({model:t.model, input:{text:TEXT, voice:t.voice, format:'wav', sample_rate:24000, rate:1.15}})}).catch(e => ({ok:false, status:0, json:async () => ({code:'NETWORK', message:String(e.message)})}));
  const value = await res.json().catch(() => null);
  const url = value?.output?.audio?.url;
  let file = null;
  if (res.ok && url) {
    const audio = await fetch(String(url).replace(/^http:/u, 'https:'));
    if (audio.ok) { file = path.join(outDir, `${t.model}-${t.voice}.wav`); fs.writeFileSync(file, Buffer.from(await audio.arrayBuffer())); }
  }
  const row = {...t, ok:Boolean(file), http:res.status, code:value?.code || null, message:value?.message ? String(value.message).slice(0, 160) : null, characters:value?.usage?.characters ?? null, ms:Date.now() - started, file:file ? path.relative(root, file) : null};
  results.push(row);
  console.log(JSON.stringify(row));
}
const voicesFile = path.join(root, 'tools', 'lib', 'cosyvoice-voices.json');
const voices = JSON.parse(fs.readFileSync(voicesFile, 'utf8'));
voices.probe = {at:new Date().toISOString(), text:TEXT, results};
fs.writeFileSync(voicesFile, JSON.stringify(voices, null, 1) + '\n');
console.log('写进', path.relative(root, voicesFile));
