// 真实内容元素工具：用 HTML 把题目、步骤、数据、图表、履历排成真实的图片或短视频。必须真实的内容（讲题、数据）走这里，不交给视频模型。
// 两种：给 box（0–1000 的框）= 透明底元素，按框的大小截图，叠在这一镜的主画面上（分镜里的叠加层）；不给 box = 整屏 1920×1080 当主画面。
// 本机 Chrome for Testing（puppeteer-core）截图；给了 states 就逐个状态截图、按秒数拼成视频（比如讲题一步一步出来）。
// 兜底：排出来的字（按 1080p 画面算）小于 CARD_MIN_FONT_PX 就拒绝，写清哪几段字太小。
// 页面里能用的字体：3050 元素库的字体（和包装同一套）、系统 PingFang SC；公式可以直接写 MathML（<math>…</math>，Chrome 原生支持）或用上下标标签。
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {serve, withImages} from './lib/mcp.mjs';
import {ROOT, env, studio, stateFile, readState, writeState, appendLog, shotOf, RUN_DIR} from './lib/env.mjs';
import {frameAt, contactSheet} from './lib/media.mjs';
import {validateShot} from './lib/studio-check.mjs';

const require = createRequire(path.join(ROOT, '..', '..', 'package.json'));
const tmp = () => path.join(RUN_DIR, 'tmp', 'card');
const FONTS = [['Source Han Sans CN', 'source-han-sans-cn-heavy/SourceHanSansCN-Heavy.otf', 900], ['Source Han Sans CN', 'source-han-sans-cn-medium/SourceHanSansCN-Medium.otf', 500],
  ['Glow Sans SC Condensed', 'glow-sans-sc-condensed-heavy/GlowSansSC-Condensed-Heavy.otf', 900], ['Smiley Sans', 'smiley-sans-oblique/SmileySans-Oblique.ttf', 400],
  ['LXGW Marker Gothic', 'topcase-lxgw-marker-gothic/LXGWMarkerGothic-Regular.otf', 400], ['Ma Shan Zheng', 'topcase-ma-shan-zheng/MaShanZheng-Regular.otf', 400]];

const CARD_MIN_FONT_PX = 36; // 1080p 画面上看得清的最小字号（约画面高的 3.3%）
function page(html, css = '', background = '#ffffff', size = {width:1920, height:1080}) {
  const fonts = FONTS.map(([family, file, weight]) => `@font-face{font-family:"${family}";src:url("file://${path.join(studio().root, 'assets/fonts', file)}");font-weight:${weight};}`).join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><style>${fonts}
html,body{margin:0;width:${size.width}px;height:${size.height}px;overflow:hidden;background:${background};font-family:"Source Han Sans CN","PingFang SC",sans-serif;}
math{font-family:"STIX Two Math","Cambria Math",serif;}
${css}</style></head><body>${html}</body></html>`;
}

async function shoot(pages, size = {width:1920, height:1080}, transparent = false) {
  const puppeteer = require('puppeteer-core');
  const browser = await puppeteer.launch({executablePath:env().chrome, headless:true, args:['--allow-file-access-from-files', '--font-render-hinting=none']});
  try {
    const tab = await browser.newPage();
    await tab.setViewport({width:size.width, height:size.height, deviceScaleFactor:1});
    const out = [], small = [];
    for (const {html, file} of pages) {
      const htmlFile = file.replace(/\.png$/u, '.html');
      fs.writeFileSync(htmlFile, html);
      await tab.goto(`file://${htmlFile}`, {waitUntil:'load'});
      await tab.evaluate(() => document.fonts.ready);
      // 字号下限：所有看得见的文字节点的字号
      const tiny = await tab.evaluate(min => { const hits = []; const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) { const t = n.textContent.trim(); if (!t) continue; const el = n.parentElement, st = getComputedStyle(el), r = el.getBoundingClientRect();
          if (st.visibility === 'hidden' || st.display === 'none' || !r.width || !r.height) continue; const size = parseFloat(st.fontSize); if (size < min) hits.push(`「${t.slice(0, 16)}」${Math.round(size)}px`); }
        return hits; }, CARD_MIN_FONT_PX);
      if (tiny.length) small.push(...tiny.slice(0, 8));
      await tab.screenshot({path:file, type:'png', omitBackground:transparent});
      out.push(file);
    }
    if (small.length) throw new Error(`CARD_FONT_TOO_SMALL：这些字按 1080p 画面不到 ${CARD_MIN_FONT_PX}px，手机上看不清：${small.join('、')}。字号调大、内容拆成几屏（states），或者删掉不必要的字。`);
    return out;
  } finally { await browser.close(); }
}

