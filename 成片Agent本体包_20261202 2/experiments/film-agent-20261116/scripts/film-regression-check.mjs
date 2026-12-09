#!/usr/bin/env node
// 测试片回归检查（2026-11-26 起每版测试片出来跑一遍；只读成片和运行状态，不进出片流程、不改任何东西、不花钱）。
//   node scripts/film-regression-check.mjs <运行目录名或路径> [--version v3] [--compare v2] [--out <目录>]
// 查三类，命中的配截图，人看：
//   1. 切镜后又大变一次：切镜后 12 帧内又突然换一次画面、之后稳住——开头那几帧是别的画面（万相参考图残留、上一镜的卡片多留 1 帧）。
//   2. 单帧闪：某一帧和前后都不像、前后两帧彼此很像。
//   3. 换底漏底：一镜里换底以后，之前的叠层卡片还压在新底上（写了 keep_after_swap 的算按设定留着）。直接看成片像素：框外的底大面积变了、卡片框中间几乎没变。
// 已知不算问题、但会被 1、2 扫到的：黑底上画中画淡入的第一帧是全黑；大字入场弹跳。看截图判断。
// --compare 给同一运行的另一版（版本号或成片路径）：每条标“上一版也有”或“新出现”，回归主要看新出现的。
// 换底位置按运行目录里现在的分镜叠层（state/layers）算，所有写了换底的都查，包括句尾太短、合成时不换的（成片里底没换，就判“变化不大”）。
// 结果：<out>/回归检查_<版本>.md 和截图；默认 out 是 <运行目录>/tmp/regression/。
// 第 3 类按“变了的像素占比”判（阈值和定法见 film-regression-frames.py），用美妆 1330 核过：v1 已知的 5 处漏底都认出来，v3 是 0 处。
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2), opt = k => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : null; };
const target = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
if (!target) { console.error('用法：node scripts/film-regression-check.mjs <运行目录名或路径> [--version v3] [--compare v2] [--out <目录>]'); process.exit(2); }
const runDir = fs.existsSync(target) ? path.resolve(target) : (() => {
  const dir = path.join(ROOT, 'runs'), hit = fs.readdirSync(dir).filter(n => n.startsWith(target));
  if (hit.length !== 1) { console.error(hit.length ? `匹配到多个运行：${hit.join('、')}` : `没找到运行：${target}`); process.exit(2); }
  return path.join(dir, hit[0]);
})();
process.env.AGENT_RUN_DIR = runDir; process.env.AGENT_FILM_DIR = runDir;
const {phraseIndex} = await import(pathToFileURL(path.join(ROOT, 'tools/lib/studio-check.mjs')).href);
const state = f => path.join(runDir, 'state', f), readJson = f => JSON.parse(fs.readFileSync(f, 'utf8'));
const versions = readJson(state('film.json')).versions || [];
const pick = v => v ? versions.find(x => x.version === v) : versions.at(-1);
const main = pick(opt('version'));
if (!main?.file || !fs.existsSync(main.file)) { console.error(`没找到成片：${opt('version') || '最新一版'}`); process.exit(2); }
const compareFile = (() => { const c = opt('compare'); if (!c) return null; const f = fs.existsSync(c) ? path.resolve(c) : pick(c)?.file; if (!f || !fs.existsSync(f)) { console.error(`没找到对比的成片：${c}`); process.exit(2); } return f; })();
const outDir = path.resolve(opt('out') || path.join(runDir, 'tmp', 'regression'));
fs.mkdirSync(outDir, {recursive:true});

// 换底：每个写了换底（fill）的层，念到 at 的那一帧；那一刻之前已经出现的叠层卡片和它们的框
const shots = main.shots.map(s => ({id:s.id, startFrame:s.startFrame, endFrame:s.endFrame})), shotAt = Object.fromEntries(shots.map(s => [s.id, s]));
const swaps = [];
for (const f of fs.existsSync(state('layers')) ? fs.readdirSync(state('layers')).filter(n => n.endsWith('.json')).sort() : []) {
  const shotId = f.replace(/\.json$/u, ''), layers = readJson(state(`layers/${f}`)).layers || [], st = shotAt[shotId];
  if (!st || !layers.some(l => l.fill)) continue;
  const chars = readJson(state(`alignment/${f}`)).characters || [];
  const startOf = l => { const k = l.at && chars.length ? phraseIndex(chars, l.at).index : -1; return k < 0 ? 0 : chars[k].startFrame; };
  for (const l of layers.filter(x => x.fill)) {
    const from = l.at && chars.length ? phraseIndex(chars, l.at).index : -1;
    if (from < 0) continue;
    const at = chars[from].startFrame;
    const overlays = layers.filter(x => !x.fill && x.box && startOf(x) < at).map(x => ({name:x.name || x.element || '叠层', box:x.box, keep:Boolean(x.keepAfterSwap)}));
    if (overlays.length) swaps.push({key:`${shotId} 念到「${l.at}」换底（镜内第 ${at} 帧，成片第 ${st.startFrame + at} 帧）`, shotId, filmFrame:st.startFrame + at, shotStart:st.startFrame, shotEnd:st.endFrame, overlays});
  }
}

