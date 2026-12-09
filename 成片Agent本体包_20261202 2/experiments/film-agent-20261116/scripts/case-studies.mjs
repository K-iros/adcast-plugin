// 定期汇总自拆记录：把 runs/ 下每次运行的 state/case-studies.jsonl 合在一起，按案例 → 维度 → 段数一数，看哪些维度反复被自己拆、和库不一致，
// 作为补原子数据或补拆解的依据（人确认后才入库，这个脚本只汇总，不改案例库）。
//   node scripts/case-studies.mjs            → 打印汇总（markdown）
//   node scripts/case-studies.mjs --write    → 另存 case-library/自拆汇总.md
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readCaseStudies, DIMENSIONS} from '../tools/lib/case-studies.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const runs = fs.readdirSync(path.join(root, 'runs')).filter(d => !d.startsWith('_') && fs.existsSync(path.join(root, 'runs', d, 'state')));
const rows = runs.flatMap(run => readCaseStudies(path.join(root, 'runs', run, 'state')).map(r => ({...r, run})));
const md = ['# 自拆记录汇总', '', `扫了 ${runs.length} 次运行，共 ${rows.length} 条自拆记录（${new Date().toISOString().slice(0, 16)}）。只汇总，不改案例库；要补进原子数据或拆解，人确认后再做。`, ''];
for (const caseId of [...new Set(rows.map(r => r.caseId))].sort()) {
  const own = rows.filter(r => r.caseId === caseId);
  md.push(`## 案例 ${caseId}（${own.length} 条）`, '', '| 维度 | 条数 | 补充 | 不一致 | 库里没有 | 涉及的段 | 几次运行 |', '|---|---|---|---|---|---|---|');
  for (const d of DIMENSIONS) {
    const x = own.filter(r => r.dimension === d); if (!x.length) continue;
    const n = rel => x.filter(r => r.relation === rel).length;
    md.push(`| ${d} | ${x.length} | ${n('补充')} | ${n('不一致')} | ${n('库里没有')} | ${[...new Set(x.map(r => r.paragraph))].sort().join('、')} | ${new Set(x.map(r => r.run)).size} |`);
  }
  md.push('', '### 不一致和库里没有的（逐条）', '');
  for (const r of own.filter(r => r.relation !== '补充')) md.push(`- ${r.paragraph}｜${r.dimension}｜${r.relation}：${r.conclusion}（依据：${r.basis}${r.librarySays ? `；库里写的是：${r.librarySays}` : ''}；${r.run}）`);
  md.push('');
}
const text = md.join('\n') + '\n';
if (process.argv.includes('--write')) { const out = path.join(root, 'case-library', '自拆汇总.md'); fs.writeFileSync(out, text); console.log(out); } else process.stdout.write(text);