export const TOOLS = [
  {name:'render_card', description:'排自制内容元素（分镜里 source=card）：要准确呈现的公开知识（原理、公式、题目和解法、成分表、公开数据图表）手里没有真实图片和客户素材时才用；品牌私有的内容（本品数据、证书、获奖、截图）只能用客户素材，不排成像证明的样子。给 box（0–1000 的框）= 透明底元素，叠在主画面上当一层（排成元素，别排成整页 PPT）；不给 box = 一张 1920×1080 的整屏卡，只在所引案例镜头本身就是整屏文字卡或数据卡时用。只放内容本身（算式、成分表、数据），提问、判断、强调交给包装；不要统一白框、项目符号、页眉页脚，“来源”这类标注记在分镜里、不上画面；质感像纸张、屏幕、手写批注。字按 1080p 画面不到 36px 会被拒绝。',
    inputSchema:{type:'object', properties:{name:{type:'string', description:'元素名，如 证据-第1步'}, html:{type:'string'}, css:{type:'string'}, background:{type:'string'}, states:{type:'array', items:{type:'object', properties:{html:{type:'string'}, seconds:{type:'number'}}, required:['html']}}, shot_id:{type:'string'}, box:{type:'object', description:'叠加元素的框（0–1000），给了就是透明底元素', properties:{x:{type:'number'}, y:{type:'number'}, w:{type:'number'}, h:{type:'number'}}, required:['x', 'y', 'w', 'h']}, at:{type:'string', description:'叠加元素念到哪几个字时出，默认镜头开头'}, why:{type:'string', description:'为什么这镜要用卡：文案意图 → 映射规则 → 卡上放什么'}}, required:['name']},
    run: async ({name, html = '', css = '', background = null, states = null, shot_id = null, why = '', box = null, at = null}) => {
      const element = Boolean(box), size = element ? {width:Math.max(40, Math.round(box.w * 1.92)), height:Math.max(40, Math.round(box.h * 1.08))} : {width:1920, height:1080};
      background = background || (element ? 'transparent' : '#ffffff');
      const safe = String(name).replace(/[^\p{L}\p{N}_-]+/gu, '-').slice(0, 40), dir = stateFile('media', 'cards'), stamp = Date.now();
      fs.mkdirSync(dir, {recursive:true}); fs.mkdirSync(tmp(), {recursive:true});
      const list = states?.length ? states : [{html, seconds:null}];
      if (!list.every(s => String(s.html || '').trim())) throw new Error('html 是空的');
      const pngs = await shoot(list.map((s, i) => ({html:page(s.html, css, background, size), file:path.join(dir, `${safe}-${stamp}-${i + 1}.png`)})), size, element && background === 'transparent');
      let file = pngs[0], kind = 'image', secs = [null];
      if (pngs.length > 1) {
        const shot = shot_id ? shotOf(shot_id) : null;
        const total = shot?.seconds || list.reduce((s, x) => s + (x.seconds || 1.5), 0);
        const given = list.reduce((s, x) => s + (x.seconds || 0), 0), blanks = list.filter(x => !x.seconds).length;
        secs = list.map(x => x.seconds || Math.max(0.3, (total - given) / Math.max(1, blanks)));
        const concat = path.join(dir, `${safe}-${stamp}.txt`);
        fs.writeFileSync(concat, pngs.map((p, i) => `file '${p}'\nduration ${secs[i].toFixed(3)}`).join('\n') + `\nfile '${pngs.at(-1)}'\n`);
        file = path.join(dir, `${safe}-${stamp}.mp4`);
        const r = element
          ? spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', concat, '-vf', 'fps=30,format=yuva420p', '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '24', '-auto-alt-ref', '0', (file = file.replace(/\.mp4$/u, '.webm'))])
          : spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', concat, '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', '-crf', '16', file]);
        if (r.status !== 0) throw new Error(`拼视频失败：${String(r.stderr).slice(-300)}`);
        kind = 'video';
      }
      const card = {name, file, kind, states:list.length, pngs, why, at:new Date().toISOString()};
      appendLog('cards.jsonl', {name, file, kind, shotId:shot_id, why, box});
      if (shot_id && element) {
        // 叠加层：记在 overlays/<镜>.json（一镜可以叠几层，同名覆盖）。合成时每层变成 3050 的图片元素叠在主画面上；多屏的按每屏一张图接力出（states 记每屏的图和秒数）。
        shotOf(shot_id);
        const list2 = (readState(`overlays/${shot_id}.json`)?.layers || []).filter(l => l.name !== name);
        const layers = [...list2, {name, file, kind, box, at, why, states:pngs.map((p, i) => ({file:p, seconds:secs[i]})), createdAt:card.at}];
        // 记下之前用 3050 编译时同一套检查查这一镜：叠加层压到别的元素、出了安全区，当场打回，不记
        const rejected = validateShot(shot_id, {layers});
        if (rejected.length) throw new Error(`「${name}」叠上去 3050 会拒这一镜（和它编译时同一套检查），没记为叠加层：\n- ${rejected.join('\n- ')}\n改框，或者先改这一镜的包装、去掉重复的叠加层再叠。`);
        writeState(`overlays/${shot_id}.json`, {shotId:shot_id, layers});
        appendLog('visuals.jsonl', {shotId:shot_id, kind:'overlay', name, box, why});
      } else if (shot_id) {
        shotOf(shot_id);
        const before = readState(`visuals/${shot_id}.json`);
        card.rejected = validateShot(shot_id); // 存画面时也查一遍（查出来的是这镜的包装或叠加层）
        writeState(`visuals/${shot_id}.json`, {shotId:shot_id, kind:'card', source:file, file, cardName:name, why, fit:'cover', start:0, at:card.at, generationHistory:before?.generationHistory || [], previous:before ? {kind:before.kind, name:before.name || before.cardName || before.file} : null});
        appendLog('visuals.jsonl', {shotId:shot_id, kind:'card', name, why});
      }
      const shots = pngs.map((p, i) => ({file:frameAt(p, 0, path.join(tmp(), `${safe}-${stamp}-${i + 1}.jpg`), 960), label:`${name} 第 ${i + 1}/${pngs.length} 屏`}));
      const images = shots.length > 3 ? [{file:contactSheet(shots, path.join(tmp(), `${safe}-${stamp}-sheet.jpg`), {cols:3, width:560, title:name})}] : shots;
      return withImages(`${card.rejected?.length ? `注意：这一镜现在 3050 会拒（包装或叠加层的问题，改了再合成）：${card.rejected.join('；')}\n` : ''}已排好「${name}」：${element ? `透明底元素（框 ${[box.x, box.y, box.w, box.h].join(',')}，${size.width}×${size.height}px），` : ''}${kind === 'video' ? `${pngs.length} 屏拼成的视频` : '一张图'}${shot_id ? (element ? `，已记为 ${shot_id} 的叠加层` : `，已设为 ${shot_id} 的画面`) : ''}。文件 ${file}`, images);
    }},
];
serve({name:'card', tools:TOOLS});
