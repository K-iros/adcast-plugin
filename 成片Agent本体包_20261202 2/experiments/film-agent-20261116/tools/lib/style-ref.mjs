// 画风参考图（生成视频、生成图片共用，v2.8）：
// 1. 选哪一镜（styleRefCandidates，纯函数）：先看本片这一镜的题材（分镜合成方案里底的 genre；旧格式是 mapping.ours.genre）。
//    映射引的案例镜头题材相同就用它；不同就在案例对应段里找一张题材相同的（离引的那一镜最近的）；对应段没有就在整条案例里找；
//    案例里没有这类画面就不附（附别的题材会把画风带偏）。分镜没写题材就用引的那一镜。
// 2. 处理（caseStyleRef）：先裁掉四周纯黑边（v3.0.7：万相会把“黑底中间一块画面”的版式也学去），再去掉压在画面上的字、人脸重度模糊，
//    整张轻度模糊（σ=6，1280 宽），按处理后的亮度饱和度写色调词；裁了没裁、裁成多大记在处理记录（.json 的“黑边”）里；
//    大半是字的镜头不附（修补完学不到东西），换下一张同题材的；处理记录里“不宜当参考”不为空的（style_ref.py 写原因）也换下一张。
// 3. 交出去前核一遍（v3.2，pickCheckedStyleRef → lib/ref-check.mjs）：便宜的看图模型对照本镜提示词看人物性别、人数、物件、版式有没有冲突，
//    冲突就按候选顺序换下一张，最多看 3 张，都不行就不附；看了哪几张、结果和理由写进生成记录。
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {caseValue, caseEntry, readJson, readState, stateFile, RUN_DIR} from './env.mjs';
import {STORYBOARD_FILE, genreOf} from './storyboard.mjs';
import {currentOutline} from './outline.mjs';
import {pickChecked} from './ref-check.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const MAX_REF_INPAINT = 0.45;
export const STYLE_REF_VERSION = 7;
const refDir = () => path.join(RUN_DIR, 'tmp', 'style-ref');

/** 选参考镜头的顺序（纯函数）。caseShots：案例全部镜头 [{id, visualSystem, paragraph}]，按顺序；paragraphIds：本片这一镜对应的案例段。
 *  返回候选 [{caseShotId, why}]，第一个能用的就是；空数组 = 不附。 */
export function styleRefCandidates({ourGenre, requested, caseShots, paragraphIds = []}) {
  const index = new Map(caseShots.map((s, i) => [s.id, i])), req = caseShots.find(s => s.id === requested) || null;
  if (!ourGenre) return req ? [{caseShotId:req.id, why:`分镜没写本镜题材，用映射引的 ${req.id}`}] : [];
  const near = list => [...list].sort((a, b) => Math.abs(index.get(a.id) - (req ? index.get(req.id) : 0)) - Math.abs(index.get(b.id) - (req ? index.get(req.id) : 0)));
  const same = caseShots.filter(s => s.visualSystem === ourGenre && s.id !== req?.id);
  const inPara = near(same.filter(s => paragraphIds.includes(s.paragraph))), elsewhere = near(same.filter(s => !paragraphIds.includes(s.paragraph)));
  // v3.2：引的那一镜题材相同就排第一，后面接同题材的别的镜头（那张大半是字、不宜当参考或看图核出冲突时按顺序换）
  const sameReq = req && req.visualSystem === ourGenre;
  const lead = sameReq ? `映射引的 ${req.id} 不能用` : req ? `映射引的 ${req.id} 是「${req.visualSystem}」，本镜是「${ourGenre}」` : `本镜是「${ourGenre}」`;
  return [...(sameReq ? [{caseShotId:req.id, why:`映射引的 ${req.id} 题材相同（${ourGenre}）`}] : []),
    ...inPara.map(s => ({caseShotId:s.id, why:`${lead}，换成案例对应段里题材相同的 ${s.id}`})),
    ...elsewhere.map(s => ({caseShotId:s.id, why:`${lead}，案例对应段没有这类画面，换成案例 ${s.paragraph} 段题材相同的 ${s.id}`}))];
}

/** 处理一张案例截图当参考（结果缓存在这次运行的 tmp/style-ref，文件名带处理版本：v3 起先裁黑边；v5 起不再记“黑底版式”；v6 起 style_ref.py 写“不宜当参考”；v7 起人脸用 macOS Vision 找，旧的 style-v2–v6 都不再用）。
 *  大半是字、或处理记录写了不宜当参考的，返回 {skipped}。
 *  keepUnfit（11/26）：生图和 Seedance 不跳过“不宜当参考”的（它们不照搬参考图，糊得多的图只带颜色；跳过换成同题材下一张，常常画风差很远），照线上附；只有万相（会照搬糊块）跳过。 */
