// 重做包装工具：看这条片子本身的信息（段落、镜头、时长），按 Agent 定的包装本地渲染导出。
// 画面和配音沿用复制出来的新 3050 项目；渲染时每镜的大字、贴纸换成本片状态里的新包装（没定包装的镜头不上字），其他不动。
// 合并、渲染都是 3050 现成的（tools/lib/studio-film.mjs），不花钱。
import fs from 'node:fs';
import path from 'node:path';
import {serve, withImages} from './lib/mcp.mjs';
import {studio, readState, writeState, stateFile, appendLog, readJson, writeJson, RUN_DIR} from './lib/env.mjs';
import {frameAt, contactSheet} from './lib/media.mjs';
import {mergeProject, renderProject, silentStickers} from './lib/studio-film.mjs';

const info = () => { const v = readState('film-info.json'); if (!v) throw new Error('这条片子还没准备好（编排器复制项目那一步没做）'); return v; };

async function render({name}) {
  const S = studio(), fi = info(), projectDir = path.join(S.root, 'multi-shot-projects', fi.project);
  const shots = readState('shots.json').shots, film = readState('film.json', {versions:[]}), version = `v${film.versions.length + 1}`;
  let withText = 0;
  for (const s of shots) {
    const runDir = path.join(S.root, 'runs', s.runId), file = path.join(runDir, 'runtime', 'authoring.v4.json'), a = readJson(file);
    const p = readState(`packaging/${s.id}.json`), total = a.timeline.totalFrames;
    const fresh = (p?.resolved?.elements || []).map(e => ({...e, startFrame:Math.min(e.startFrame, total - 1), endFrame:Math.min(e.endFrame, total)}));
    if (fresh.length) withText += 1;
    writeJson(file, {...a, elements:[...a.elements.filter(e => !['text', 'sticker'].includes(e.type)), ...fresh]});
    writeJson(path.join(runDir, 'runtime', 'element-emotions.json'), {schemaVersion:'montage.element-emotions.v1', elements:p?.resolved?.emotions || {}});
  }
  const {merged, muted} = await mergeProject({projectDir, silent:silentStickers(readState, shots.map(s => s.id))});
  const out = stateFile('films', `${name}_${version}.mp4`);
  const r = await renderProject({projectId:fi.project, merged, out});
  const entry = {version, file:r.file, projectId:fi.project, seconds:r.seconds, frames:merged.timeline.totalFrames, continuousVoiceover:Boolean(merged.continuousVoiceover),
    steps:[`${withText} 镜有新包装，其余不上字`, ...(muted ? [`${muted} 张贴纸按标签不出声`] : [])], shots:merged.contentShots.map(c => ({id:c.shotId, text:c.asrText, startFrame:c.startFrame, endFrame:c.endFrame})), at:new Date().toISOString()};
  writeState('film.json', {versions:[...film.versions, entry]});
  appendLog('films.jsonl', {version, file:r.file, projectId:fi.project, seconds:r.seconds});
  return entry;
}

export const TOOLS = [
  {name:'film_info', description:'这条片子本身的信息：每段的作用、主旨、对应案例哪几段，镜头数、时长、每段几镜。画面用 look.look（source=shots） 看。',
    inputSchema:{type:'object', properties:{}},
    run: () => {
      // 只给片子本身的信息；上一版包装的统计留在 film-info.json 给我们做对比，不给 Agent（免得朝“压数字”去做）
      const fi = info(), s = readState('shots.json');
      return {段落:fi.paragraphs || [], 镜头:s.shots.length, 秒:s.seconds, 每段镜头:Object.entries(s.shots.reduce((m, x) => (m[x.paragraph] = (m[x.paragraph] || 0) + 1, m), {})).map(([p, n]) => `第${p}段 ${n} 镜`).join('，'), 画面:'每镜画面和配音沿用原项目，不改；用 look.look（source=shots） 看'};
    }},
  {name:'render', description:'按现在定的包装渲染导出整条片子（复制出来的新项目，原生逐帧，不花钱，十几分钟）。每次出一个新版本（v1、v2…）。没调过 set_packaging 的镜头不上字；贴纸只有标了 sound 的才出声。返回成片路径和每镜一张的对照图。',
    inputSchema:{type:'object', properties:{name:{type:'string', description:'文件名前缀'}}},
    run: async ({name = '包装重做'}) => {
      const entry = await render({name});
      const images = entry.shots.map(s => ({file:frameAt(entry.file, (s.startFrame + s.endFrame) / 2 / 30, path.join(RUN_DIR, 'tmp', 'repack', `${entry.version}-${s.id}.jpg`), 400), label:`${s.id}「${s.text.trim()}」`}));
      const sheets = [];
      for (let i = 0; i < images.length; i += 24) sheets.push({file:contactSheet(images.slice(i, i + 24), path.join(RUN_DIR, 'tmp', 'repack', `${entry.version}-sheet-${i}.jpg`), {cols:4, width:400, title:`新包装 ${entry.version}（${i + 1}–${Math.min(images.length, i + 24)}）`})});
      return withImages({版本:entry.version, 成片:entry.file, 秒:entry.seconds, 过程:entry.steps}, sheets);
    }},
];
serve({name:'repack', tools:TOOLS});
