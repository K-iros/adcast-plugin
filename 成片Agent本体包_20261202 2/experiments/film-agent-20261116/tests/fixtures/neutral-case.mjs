// 单测共用：搭一个中性的假案例（不用登记的真实案例），配一份临时装配表（真实装配表的拷贝，cases / products 换成假的）。
//   neutralCase(opts) 返回 {dir, caseDir, caseId, productId, envFile, envObj, libDir, writeEnv, env, cleanup}
//   - 案例目录里写 case.json（镜头、案例卡、画面组合）；hdFrames 打开时每镜一张灰图（frames/hd/<id>.jpg，画风参考图要用）；
//   - blueprint / timeline / stickerSizes / cuts / asr / labels / frames10fps 按需写（案例合成拆解、参照数要读的那几样）；
//   - 装配表默认写在临时目录；envInRoot 打开时写进代码根目录（.env-<tag>-test-<pid>-<随机>.json），给按装配表所在目录找角色说明的工具用；
//   - cleanup() 删临时目录、根目录里的装配表，以及代码在 case-library/<假案例> 下写的缓存（case-facts.json、composition-work 等）。
// 只用中性假数据：镜头号 s001…、口播“s001的口播”、类型甲乙，不出现真实案例的编号、标题、口播。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const write = (file, value) => { fs.mkdirSync(path.dirname(file), {recursive:true}); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };
const rand = () => Math.random().toString(36).slice(2, 7);

/** 一镜（case.json 的字段）：口播、意思、画面都是按镜头号生成的中性文字。 */
export const neutralShot = (id, paragraph, start, end, visualSystem, extra = {}) => ({id, paragraph, start, end, seconds:Math.round((end - start) * 100) / 100, asr:`${id}的口播`,
  sameVisualAsPrevious:false, visualSystem, coreMeaning:`${id}的意思`, mappingStrategy:`${id}的映射`, picture:`${id}的画面描述`, whyItWorks:`${id}为什么有效`,
  renderRoute:'素材', mediumHint:'生成', keyText:[], otherPackaging:'', hd:`frames/hd/${id}.jpg`, ...extra});

export const DEFAULT_SHOTS = [neutralShot('s001', 'p01', 0, 2, '类型甲'), neutralShot('s002', 'p01', 2, 4, '类型乙'), neutralShot('s003', 'p02', 4, 6, '类型甲')];

export function neutralCase({shots = DEFAULT_SHOTS, caseCard = null, composition = null, extraCase = {}, hdFrames = false, blueprint = null,
  timeline = null, stickerSizes = null, cuts = null, asr = null, labels = null, frames10fps = null, product = true, envInRoot = false, tag = 'neutral', patchEnv = null} = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `film-agent-${tag}-`)), caseDir = path.join(dir, 'case');
  const caseId = `c-neutral-${process.pid}-${rand()}`, productId = `p-neutral-${process.pid}-${rand()}`, libDir = path.join(ROOT, 'case-library', caseId);
  const paragraphs = [...new Set(shots.map(s => s.paragraph))].map((id, i) => { const own = shots.filter(s => s.paragraph === id);
    return {id, role:`作用${i + 1}`, fromShot:own[0].id, toShot:own.at(-1).id, howWritten:`写法${i + 1}`, sentencePatterns:[`句式${i + 1}`], whyItWorks:`段${i + 1}为什么有效`}; });
  const duration = Math.max(...shots.map(s => s.end));
  write(path.join(caseDir, 'case.json'), {schemaVersion:'test', caseId, title:'测试案例', duration, spokenCharsPerSecond:5, asrText:shots.map(s => s.asr).join(''), shots,
    caseCard:caseCard || {playbook:'测试打法', voice:'测试讲述', rhythm:{cutRule:'跟着短句切'}, packaging:{}, paragraphs},
    composition:composition || [...new Set(shots.map(s => s.visualSystem))].map(name => ({name, whatItLooksLike:`${name}的样子`, usedFor:`${name}用在`})), ...extraCase});
  if (hdFrames) fs.mkdirSync(path.join(caseDir, 'frames', 'hd'), {recursive:true});
  if (hdFrames) for (const s of shots) spawnSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x667788:s=640x360', '-frames:v', '1', path.join(caseDir, 'frames', 'hd', `${s.id}.jpg`)]);
  const entry = {dir:caseDir};
  if (blueprint) { write(path.join(dir, 'blueprint.json'), blueprint); entry.blueprint = path.join(dir, 'blueprint.json'); }
  if (timeline) write(path.join(caseDir, 'timing', 'keytext-timeline.json'), timeline);
  if (stickerSizes) write(path.join(caseDir, 'timing', 'sticker-sizes.json'), stickerSizes);
  if (cuts) { write(path.join(dir, 'visual-cuts.json'), cuts); entry.visualCuts = path.join(dir, 'visual-cuts.json'); }
  if (asr) { write(path.join(dir, 'asr.json'), asr); entry.asr = path.join(dir, 'asr.json'); }
  if (labels) { for (const [id, v] of Object.entries(labels)) write(path.join(dir, 'packaging-refs', 'labels', `${id}.json`), v); entry.packagingRefs = path.join(dir, 'packaging-refs'); }
  if (frames10fps) { const framesDir = path.join(dir, 'frames10fps'); fs.mkdirSync(framesDir, {recursive:true}); frames10fps(framesDir); entry.frames10fps = framesDir; }
  const real = JSON.parse(fs.readFileSync(path.join(ROOT, 'environment.json'), 'utf8'));
  let envObj = {...real, cases:{[caseId]:entry}};
  if (product) {
    write(path.join(dir, 'product.json'), {name:'测试产品', product:'一门测试课', facts:[{id:'F1', text:'一共三节'}], rules:[]});
    envObj.products = {[productId]:{file:path.join(dir, 'product.json')}};
  }
  if (patchEnv) envObj = patchEnv(envObj);
  const envFile = envInRoot ? path.join(ROOT, `.env-${tag}-test-${process.pid}-${rand()}.json`) : path.join(dir, 'environment.json');
  const writeEnv = value => { fs.writeFileSync(envFile, JSON.stringify(value)); return envFile; };
  writeEnv(envObj);
  return {dir, caseDir, caseId, productId, envFile, envObj, libDir, writeEnv,
    /** 起工具服务用的环境变量：装配表指向这份假的，运行目录给 runDir。 */
    env:(runDir, extra = {}) => ({...process.env, AGENT_ENV_FILE:envFile, AGENT_RUN_DIR:runDir, AGENT_FILM_DIR:runDir, ...extra}),
    cleanup:() => { fs.rmSync(dir, {recursive:true, force:true}); fs.rmSync(libDir, {recursive:true, force:true}); if (envInRoot) fs.rmSync(envFile, {force:true}); }};
}
