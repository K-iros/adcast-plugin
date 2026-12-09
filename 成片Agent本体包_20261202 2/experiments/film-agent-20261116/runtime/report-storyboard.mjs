// 测试一报告（短 md，不打分）：Agent 的蓝图、脚本、分镜和 11/16 正式成片（spine-v3b）的按段并排；每一轮的思路；读了哪些拆解、回原片看了什么、为什么；
// 子 Agent 调用和理由；审片和改动；Agent 说缺什么。“对照要点”一节由人读完后补写（写具体哪句哪镜不一样、哪条链说得通或说不通）。
//   node runtime/report-storyboard.mjs <运行目录名>
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const runDir = path.join(root, 'runs', process.argv[2] || '');
if (!process.argv[2] || !fs.existsSync(runDir)) { console.error('用法：node runtime/report-storyboard.mjs <运行目录名>'); process.exit(2); }
const readJson = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const readLines = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []);
const cell = v => String(v ?? '').replace(/\s+/gu, ' ').replace(/\|/gu, '／').trim();
const st = n => path.join(runDir, 'state', n);
const task = readJson(path.join(runDir, 'task.json'))?.task || {};
const env = readJson(path.join(root, 'environment.json'));
const caseValue = readJson(path.resolve(root, env.cases[task.caseId].dir, 'case.json'));
const caseParaOf = new Map(caseValue.shots.map(s => [s.id, s.paragraph]));

// Agent 的
const script = readJson(st('script.json'), {paragraphs:[]}), shots = readJson(st('shots.json'), {shots:[]}).shots, sb = readJson(st('docs/storyboard.json'), {version:0, shots:{}});
const blueprintDoc = fs.existsSync(st('docs/blueprint.md')) ? fs.readFileSync(st('docs/blueprint.md'), 'utf8') : '（没存）';
const plan = readJson(st('plan-numbers.json'));
const agentParas = script.paragraphs.map((text, i) => {
  const no = i + 1, own = shots.filter(s => s.paragraph === no);
  const fromPlan = plan?.paragraphs?.find(p => p.no === no)?.caseParagraphs || [];
  const fromRefs = [...new Set(own.flatMap(s => String(sb.shots?.[s.id]?.caseShot || '').split(/[,，、\s]+/u).filter(Boolean).map(id => caseParaOf.get(id)).filter(Boolean)))];
  return {no, text, shots:own, caseParagraphs:fromPlan.length ? fromPlan : fromRefs, seconds:+own.reduce((a, s) => a + s.seconds, 0).toFixed(1)};
});
// 正式成片的（handoff-0to1）
const handoff = path.resolve(root, task.baseline.handoff);
const oBlue = readJson(path.join(handoff, 'blueprint.json')), oScript = readJson(path.join(handoff, 'script.json')), oBoard = readJson(path.join(handoff, 'storyboard.json'));
const oParas = oScript.paragraphs.map(p => ({no:p.no, text:p.text, role:p.role, caseParagraphs:p.caseParagraphs, shots:oBoard.shots.filter(s => s.paragraphNo === p.no)}));

// 调用记录
const calls = readLines(path.join(runDir, 'calls.jsonl')), rounds = readLines(st('rounds.jsonl')), subCalls = readLines(st('subagent-calls.jsonl'));
const STRUCT = new Set(['case_overview', 'case_paragraph', 'case_shot', 'case_packaging', 'search_case_shots', 'list_cases']), RAW = new Set(['case_frames', 'case_clip', 'case_transcript', 'case_raw_shots']);
const sessions = [runDir, ...fs.readdirSync(runDir).filter(f => f.startsWith('session-')).sort().map(f => path.join(runDir, f))];
const results = sessions.map(d => readJson(path.join(d, 'result.json'))).filter(Boolean), final = [...results].reverse().find(r => r.result)?.result || null;
const minutes = Math.round(results.reduce((a, r) => a + (r.seconds || 0), 0) / 60);
const what = c => { const a = c.args || {}; return cell(a.paragraph_id || a.shot_id || (a.shot_ids || []).join('、') || (a.from !== undefined ? `${a.from}–${a.to}s` : (a.times || []).join('、')) || a.query || ''); };

