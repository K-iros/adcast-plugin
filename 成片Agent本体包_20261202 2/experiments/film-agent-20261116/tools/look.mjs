// 看画面工具：取某一镜的画面（可叠上包装的近似预览）或成片任意时刻的截图，给导演和审片看。截图直接返回给大脑。
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {serve, withImages} from './lib/mcp.mjs';
import {family, alias, combine} from './lib/family.mjs';
import {readState, shotOf, RUN_DIR} from './lib/env.mjs';
import {frameAt, contactSheet} from './lib/media.mjs';
import {visualFrame as frameOfShot, withPackaging, withLayers} from './lib/preview.mjs';
import {actualAssembly, fulfillment} from './lib/assembly.mjs';
import {readJson, stateFile} from './lib/env.mjs';
import {STORYBOARD_FILE, planOf} from './lib/storyboard.mjs';
import {WEIGHTS} from './lib/composition.mjs';

const tmp = () => path.join(RUN_DIR, 'tmp', 'look');
const visualFrame = (shot, fraction, width) => frameOfShot(shot, fraction, width, tmp());
export const TOOLS = [
  {name:'look_shots', description:'看本片某几镜现在的画面（合成前）：每镜取 frames 张（1 = 中间；3 = 开头、中间、结尾），packaging=true 时叠上包装的近似预览（大字、贴纸的位置和大小，不含入场动画）。sheet=true 拼成一张对照图（镜头多时用，省上下文）。',
    inputSchema:{type:'object', properties:{shot_ids:{type:'array', items:{type:'string'}}, frames:{type:'integer'}, packaging:{type:'boolean'}, sheet:{type:'boolean'}}, required:['shot_ids']},
    run: ({shot_ids, frames = 1, packaging = true, sheet = false}) => {
      const fractions = frames >= 3 ? [0.1, 0.5, 0.9] : [0.5], width = sheet ? 480 : 640, images = [], missing = [];
      for (const id of shot_ids) {
        const shot = shotOf(id);
        for (const f of fractions) {
          const base = visualFrame(shot, f, width);
          if (!base) { missing.push(id); break; }
          images.push({file:packaging ? withPackaging(shot, base, f, width) : base, label:`${id} ${fractions.length > 1 ? `${Math.round(f * 100)}% ` : ''}「${shot.text.trim()}」`});
        }
      }
      if (!images.length) return `这些镜头还没有画面：${missing.join('、')}`;
      if (images.length > 16 && !sheet) throw new Error(`一次最多 16 张，这次 ${images.length} 张；用 sheet=true 或分几次看`);
      const note = missing.length ? `没有画面的：${missing.join('、')}` : `共 ${images.length} 张`;
      if (sheet) return withImages(note, [{file:contactSheet(images, path.join(tmp(), `shots-${Date.now()}.jpg`), {cols:4, width:400, title:'本片镜头（近似预览）'})}]);
      return withImages(note, images);
    }},
  {name:'blind_check', description:'只看画面能不能看懂（第 3 步出片后做）：每镜取中间一帧，底部字幕带模糊掉、不上包装，只标镜头号、不标口播，拼成对照图。逐镜问自己“只看画面，能猜出这句在讲什么吗”，先写下你猜的意思，再对口播（workspace.read（what=shots））；猜不出的就是核心项差距：重做或换素材，记进 workspace.record（kind=review）。交付前代码查第 3 步最后一次改画面之后做过这一轮。',
    inputSchema:{type:'object', properties:{shot_ids:{type:'array', items:{type:'string'}, description:'不给就全片'}}},
    run: ({shot_ids = null}) => {
      const sb = readJson(stateFile(STORYBOARD_FILE)), byPackaging = [];
      const shots = (readState('shots.json')?.shots || []).filter(s => !shot_ids?.length || shot_ids.includes(s.id)), images = [], missing = [];
      for (const shot of shots) {
        if (planOf(sb?.shots?.[shot.id])?.weight === 'packaging') { byPackaging.push(shot.id); continue; } // 意思靠包装的镜头不做只看画面，包装后看整体
        const raw = visualFrame(shot, 0.5, 400);
        if (!raw) { missing.push(shot.id); continue; }
        const base = withLayers(shot, raw, 0.5, 400); // 叠层画面算画面的一部分，大字、贴纸不上
        const out = path.join(tmp(), `blind-${shot.id}-${Date.now() % 1e6}.jpg`);
        // 底部字幕带（画面高的 76% 以下）重度模糊：客户素材里自带的字幕也看不到
        spawnSync('ffmpeg', ['-v', 'error', '-y', '-i', base, '-filter_complex', '[0:v]split[a][b];[b]crop=iw:ih*0.24:0:ih*0.76,boxblur=24:4[m];[a][m]overlay=0:H*0.76', out]);
        images.push({file:fs.existsSync(out) ? out : base, label:shot.id});
      }
      if (!images.length) return `这些镜头还没有画面：${missing.join('、')}`;
      const sheetsOut = [];
      for (let i = 0; i < images.length; i += 24) sheetsOut.push({file:contactSheet(images.slice(i, i + 24), path.join(tmp(), `blind-${Date.now()}-${i}.jpg`), {cols:4, width:400, title:`只看画面（字幕带已遮、不标口播）${images.length > 24 ? `：${i + 1}–${Math.min(images.length, i + 24)}` : ''}`})});
      return withImages({镜头:images.map(x => x.label), ...(missing.length ? {还没有画面:missing} : {}), ...(byPackaging.length ? {意思靠包装的镜头_不在这里看:{镜头:byPackaging, 怎么看:'包装做完后用 look.look（source=render） 或 compare.compare（step=packaging） 看画面、包装、口播合起来能不能一眼懂'}} : {}), 怎么做:'先逐镜写下只看画面猜的意思，再用 workspace.read（what=shots） 对口播；猜不出的重做或换素材，在 workspace.record（kind=review） 里按核心项记'}, sheetsOut);
    }},
  {name:'assembly_of', description:'看一镜现在实际搭了什么：底（主画面和一镜里换底的那几层）、叠在上面的画面、包装元素（大字、表情包），各自的来源；和分镜的合成方案并排，按元素数一数，没落实的列出来（包装没放、在 set_packaging 的 skipped 写了原因的不算）。只查有没有，不判搭得好不好。不给 shot_ids 就全片。',
    inputSchema:{type:'object', properties:{shot_ids:{type:'array', items:{type:'string'}}}},
    run: ({shot_ids = null}) => {
      const sb = readJson(stateFile(STORYBOARD_FILE)), shots = (readState('shots.json')?.shots || []).filter(s => !shot_ids?.length || shot_ids.includes(s.id));
      const rows = shots.map(s => { const plan = planOf(sb?.shots?.[s.id]), actual = actualAssembly(s.id), f = fulfillment(s.id, {storyboard:sb, actual});
        return {镜:s.id, 口播:s.text.trim(), ...(plan ? {合成方案:{效果:plan.effect, 意思靠:WEIGHTS[plan.weight] || plan.weight, 元素:(plan.elements || []).map(e => `${e.layer === '底' ? '底' : '叠'}·${e.kind}：${e.content}${e.at ? `（念到「${e.at}」）` : ''}`)}} : {合成方案:'分镜里没有（旧格式或还没写）'}),
          实际:actual, ...(f.没落实.length ? {没落实:f.没落实} : {}), ...(f.提示.length ? {提示:f.提示} : {})}; });
      const open = rows.filter(r => r.没落实);
      return {镜头:rows, 汇总:open.length ? `${open.length} 镜有没落实的元素：${open.map(r => r.镜).join('、')}` : '合成方案里的元素都落实了（或写了原因）'};
    }},
  {name:'look_film', description:'看合成好的成片（compose.build 之后）：给 times（秒）或 shot_ids（取每镜中间），返回成片截图（是正式渲染的画面，包装、字幕都在）。sheet=true 拼成对照图。不给参数就每镜一张拼成对照图。',
    inputSchema:{type:'object', properties:{times:{type:'array', items:{type:'number'}}, shot_ids:{type:'array', items:{type:'string'}}, sheet:{type:'boolean'}, version:{type:'string', description:'看哪一版，默认最新'}}},
    run: ({times = [], shot_ids = [], sheet = false, version = null}) => {
      const film = readState('film.json');
      if (!film?.versions?.length) return '还没有合成过成片（compose.build）';
      const v = version ? film.versions.find(x => x.version === version) : film.versions.at(-1);
      if (!v) throw new Error(`没有版本 ${version}`);
      const picks = times.map(t => ({t, label:`${t.toFixed(1)}s`}));
      const shots = shot_ids.length || times.length ? shot_ids : v.shots.map(s => s.id);
      for (const id of shots) { const s = v.shots.find(x => x.id === id); if (s) picks.push({t:(s.startFrame + s.endFrame) / 2 / 30, label:`${id}「${s.text.trim()}」`}); }
      const useSheet = sheet || picks.length > 12;
      const images = picks.map(p => ({file:frameAt(v.file, p.t, path.join(tmp(), `film-${v.version}-${Math.round(p.t * 10)}-${useSheet ? 400 : 800}.jpg`), useSheet ? 400 : 800), label:p.label}));
      if (!useSheet) return withImages(`成片 ${v.version}：${v.file}`, images);
      const sheets = [];
      for (let i = 0; i < images.length; i += 24) sheets.push({file:contactSheet(images.slice(i, i + 24), path.join(tmp(), `film-${v.version}-sheet-${i}.jpg`), {cols:4, width:400, title:`成片 ${v.version}（${i + 1}–${Math.min(images.length, i + 24)}）`})});
      return withImages(`成片 ${v.version}：${v.file}，共 ${images.length} 张`, sheets);
    }},
];
// v3.0 工具家族：看画面只挂 look，source 选看什么
TOOLS.push(await family({name:'look', key:'source', local:TOOLS, intro:'看画面。source 选看什么；参数说明里标了哪种用。', routes:{
  shots:{service:'self', tool:'look_shots', say:'合成前看本片几镜的画面，可叠包装预览。'},
  film:{service:'self', tool:'look_film', say:'看成片某几处的截图。'},
  blind:{service:'self', tool:'blind_check', say:'只看画面、不听口播，看观众能不能看懂。'},
  render:{service:'compose', tool:'preview_shots', say:'几镜在 3050 里真实渲染出来的样子（大字、贴纸、字幕都在）；平时用 shots 的叠加预览就够，要看真实效果再用。'},
}}));
serve({name:'look', tools:TOOLS});
