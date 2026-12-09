// 自拆记录：导演或子 Agent 觉得案例库的拆解不够、自己回原片拆时，每条按固定格式记一笔，存进本片工作区（state/case-studies.jsonl）。
// 交付时编排器从这里自动汇总“这次自己拆了什么”，报告里列出来；scripts/case-studies.mjs 跨多次运行汇总，看哪些维度要补进原子数据或拆解（人确认后才入库）。
import fs from 'node:fs';
import path from 'node:path';

export const CASE_STUDY_FILE = 'case-studies.jsonl';
export const DIMENSIONS = ['画面题材和作用', '节奏', '包装轻重和贴纸', '抓人手法'];
export const RELATIONS = ['补充', '不一致', '库里没有'];

export const readCaseStudies = stateDir => {
  const f = path.join(stateDir, CASE_STUDY_FILE);
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
};

/** 汇总成几行字：按案例、段、维度排，每条写结论、和库的关系、依据、谁记的。 */
export function summarizeCaseStudies(rows) {
  if (!rows.length) return {条数:0, 按关系:{}, 条目:[]};
  const order = (a, b) => String(a.caseId).localeCompare(String(b.caseId)) || String(a.paragraph).localeCompare(String(b.paragraph)) || DIMENSIONS.indexOf(a.dimension) - DIMENSIONS.indexOf(b.dimension);
  const byRelation = {};
  for (const r of rows) byRelation[r.relation] = (byRelation[r.relation] || 0) + 1;
  return {条数:rows.length, 按关系:byRelation,
    条目:[...rows].sort(order).map(r => `${r.caseId} ${r.paragraph}｜${r.dimension}｜${r.relation}：${r.conclusion}（依据：${r.basis}${r.librarySays ? `；库里写的是：${r.librarySays}` : ''}；${r.agent || 'main'}）`)};
}