export function caseStyleRef(caseShotId, {keepUnfit = false} = {}) {
  const c = caseValue(), entry = caseEntry(), s = c.shots.find(x => x.id === caseShotId);
  if (!s) throw new Error(`案例里没有镜头 ${caseShotId}`);
  const src = path.join(entry.dir, s.hd || s.frame), out = path.join(refDir(), `style-v${STYLE_REF_VERSION}-${caseShotId}.jpg`), meta = `${out}.json`;
  fs.mkdirSync(refDir(), {recursive:true});
  if (!fs.existsSync(out) || !fs.existsSync(meta)) {
    const r = spawnSync('python3', [path.join(HERE, 'style_ref.py'), src, out, JSON.stringify({boxes:(s.keyText || []).map(k => k.box).filter(Array.isArray), width:1280, sigma:6})], {encoding:'utf8'});
    if (r.status !== 0) throw new Error(`参考截图处理失败：${String(r.stderr).slice(-200)}`);
    fs.writeFileSync(meta, r.stdout);
  }
  const st = JSON.parse(fs.readFileSync(meta, 'utf8'));
  if (st.修补面积占比 > MAX_REF_INPAINT) return {skipped:`案例 ${caseShotId} 大半是压在画面上的字（修补了 ${Math.round(st.修补面积占比 * 100)}%），去字后学不到画面`};
  if (!keepUnfit && st.不宜当参考 != null && st.不宜当参考 !== false && String(st.不宜当参考).trim()) return {skipped:`案例 ${caseShotId} 不宜当参考：${st.不宜当参考}`};
  const words = `${st.亮度 > 150 ? '明亮' : st.亮度 > 105 ? '亮度适中' : st.亮度 > 70 ? '偏暗' : '很暗'}、${st.饱和度 > 110 ? '高饱和' : st.饱和度 > 60 ? '中等饱和' : '低饱和'}`;
  return {file:out, colorWords:words, source:`案例 ${c.caseId} ${caseShotId}「${s.asr}」`, processed:st};
}

/** 给本片一镜选好并处理参考图：requested 不给就用分镜里引的第一个案例镜头。返回 {file?, colorWords?, caseShotId, why} 或 {caseShotId:null, why}（不附）。 */
export function pickStyleRef(shotId, requested = null, {keepUnfit = false} = {}) {
  const {row, candidates} = candidatesFor(shotId, requested);
  const skipped = [];
  for (const cand of candidates) {
    const ref = caseStyleRef(cand.caseShotId, {keepUnfit});
    if (ref.skipped) { skipped.push(ref.skipped); continue; }
    return {...ref, caseShotId:cand.caseShotId, why:`${cand.why}${skipped.length ? `（前面 ${skipped.length} 张不能用，跳过）` : ''}`};
  }
  return {caseShotId:null, why:noneWhy(row, candidates, skipped)};
}
const noneWhy = (row, candidates, skipped) => { const genre = genreOf(row) || '';
  return candidates.length ? `同题材的案例镜头都不能用（${skipped.join('；')}），不附参考图` : genre ? `案例里没有「${genre}」这类画面，不附参考图（附别的题材会把画风带偏）` : '分镜里没有引案例镜头，不附参考图'; };
/** 本镜的候选（按顺序）和分镜行。 */
function candidatesFor(shotId, requested) {
  const c = caseValue(), row = readJson(stateFile(STORYBOARD_FILE))?.shots?.[shotId] || null;
  const asked = requested || String(row?.caseShot || '').split(/[,，、\s]+/u).filter(Boolean)[0] || null;
  const shot = (readState('shots.json')?.shots || []).find(s => s.id === shotId);
  const para = shot ? (currentOutline()?.paragraphs || []).find(p => Number(p.no) === Number(shot.paragraph)) : null;
  return {row, candidates:styleRefCandidates({ourGenre:genreOf(row), requested:asked, caseShots:c.shots, paragraphIds:para?.caseParagraphs || []})};
}

/** v3.2：选参考图并在交出去前核一遍（看图模型对照本镜提示词）。返回和 pickStyleRef 一样的形状，另带 checks（看了哪几张、结果、理由）。 */
export async function pickCheckedStyleRef(shotId, requested = null, prompt = '', {use = '画风参考图'} = {}) {
  const {row, candidates} = candidatesFor(shotId, requested);
  const {ref, checks} = await pickChecked({candidates, process:caseStyleRef, prompt, shotId, use});
  const skipped = checks.filter(x => x.结果 === '跳过').map(x => x.理由), conflicts = checks.filter(x => x.结果 === '冲突');
  if (ref) {
    const before = checks.length - 1, note = before ? `（前面 ${before} 张${conflicts.length ? `里 ${conflicts.length} 张和本镜提示词冲突` : '不能用'}，换了这张）` : '';
    return {...ref, why:`${ref.candidateWhy}${note}`, checks};
  }
  if (conflicts.length) return {caseShotId:null, why:`看了 ${conflicts.length} 张同题材的参考图都和本镜提示词冲突（${conflicts.map(x => `${x.caseShotId}：${x.理由}`).join('；')}），不附参考图`, checks};
  return {caseShotId:null, why:noneWhy(row, candidates, skipped), checks};
}
