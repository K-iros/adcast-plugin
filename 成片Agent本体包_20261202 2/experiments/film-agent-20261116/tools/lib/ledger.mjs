// 预算账本（代码强制）：记每一笔 Seedance 的预估、实际用量和钱；提交前预估 + 已花 > 上限就拒绝，不靠 Agent 自觉。
// 单价：和 3050 estimate-seedance.mjs 同一口径——每秒 token 按 3050 以往 720p 任务回执实测平均，元 / 百万 token 按以往账单折算（以实际账单为准）。
import fs from 'node:fs';
import path from 'node:path';
import {readState, writeState, withLock, env, studio, readJson, task} from './env.mjs';

/** 预算：全局在装配表 budget；任务单 budget.seedanceYuan 可以覆盖——给数字只认往低调（取两者小的），给 null 表示这条任务不设上限（照旧记账）。 */
export const budget = () => {
  const global = env().budget || {seedanceYuan:200}, t = task().budget;
  if (!t || !('seedanceYuan' in t)) return global;
  return {...global, seedanceYuan:t.seedanceYuan === null ? null : Math.min(Number(t.seedanceYuan), global.seedanceYuan ?? Infinity), fromTask:true};
};
let cachedRate = null;
// 每秒 token：扫 3050 runs/<子镜头>/assets/seedance-jobs 的回执算平均（只算 720p）。
export function tokensPerSecond() {
  if (cachedRate) return cachedRate;
  let seconds = 0, tokens = 0;
  const runs = path.join(studio().root, 'runs');
  for (const name of fs.existsSync(runs) ? fs.readdirSync(runs) : []) {
    const dir = path.join(runs, name, 'assets/seedance-jobs');
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.json'))) {
      const job = readJson(path.join(dir, file));
      const t = job?.response?.usage?.total_tokens, s = job?.timing?.duration;
      if (t && s && (job.request?.resolution || '720p') === '720p') { tokens += t; seconds += s; }
    }
  }
  cachedRate = seconds ? tokens / seconds : 21822;
  return cachedRate;
}
export const yuanOfTokens = tokens => tokens / 1e6 * (budget().yuanPerMillionTokens || 39);
// Studio 的成片 Agent 固定生成 720p，按百炼北京公开原价估算，结算用返回的计费秒数。
export const estimateYuan = (seconds, model) => model === 'wan3.0-video' ? seconds * 0.6 : yuanOfTokens(seconds * tokensPerSecond());

export function ledger() {
  const value = {entries:[], ...(readState('ledger.json', null) || {}), capYuan:budget().seedanceYuan ?? null}; // 上限每次按当前预算算，不用账本里存的
  const spent = value.entries.reduce((sum, e) => sum + (e.status === 'done' ? e.actualYuan ?? e.estimateYuan : e.status === 'refused-by-provider' ? 0 : e.status === 'failed' ? 0 : e.estimateYuan), 0);
  return {...value, spentYuan:+spent.toFixed(2), remainingYuan:value.capYuan == null ? null : +(value.capYuan - spent).toFixed(2)};
}

/** 提交前预留：超上限抛错（Agent 收到的就是这句话）。返回预留的条目 id。 */
export async function reserve({shotId, seconds, note, model}) {
  return withLock('ledger', () => {
    const now = ledger();
    const estimate = +estimateYuan(seconds, model).toFixed(2);
    if (now.capYuan != null && now.spentYuan + estimate > now.capYuan + 1e-9) {
      const error = new Error(`BUDGET_EXCEEDED：这一段预计 ${estimate} 元，已花（含在途）${now.spentYuan} 元，上限 ${now.capYuan} 元，剩 ${now.remainingYuan} 元。工具拒绝提交。请停下来，在交付里写明预算用完、还有哪些镜头没出画面，等人决定。`);
      error.budget = true; throw error;
    }
    const entry = {id:`sd-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, shotId, seconds, ...(model ? {model} : {}), estimateYuan:estimate, status:'reserved', note, at:new Date().toISOString()};
    writeState('ledger.json', {capYuan:now.capYuan, entries:[...now.entries, entry]});
    return entry.id;
  });
}
/** 出结果后记实际：status = done / failed / refused-by-provider（提交即拒不扣费）。 */
export async function settle(id, patch) {
  return withLock('ledger', () => {
    const now = ledger();
    const entries = now.entries.map(e => e.id === id ? {...e, ...patch, ...(patch.tokens && patch.actualYuan == null ? {actualYuan:+yuanOfTokens(patch.tokens).toFixed(2)} : {}), settledAt:new Date().toISOString()} : e);
    writeState('ledger.json', {capYuan:now.capYuan, entries});
  });
}
