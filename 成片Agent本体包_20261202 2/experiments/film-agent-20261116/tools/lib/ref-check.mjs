// 参考图交出去前先核一遍（v3.2，参考图服务第一版）：让便宜的看图模型对照本镜提示词看这张参考图，会不会被照搬坏（人、别家的东西、同类但样子不对、版式）。
// 代码只执行模型的判断（冲突就换下一张、都不行就不附），不自己判内容。只用在万相视频上（generate.mjs，和剪帧同一个判断）：
//   万相会把同类的参考图主体照搬进画面（11/25 美妆测试片里的人物性别、别家的商品、上下拼版式、实拍和动画画法不对都出过）；Codex 生图不照搬（1354 判冲突的 18 对，生成的图没有一张带进参考图里的东西），Seedance 也没见照搬，这两种照旧不核。
// 结果缓存在 state/ref-check.json（参考图文件哈希 + 本镜提示词哈希 + 判定说明版本），同一对不重复看。
// 判不成（超时、出错、格式不对，不重试）就照旧附（和没有这一步时一样），记明没判成。
// 用哪个模型：装配表 limits.refCheck = {backend:'codex'|'agy', model} 可改；不写用 DEFAULT（v3.2 用 1706 的真实对子比过，见交接）。
// 测试用：AGENT_REF_CHECK_MOCK 指向假的判定模块（tests/fixtures/ref-check-mock.mjs）；单测里（NODE_TEST_CONTEXT、假 Seedance、假生图）没给假模块就不看图、照旧附。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {ROOT, RUN_DIR, env, readState, writeState, codexBrain, withLock, resolveFromRoot} from './env.mjs';

export const DEFAULT = Object.freeze({backend:'codex', model:null}); // model 不写：codex 用 limits.judgeModel，agy 用 AGY_MODEL
export const AGY_MODEL = 'gemini-4-hydrogen-high';
export const MAX_CHECKED = 3; // 一镜最多看几张（第一张 + 再试 2 张）
// 11/26（指挥会话定）：单次看图最多 90 秒、判不成不重试；一镜看图合计最多 2 分钟，超过就按判不成处理（照旧附正在看的这张）。实测单次平均 14 秒、最长 57 秒。
export const CALL_TIMEOUT_MS = 90_000, PICK_BUDGET_MS = 120_000, MIN_CALL_MS = 15_000;

export const REF_CHECK_RULES = `你在检查一张参考图能不能附给视频生成模型。这个模型会学参考图的光线、色调和质感；参考图的主体和这一镜要拍的是同一类东西时，它常常直接照着参考图里的那个东西画（人、商品、局部特写、版式都会照搬）；主体完全不是一类时，它只在开头几帧带一下参考图（代码会剪掉），后面照提示词画。
只在下面四种情况判冲突（照搬了就会画错）：
1. 人：这一镜要拍人，参考图里也有显眼的人，但性别或年龄段明显不一样；或者提示词写明不露脸、只拍局部，参考图却是清楚的正脸大特写。
2. 别家的东西：参考图里有一件显眼的商品或包装（拿在手里、摆在画面中间、特写），或者显眼的 Logo、屏幕界面、招牌，而提示词没写要这件东西，或者写的是同一类东西：生成模型常把它照搬进画面，变成别家的产品。背景里成排的货品、货架上的东西不算。
3. 同类但画法不对：参考图和这一镜拍的是同一类东西（同是人、同是手、同是一类物件或同一类场景），但画法明显不一样：一个是实拍，一个是动画、卡通或 3D 渲染，照搬就画错。只是颜色、形状、衣服、角色长相不同，不算。
4. 版式：参考图被分成内容不同的几块（上下两层拼接、左右分屏、画中画、字卡、图表或文献页），这一镜要的是一整幅画面。仔细看有没有一条横线或竖线把画面分成两块不同的内容。
不算冲突：参考图主体和这一镜要拍的完全不是一类（动物和液体、卡通角色和实拍人物、人和图表这样差得很远）；背景、景别、机位、颜色深浅、画风细节不同；提示词没写到的细节；图上的模糊、色块、黑条（去字和打码留下的处理痕迹）。
拿不准就判不冲突。理由写一句：冲突的写清参考图里是什么、提示词要的是什么；不冲突的写“没有冲突”。`;
export const REF_CHECK_SCHEMA = {type:'object', additionalProperties:false, required:['冲突', '方面', '理由'], properties:{
  冲突:{type:'boolean'}, 方面:{type:'array', items:{type:'string', enum:['人', '别家的东西', '同类画法不对', '版式']}}, 理由:{type:'string'}}};

const hashOf = value => crypto.createHash('sha256').update(value).digest('hex').slice(0, 20);
// 缓存键带判定说明的版本：说明改了，旧的判断不再用
export const RULES_TAG = hashOf(REF_CHECK_RULES).slice(0, 8);
export const cacheKey = (refFile, prompt) => `${hashOf(fs.readFileSync(refFile))}:${hashOf(String(prompt || '').trim())}:${RULES_TAG}`;
const config = () => { const c = env().limits?.refCheck || {}; return {backend:c.backend || DEFAULT.backend, model:c.model || DEFAULT.model}; };
const inTest = () => Boolean(process.env.NODE_TEST_CONTEXT || process.env.AGENT_SEEDANCE_MOCK || process.env.AGENT_IMAGE_MOCK);
const askText = (prompt, use) => `本镜的画面提示词：\n${String(prompt).trim()}\n\n附的图是准备附上的${use}。按要求判断，只回结果。`;