const md = [];
md.push(`# 测试一：只出蓝图、脚本、分镜（${path.basename(runDir)}）`, '');
md.push(`- 任务：${task.name}，约 ${task.targetSeconds} 秒，主案例 ${task.caseId}。不配音、不出画面、没调任何付费接口（Seedance、配音都是 0 元）。`);
md.push(`- Agent：本机 Codex，导演用时约 ${minutes} 分钟，工具调用 ${calls.length} 次（含子 Agent），子 Agent ${subCalls.filter(c => c.event === 'start').length} 次。`);
md.push(`- 产物：蓝图 \`state/docs/blueprint.md\`，脚本第 ${script.version || 0} 版 \`state/script.json\`（${script.paragraphs.length} 段），分镜第 ${sb.version} 版 \`state/docs/storyboard.json\`（${Object.keys(sb.shots || {}).length} 镜，按字数估算 ${shots.length ? (shots.at(-1).endFrame / 30).toFixed(1) : '—'} 秒）。`);
const src = Object.values(sb.shots || {}).reduce((m, r) => (m[r.source] = (m[r.source] || 0) + 1, m), {});
md.push(`- 画面来源：生成 ${src.generate || 0} 镜，客户素材 ${src.footage || 0} 镜，制卡 ${src.card || 0} 镜。正式成片：生成 40、客户素材 27、制卡 0（题卡交给了生成，出来是空白）。`, '');
md.push('## 对照要点（读完后补写）', '', '（待补）', '');
md.push('## 每一轮的思路', '');
for (const r of rounds) md.push(`**${r.round}**（${r.at.slice(11, 16)}）：${cell(r.thinking)}`, ...(r.decisions || []).map(d => `- ${cell(d)}`), '');
md.push('## 读了哪些拆解、回原片看了什么', '');
const structCalls = calls.filter(c => c.server === 'case' && STRUCT.has(c.tool));
md.push(`**拆解成果**（${structCalls.length} 次）：${[...new Set(structCalls.map(c => `${c.tool}${what(c) ? ` ${what(c)}` : ''}`))].join('；') || '没读'}`, '');
const rawCalls = calls.filter(c => c.server === 'case' && RAW.has(c.tool));
md.push(`**原始材料**（${rawCalls.length} 次）：`, '', '| 时间 | 谁 | 工具 | 读哪里 | 为什么 |', '|---|---|---|---|---|', ...rawCalls.map(c => `| ${c.at.slice(11, 16)} | ${c.agent} | ${c.tool} | ${what(c)} | ${cell(c.args?.why)} |`), '');
md.push(`**客户素材**：${[...new Set(calls.filter(c => c.server === 'footage').map(c => `${c.tool} ${cell(c.args?.clip_id || c.args?.query || c.args?.group || '')}`))].join('；') || '没看'}`, '');
md.push('## 子 Agent：谁调的、为什么', '', '| 时间 | 谁调的 | 子 Agent | 理由 | 结果 |', '|---|---|---|---|---|');
for (const c of subCalls.filter(x => x.event === 'start')) { const e = subCalls.find(x => x.event === 'end' && x.dir === c.dir); md.push(`| ${c.at.slice(11, 16)} | ${c.by} | ${c.name} | ${cell(c.reason)} | ${e ? (e.failed ? `没做完：${cell(e.failed)}` : `${e.minutes} 分钟`) : '—'} |`); }
md.push('');
md.push('## 按段并排：正式成片（spine-v3b） ↔ Agent', '', '按对应的案例段配对；一边有、一边没有的段单列。', '');
const usedO = new Set();
for (const a of agentParas) {
  const os = oParas.filter(o => o.caseParagraphs.some(id => a.caseParagraphs.includes(id)));
  os.forEach(o => usedO.add(o.no));
  md.push(`### Agent 第 ${a.no} 段（案例 ${a.caseParagraphs.join('、') || '—'}，${a.shots.length} 镜，约 ${a.seconds} 秒） ↔ 正式第 ${os.map(o => o.no).join('、') || '—'} 段`, '');
  md.push('| | 正式成片 | Agent |', '|---|---|---|', `| 脚本 | ${cell(os.map(o => o.text).join(' ／ ')) || '—'} | ${cell(a.text)} |`, '');
  md.push('| 正式：镜头 · 文案 · 意思 · 映射 · 画面（来源） | Agent：镜头 · 文案 · 要观众得到 · 参考镜头 + 映射逻辑 · 画面（来源） |', '|---|---|');
  const left = os.flatMap(o => o.shots), right = a.shots;
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const l = left[i], r = right[i], b = r ? sb.shots?.[r.id] : null;
    md.push(`| ${l ? `**${l.shotId}** ${cell(l.asr)} · ${cell(l.coreMeaning)} · ${cell(l.mappingRule)} · ${cell(l.picture)}（${cell(l.material)}，参考 ${(l.refShotIds || []).join('、')}）` : ''} | ${r ? `**${r.id}** ${cell(r.text)} · ${cell(b?.audienceGets)} · ${cell(b?.caseShot)}：${cell(b?.logic)} · ${cell(b?.picture)}（${b?.source || '—'}）` : ''} |`);
  }
  md.push('');
}
for (const o of oParas.filter(o => !usedO.has(o.no))) md.push(`### 正式第 ${o.no} 段（案例 ${o.caseParagraphs.join('、')}，${o.role}）：Agent 没有对应段`, '', cell(o.text), '');
md.push('## 讲题段（制卡）', '', ...Object.values(sb.shots || {}).filter(r => r.source === 'card').map(r => `- **${r.shotId}** ${cell(r.text)} → ${cell(r.picture)}`), '');
const reviewFiles = fs.existsSync(st('reviews')) ? fs.readdirSync(st('reviews')) : [];
md.push('## 审片和改动', '', ...(final?.review || []).flatMap(r => [`**${r.round}**`, ...r.opinions.map(o => `- 意见：${cell(o)}`), ...r.changed.map(o => `- 改了：${cell(o)}`), ...r.notChanged.map(o => `- 没改：${cell(o)}`), '']), reviewFiles.length ? `编排器审片原文：${reviewFiles.map(f => `\`state/reviews/${f}\``).join('、')}` : '', '');
md.push('## 编排器记录', '', ...(fs.existsSync(path.join(runDir, 'orchestrator.log')) ? fs.readFileSync(path.join(runDir, 'orchestrator.log'), 'utf8').trim().split('\n').map(l => `- ${l.slice(11, 16)} ${l.slice(25)}`) : []), '');
md.push('## 已知问题', '', '- 案例口播（case.json、原片识别）没校对过，有错字，比如 s033“多被公式”其实是“多背公式”，s044“特邀专编五年，高考三年，模拟主编”其实是“特邀专家、《五年高考三年模拟》主编”。这轮按用户要求没校，留到下一轮。', '');
md.push('## Agent 说环境里还缺什么', '', ...(final?.notes?.length ? final.notes.map(n => `- ${cell(n)}`) : ['- （没写）']), '', '## 没做完的', '', ...(final?.unfinished?.length ? final.unfinished.map(n => `- ${cell(n)}`) : ['- （无）']), '');
md.push(`## 蓝图原文`, '', '<details><summary>展开</summary>', '', blueprintDoc, '', '</details>');
const out = path.join(runDir, '测试一报告.md');
fs.writeFileSync(out, md.join('\n') + '\n');
console.log(out);
