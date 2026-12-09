// 案例语速（v3.2，默认值从案例来）：每秒几字先取案例登记的 spokenCharsPerSecond，再取案例原子数据（case-facts 全片每秒字数），都没有才用通用常数。
// 登记过的案例都有前两样，常数只在新案例数据不全时兜底；不按某个案例的数写死。
import path from 'node:path';
import {ROOT, caseValue, caseEntry, readJson} from './env.mjs';

export const FALLBACK_CPS = 6.3; // 和改前切镜、写手、存稿检查用的兜底一样
export function caseCharsPerSecond() {
  const own = Number(caseValue()?.spokenCharsPerSecond);
  if (own > 0) return own;
  let id = null; try { id = caseEntry()?.id; } catch { /* 没登记案例 */ }
  const measured = Number(id ? readJson(path.join(ROOT, 'case-library', String(id), 'case-facts.json'))?.全片?.每秒字数 : NaN);
  return measured > 0 ? measured : FALLBACK_CPS;
}