/** 真的问一次模型（benchmark 脚本也直接用）：返回 {result, seconds, model, failed}。 */
export async function askModel({refFile, prompt, backend, model, runDir, use = '画风参考图', timeoutMs = CALL_TIMEOUT_MS}) {
  const started = Date.now();
  fs.mkdirSync(runDir, {recursive:true});
  if (backend === 'agy') {
    const cfg = env().brains?.antigravity;
    if (!cfg?.adapter) return {failed:'装配表里没有 agy（brains.antigravity）', seconds:0};
    const brain = await import(pathToFileURL(resolveFromRoot(cfg.adapter)).href), m = model || AGY_MODEL;
    const r = await brain.run({brain:{...cfg, model:m}, instructions:REF_CHECK_RULES, prompt:askText(prompt, use), servers:[], schema:REF_CHECK_SCHEMA, runDir, timeoutMs, images:[refFile], noWait:true});
    return {result:r.result, failed:r.failed || null, seconds:(Date.now() - started) / 1000, model:m};
  }
  const brain = await import(pathToFileURL(path.join(ROOT, codexBrain().adapter)).href), m = model || env().limits?.judgeModel || 'gpt-6.1-terra';
  const r = await brain.run({brain:{...codexBrain(), model:m, reasoningSummary:'none'}, effort:'low', instructions:REF_CHECK_RULES, prompt:askText(prompt, use), servers:[], schema:REF_CHECK_SCHEMA, runDir, timeoutMs, finishOnTurn:true, images:[refFile]});
  return {result:r.result, failed:r.failed || null, seconds:(Date.now() - started) / 1000, model:m};
}
const valid = r => r && typeof r.冲突 === 'boolean' && Array.isArray(r.方面) && typeof r.理由 === 'string';

/** 核一对（参考图、本镜提示词）。返回 {冲突:true|false|null, 方面, 理由, 模型, 缓存?}；冲突=null 是没判成（照旧附）。 */
export async function checkRef({refFile, prompt, shotId = 'shot', use = '画风参考图', timeoutMs = CALL_TIMEOUT_MS}) {
  const key = cacheKey(refFile, prompt), cached = readState('ref-check.json', {})[key];
  if (cached) return {...cached, 缓存:true};
  let got = null, why = null, model = null;
  if (process.env.AGENT_REF_CHECK_MOCK) { const m = await import(pathToFileURL(path.resolve(process.env.AGENT_REF_CHECK_MOCK)).href); got = await m.check({refFile, prompt}); model = 'mock'; }
  else if (inTest()) return {冲突:null, 方面:[], 理由:'单测里不看图，照旧附', 模型:null};
  else {
    const {backend, model:m} = config();
    const r = await askModel({refFile, prompt, backend, model:m, use, timeoutMs, runDir:path.join(RUN_DIR, 'tmp', 'ref-check', `${shotId}-${Date.now()}`)});
    model = r.model;
    if (r.failed || !valid(r.result)) why = r.failed || '交回的格式不对';
    else got = r.result;
  }
  if (!valid(got)) return {冲突:null, 方面:[], 理由:`没判成（${why || '没交回结果'}），照旧附`, 模型:model};
  const value = {冲突:got.冲突, 方面:got.冲突 ? got.方面 : [], 理由:String(got.理由).slice(0, 120), 模型:model, at:new Date().toISOString()};
  await withLock('ref-check', () => writeState('ref-check.json', {...readState('ref-check.json', {}), [key]:value}));
  return value;
}

/** 按候选顺序挑一张能用的参考图（生成视频和生图共用）。
 *  candidates：[{caseShotId, why}]（styleRefCandidates 的顺序）；process(caseShotId) → {file, ...} 或 {skipped}（处理时就不宜当参考的，不看图、不算次数）。
 *  冲突的换下一张，最多看 MAX_CHECKED 张；都不行就不附。返回 {ref|null, checks:[{caseShotId, 结果, 理由}]}。 */
export async function pickChecked({candidates, process, prompt, shotId, use, budgetMs = PICK_BUDGET_MS}) {
  const checks = [], started = Date.now();
  let looked = 0;
  for (const cand of candidates) {
    if (looked >= MAX_CHECKED) break;
    const ref = process(cand.caseShotId);
    if (ref.skipped) { checks.push({caseShotId:cand.caseShotId, 结果:'跳过', 理由:ref.skipped}); continue; }
    looked += 1;
    // 一镜看图合计最多 budgetMs：剩下的时间不够看一次，就按判不成处理，照旧附这一张
    const left = budgetMs - (Date.now() - started);
    if (left < MIN_CALL_MS) { checks.push({caseShotId:cand.caseShotId, 结果:'没判成', 理由:`这一镜看图合计超过 ${Math.round(budgetMs / 1000)} 秒，照旧附`}); return {ref:{...ref, caseShotId:cand.caseShotId, candidateWhy:cand.why}, checks}; }
    const r = await checkRef({refFile:ref.file, prompt, shotId, use, timeoutMs:Math.min(CALL_TIMEOUT_MS, left)});
    checks.push({caseShotId:cand.caseShotId, 结果:r.冲突 === true ? '冲突' : r.冲突 === false ? '可用' : '没判成', 理由:r.理由, ...(r.方面?.length ? {方面:r.方面} : {}), ...(r.缓存 ? {缓存:true} : {})});
    if (r.冲突 !== true) return {ref:{...ref, caseShotId:cand.caseShotId, candidateWhy:cand.why}, checks};
  }
  return {ref:null, checks};
}