const scan = (film, tag) => {
  const spec = path.join(outDir, `.spec-${tag}.json`);
  fs.writeFileSync(spec, JSON.stringify({film, out:path.join(outDir, tag), shots, swaps}));
  const r = spawnSync('python3', [path.join(ROOT, 'scripts/film-regression-frames.py'), spec], {encoding:'utf8', maxBuffer:64 << 20});
  fs.rmSync(spec, {force:true});
  if (r.status !== 0) { console.error(r.stderr || r.stdout); process.exit(1); }
  return JSON.parse(r.stdout);
};
const tag = main.version || 'latest', now = scan(main.file, tag), before = compareFile ? scan(compareFile, `compare-${opt('compare').replace(/[^\w.-]+/gu, '_').slice(-20)}`) : null;
const seen = h => before ? (before.flash.some(b => b.kind === h.kind && Math.abs(b.frame - h.frame) <= 1) ? '上一版也有' : '**新出现**') : '';
const leaks = now.swaps.filter(s => s.leak), beforeSwap = key => before?.swaps.find(s => s.key === key)?.verdict || '';

const md = [`# 测试片回归检查：${path.basename(runDir)} ${tag}`, '',
  `- 成片：\`${main.file}\`（${now.frames} 帧，${shots.length} 镜）${compareFile ? `\n- 对比：\`${compareFile}\`` : ''}`,
  `- 结果：切镜后又大变 ${now.flash.filter(h => h.kind === 'start').length} 处、单帧闪 ${now.flash.filter(h => h.kind === 'single').length} 处、换底 ${now.swaps.length} 处里漏底 ${leaks.length} 处${before ? `；新出现的闪帧 ${now.flash.filter(h => seen(h) === '**新出现**').length} 处` : ''}`,
  '- 黑底上画中画淡入的第一帧全黑、大字入场弹跳也会被扫到，按截图判断。', '',
  '## 闪帧', '', ...(now.flash.length ? [`| 成片帧 | 镜头 | 现象 |${before ? ' 对比 |' : ''}`, `|---|---|---|${before ? '---|' : ''}`, ...now.flash.map(h => `| ${h.frame} | ${h.shotId || ''} | ${h.text} |${before ? ` ${seen(h)} |` : ''}`)] : ['没有。']), '',
  '## 换底', '', ...(now.swaps.length ? [`| 换底 | 判定 | 框外变了 | 卡片框中间变了 |${before ? ' 对比那版 |' : ''}`, `|---|---|---|---|${before ? '---|' : ''}`,
    ...now.swaps.map(s => `| ${s.key} | ${s.verdict} | ${s.outside ?? ''} | ${s.overlays.map(o => `${o.name} ${o.inside ?? ''}${o.keep ? '（keep）' : ''}`).join('；')} |${before ? ` ${beforeSwap(s.key)} |` : ''}`)] : ['没有换底时还在的叠层。']), '',
  '## 截图', '', ...now.sheets.map(f => `![](${path.basename(f)})`), ...(before?.sheets || []).map(f => `对比那版：![](${path.basename(f)})`)];
const report = path.join(outDir, `回归检查_${tag}.md`);
fs.writeFileSync(report, md.join('\n') + '\n');
console.log(md.slice(2, 5).join('\n'));
for (const h of now.flash) console.log(`  闪帧 ${h.text}${before ? `｜${seen(h).replace(/\*/gu, '')}` : ''}`);
for (const s of now.swaps.filter(x => x.verdict !== '正常')) console.log(`  换底 ${s.key}：${s.verdict}${before ? `｜对比那版：${beforeSwap(s.key)}` : ''}`);
console.log(`报告：${report}`);
