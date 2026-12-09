// 看过哪些案例镜头的截图（花钱前关口要查：分镜里引用的案例镜头，这次运行里有人看过它的截图）。
// 案例截图类工具（case_frames、case_clip、case_packaging 的样张、compare 的案例拼图）每次返回图片时记一笔。
import fs from 'node:fs';
import {stateFile, appendLog} from './env.mjs';

export const VIEWED_FILE = 'viewed-case-shots.jsonl';
export function logViewed(caseId, shotIds, via) {
  const ids = [...new Set(shotIds)].filter(Boolean);
  if (ids.length) appendLog(VIEWED_FILE, {caseId:String(caseId), shots:ids, via});
}
export function viewedShots(caseId = null) {
  const file = stateFile(VIEWED_FILE);
  if (!fs.existsSync(file)) return new Set();
  return new Set(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(e => !caseId || e.caseId === String(caseId)).flatMap(e => e.shots));
}
/** 通过某个工具看过的案例镜头（比如包装映射要求在 case_packaging_refs 里看过）。 */
export function viewedVia(caseId, via) {
  const file = stateFile(VIEWED_FILE);
  if (!fs.existsSync(file)) return new Set();
  return new Set(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(e => e.caseId === String(caseId) && e.via === via).flatMap(e => e.shots));
}

// v2.9.45（用户 11/24 定）：case_packaging_refs 按某种图文配合方式一镜都找不到时记一笔；set_packaging 的映射这时可以引用“全片包装做法”。
export const FILM_PRACTICE = '全片包装做法';
const MISS_FILE = 'packaging-refs-misses.jsonl';
export function logRefMiss(caseId, mode) { appendLog(MISS_FILE, {caseId:String(caseId), mode}); }
/** 这次运行里 case_packaging_refs 一镜都没找到的配合方式。 */
export function refMisses(caseId) {
  const file = stateFile(MISS_FILE);
  if (!fs.existsSync(file)) return new Set();
  return new Set(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(e => e.caseId === String(caseId)).map(e => e.mode));
}
