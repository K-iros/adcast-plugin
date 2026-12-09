// 量案例原片实际的画面切点（纯代码）：硬切用 ffmpeg 场景检测（scene > 0.3），渐变用 3050 lib/derivative-visual-cuts.mjs 的 detectSoftCuts（和 1→N 同一个检测），
// 0.25 秒内的合并成一个。再按段算：这段实际换了几次画面、和标注的镜头数比、画面比口播（标注的镜头边界）早切多少秒。
// 标注的镜头边界是按口播断的；原片常在上一句末尾就先换画面，所以卡里不再逐张写边界差异，看这里的数字。
//   node scripts/measure-visual-cuts.mjs [--case 40247430291]   → case-library/<案例>/visual-cuts.json
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const env = JSON.parse(fs.readFileSync(path.join(root, 'environment.json'), 'utf8'));
const arg = name => process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : null;
const caseId = arg('case') || Object.keys(env.cases)[0], entry = env.cases[caseId];
const source = path.resolve(root, entry.source), c = JSON.parse(fs.readFileSync(path.resolve(root, entry.dir, 'case.json'), 'utf8'));
const r2 = n => Math.round(n * 100) / 100;

const probe = JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=r_frame_rate,nb_frames', '-of', 'json', source], {encoding:'utf8'}).stdout).streams[0];
const [n, d] = probe.r_frame_rate.split('/').map(Number), fps = n / d, totalFrames = Number(probe.nb_frames);
const SCENE = 0.3;
const hardLog = spawnSync('ffmpeg', ['-v', 'info', '-i', source, '-an', '-vf', `scale=320:-2,select='gt(scene,${SCENE})',showinfo`, '-f', 'null', '-'], {encoding:'utf8', maxBuffer:64 * 1024 * 1024}).stderr;
const hardSeconds = [...hardLog.matchAll(/pts_time:([0-9.]+)/gu)].map(m => Number(m[1]));
const hardCuts = hardSeconds.map(s => Math.round(s * fps));
const {detectSoftCuts, SOFT_CUT_DETECTION} = await import(pathToFileURL(path.resolve(root, env.studio.root, 'pipeline-studio/lib/derivative-visual-cuts.mjs')).href);
const {softCuts} = await detectSoftCuts({source, fps, totalFrames, hardCuts});
const merged = [];
for (const t of [...hardCuts.map(f => ({f, kind:'硬切'})), ...softCuts.map(f => ({f, kind:'渐变'}))].sort((a, b) => a.f - b.f)) {
  if (merged.length && t.f - merged.at(-1).f < Math.round(0.25 * fps)) continue;
  merged.push(t);
}
const cuts = merged.map(x => ({seconds:r2(x.f / fps), kind:x.kind}));

const paragraphs = c.caseCard.paragraphs.map(p => {
  const shots = c.shots.filter(s => s.paragraph === p.id), start = shots[0].start, end = shots.at(-1).end;
  const inside = cuts.filter(x => x.seconds > start + 0.05 && x.seconds < end - 0.05);
  // 每个标注的“换画面”边界（sameVisualAsPrevious=false 的镜头开头），找附近（前 1.2 秒到后 0.5 秒）最近的实际切点
  const leads = shots.filter((s, i) => i > 0 && !s.sameVisualAsPrevious).map(s => {
    const near = cuts.filter(x => x.seconds >= s.start - 1.2 && x.seconds <= s.start + 0.5).sort((a, b) => Math.abs(a.seconds - s.start) - Math.abs(b.seconds - s.start))[0];
    return near ? r2(s.start - near.seconds) : null;
  }).filter(v => v !== null);
  const sorted = [...leads].sort((a, b) => a - b), median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
  return {id:p.id, 秒:r2(end - start), 标注镜头:shots.length, 标注换画面:shots.filter((s, i) => i === 0 || !s.sameVisualAsPrevious).length, 实际画面数:inside.length + 1, 实际切点:inside.map(x => x.seconds),
    实际画面数比标注镜头:r2((inside.length + 1) / shots.length), 平均每画面秒:r2((end - start) / (inside.length + 1)),
    画面比口播早切:{对上的边界:leads.length, 中位秒:median, 早切超过0点1秒的:leads.filter(v => v > 0.1).length, 说明:'正数 = 画面在标注的口播边界之前就切了'}};
});
const out = {caseId, source:path.relative(root, source), fps, totalFrames, method:`硬切 ffmpeg scene>${SCENE}；渐变 3050 detectSoftCuts（${SOFT_CUT_DETECTION.version}）；0.25 秒内合并`, cuts, paragraphs, film:{实际画面数:cuts.length + 1, 标注镜头:c.shots.length, 平均每画面秒:r2(c.duration / (cuts.length + 1))}, at:new Date().toISOString()};
const file = path.resolve(root, entry.cards, 'visual-cuts.json');
fs.mkdirSync(path.dirname(file), {recursive:true});
fs.writeFileSync(file, JSON.stringify(out, null, 1));
console.log(`${file}\n全片实际 ${out.film.实际画面数} 个画面（标注 ${c.shots.length} 镜），平均每画面 ${out.film.平均每画面秒} 秒`);
for (const p of paragraphs) console.log(`${p.id} ${p.秒}s 标注 ${p.标注镜头} 镜 → 实际 ${p.实际画面数} 个画面，早切中位 ${p.画面比口播早切.中位秒}s（${p.画面比口播早切.早切超过0点1秒的}/${p.画面比口播早切.对上的边界}）`);
