// 运行报告（短 md，不打分）：成片路径；每一轮的思路和调用轨迹摘要；花了多少钱；每镜“文案 → 映射规则 → 画面”；和 11/16 正式成片按段并排截图；
// 人工介入记录（运行目录里的 人工介入记录.md，由搭环境的人记）；Agent 说环境里缺什么。数字从本片状态和 3050 里读，不信 Agent 自己报的。
//   node runtime/report.mjs <运行目录名>
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const runDir = path.join(root, 'runs', process.argv[2] || '');
if (!process.argv[2] || !fs.existsSync(runDir)) { console.error('用法：node runtime/report.mjs <运行目录名>'); process.exit(2); }
const env = JSON.parse(fs.readFileSync(path.join(root, 'environment.json'), 'utf8'));
const readJson = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };
const readLines = file => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean) : []);
const short = (v, n = 80) => { const t = String(v ?? '').replace(/\s+/gu, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
const cell = v => short(v, 400).replace(/\|/gu, '／');
const st = name => path.join(runDir, 'state', name);
const task = readJson(path.join(runDir, 'task.json'))?.task || {};
const studioRoot = path.resolve(root, env.studio.root);
const out = path.join(runDir, '报告.md'), imgDir = path.join(runDir, '报告图');
fs.mkdirSync(imgDir, {recursive:true});

// 导演最后交的 JSON（--resume 时取最后一个会话的）
const sessions = [runDir, ...fs.readdirSync(runDir).filter(f => f.startsWith('session-')).sort().map(f => path.join(runDir, f))];
const results = sessions.map(dir => readJson(path.join(dir, 'result.json'))).filter(Boolean);
const final = [...results].reverse().find(r => r.result)?.result || null;
const minutes = results.reduce((s, r) => s + (r.seconds || 0), 0) / 60;

const film = readJson(st('film.json'), {versions:[]}), latest = film.versions.at(-1);
const shots = readJson(st('shots.json'))?.shots || [];
const visual = id => readJson(st(`visuals/${id}.json`));
const packaging = id => readJson(st(`packaging/${id}.json`));
const ledger = readJson(st('ledger.json'), {capYuan:env.budget.seedanceYuan, entries:[]});
const voice = readJson(st('voice.json'));
const calls = readLines(path.join(runDir, 'calls.jsonl'));
const rounds = readLines(st('rounds.jsonl'));
const plan = readJson(st('plan-numbers.json'));

// 3050 的覆盖率量法
const {measureKeyText} = await import(pathToFileURL(path.join(studioRoot, 'pipeline-studio/lib/case-packaging.mjs')).href);
const frameAt = (file, t, outFile, width = 400) => { spawnSync('ffmpeg', ['-y', '-v', 'error', '-ss', t.toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale=${width}:-2`, '-q:v', '4', outFile]); return outFile; };
const sheet = (images, outFile, title, cols = 6) => {
  const spec = `${outFile}.json`; fs.writeFileSync(spec, JSON.stringify({images, out:outFile, cols, width:320, title}));
  spawnSync('python3', [path.join(root, 'tools/lib/contact_sheet.py'), spec]); fs.rmSync(spec, {force:true}); return outFile;
};

// ---------- 正式成片（对照） ----------
const baseProject = path.join(studioRoot, 'multi-shot-projects', task.baseline?.project || 'video-xes-0to1-spine');
const baseMerged = readJson(path.join(baseProject, 'runtime/authoring.multi-shot.v1.json'));
const baseFilm = path.resolve(root, task.baseline?.film || '');
const baseBlueprint = readJson(path.resolve(root, task.baseline?.blueprint || ''));
const baseLayer1 = readJson(path.join(baseProject, 'outputs/01-shot-plan.json'));
const baseShotParagraph = new Map();
(baseLayer1?.镜头段落 || []).forEach((p, i) => p.最小分镜.forEach(s => baseShotParagraph.set(s.分镜ID, i + 1)));
const baseShots = (baseMerged?.contentShots || []).map(c => ({id:c.shotId, text:c.asrText, paragraph:baseShotParagraph.get(c.shotId), startFrame:c.startFrame, endFrame:c.endFrame, texts:c.authoring.elements.filter(e => e.type === 'text').map(e => e.text)}));
const coverOf = list => { const m = list.map(s => measureKeyText(s.text, s.texts)); const a = m.reduce((x, y) => x + y.matchedChars, 0), b = m.reduce((x, y) => x + y.spokenChars, 0); return b ? a / b : 0; };
const agentShots = shots.map(s => ({...s, texts:(packaging(s.id)?.resolved?.elements || []).filter(e => e.type === 'text').map(e => e.text)}));
const pct = n => `${Math.round(n * 100)}%`;

// ---------- 钱 ----------
const done = ledger.entries.filter(e => e.status === 'done'), refused = ledger.entries.filter(e => e.status === 'refused-by-provider'), failed = ledger.entries.filter(e => e.status === 'failed');
const yuan = done.reduce((s, e) => s + (e.actualYuan ?? e.estimateYuan), 0);
const genSeconds = done.reduce((s, e) => s + e.seconds, 0);

// ---------- 每一轮：思路 + 这一轮期间的工具调用 ----------
const toolCount = list => { const m = new Map(); for (const c of list) m.set(`${c.server}.${c.tool}`, (m.get(`${c.server}.${c.tool}`) || 0) + 1); return [...m].map(([k, n]) => `${k}×${n}`).join('，'); };
const roundLines = [];
let prev = calls.length ? calls[0].at : '';
for (const r of rounds) {
  const inRound = calls.filter(c => c.at > prev && c.at <= r.at);
  roundLines.push(`### ${r.round}（${r.at.slice(11, 16)}）`, '', short(r.thinking, 1200), ...(r.decisions?.length ? ['', ...r.decisions.map(d => `- ${short(d, 300)}`)] : []), '', `<sub>这一轮的工具调用（${inRound.length} 次，含子 Agent）：${toolCount(inRound) || '—'}${inRound.some(c => c.error) ? `；出错 ${inRound.filter(c => c.error).length} 次` : ''}</sub>`, '');
  prev = r.at;
}
const after = calls.filter(c => c.at > prev);
if (after.length) roundLines.push(`### 最后一轮之后`, '', `<sub>${after.length} 次：${toolCount(after)}</sub>`, '');

// ---------- 子 Agent 调用和理由、读原始材料和理由、关口 ----------
const subCalls = readLines(st('subagent-calls.jsonl'));
const subRows = subCalls.filter(c => c.event === 'start').map(c => { const end = subCalls.find(e => e.event === 'end' && e.dir === c.dir); return `| ${c.at.slice(11, 16)} | ${c.by} | ${c.name} | ${cell(c.reason)} | ${end ? (end.failed ? `没做完：${cell(end.failed)}` : `${end.minutes} 分钟`) : '—'} |`; });
const RAW = new Set(['case_transcript', 'case_raw_shots', 'case_frames', 'case_clip']);
const rawRows = calls.filter(c => c.server === 'case' && RAW.has(c.tool)).map(c => `| ${c.at.slice(11, 16)} | ${c.agent} | ${c.tool} | ${cell(c.args?.paragraph_id || (c.args?.shot_ids || []).join('、') || (c.args?.from !== undefined ? `${c.args.from}–${c.args.to}s` : (c.args?.times || []).join('、')))} | ${cell(c.args?.why || '')} |`);
const gateHits = calls.filter(c => c.error && /STORYBOARD_GATE|BUDGET_EXCEEDED|FILM_DURATION_LIMIT|已经生成过/u.test(c.error)).map(c => `- ${c.at.slice(11, 16)} ${c.agent} ${c.server}.${c.tool}：${short(c.error, 160)}`);
const orchestratorLog = fs.existsSync(path.join(runDir, 'orchestrator.log')) ? fs.readFileSync(path.join(runDir, 'orchestrator.log'), 'utf8').trim().split('\n').map(l => `- ${l.slice(11, 16)} ${l.slice(25)}`) : [];

// ---------- 每镜的链 ----------
const storyboard = readJson(st('docs/storyboard.json'), {version:0, shots:{}});
const chainOf = new Map((final?.chains || []).map(c => [c.shotId, c]));
const kindName = {generated:'生成', footage:'客户素材', card:'制卡'};
const chainRows = shots.map(s => {
  const b = storyboard.shots?.[s.id], c = b ? {audienceGets:b.audienceGets, rule:b.logic, ruleFrom:b.caseShot, picture:b.picture} : (chainOf.get(s.id) || {}), v = visual(s.id) || {};
  const source = v.kind === 'footage' ? `客户素材 ${v.name}${v.start ? ` @${v.start}s` : ''}` : v.kind === 'card' ? `制卡「${v.cardName}」` : v.kind === 'generated' ? `生成（${v.generationHistory?.length || 1} 次${v.caseShotId ? `，参考 ${v.caseShotId}` : ''}）` : '—';
  return `| ${s.id} | ${cell(s.text)} | ${cell(c.audienceGets || '')} | ${cell(c.rule || '')}${c.ruleFrom ? `（${cell(c.ruleFrom)}）` : ''} | ${source} | ${cell(c.picture || v.prompt || v.why || '')} |`;
});

// ---------- 按段并排 ----------
const sideBySide = [];
if (latest && fs.existsSync(latest.file) && fs.existsSync(baseFilm)) {
  const paragraphs = [...new Set(agentShots.map(s => s.paragraph))];
  for (const no of paragraphs) {
    const mine = agentShots.filter(s => s.paragraph === no);
    const caseParas = plan?.paragraphs?.find(p => p.no === no)?.caseParagraphs || [];
    const baseParas = (baseBlueprint?.paragraphs || []).filter(p => (p.caseParagraphs || []).some(id => caseParas.includes(id))).map(p => p.no);
    const theirs = baseShots.filter(s => baseParas.includes(s.paragraph));
    const vShots = latest.shots;
    const imgs = [
      ...theirs.map(s => ({file:frameAt(baseFilm, (s.startFrame + s.endFrame) / 2 / 30, path.join(imgDir, `base-${s.id}.jpg`)), label:`正式 ${s.id}「${s.text.trim()}」`})),
      ...mine.map(s => { const f = vShots.find(x => x.id === s.id) || s; return {file:frameAt(latest.file, (f.startFrame + f.endFrame) / 2 / 30, path.join(imgDir, `agent-${s.id}.jpg`)), label:`Agent ${s.id}「${s.text.trim()}」`}; }),
    ];
    const file = sheet(imgs, path.join(imgDir, `段${no}.jpg`), `第 ${no} 段（案例 ${caseParas.join('、') || '?'}）：上面正式成片第 ${baseParas.join('、') || '—'} 段，下面 Agent`);
    sideBySide.push(`### 第 ${no} 段：案例 ${caseParas.join('、') || '—'}`, '', `正式成片对应第 ${baseParas.join('、') || '—'} 段（${theirs.length} 镜，大字覆盖口播 ${pct(coverOf(theirs))}）；Agent 这段 ${mine.length} 镜，大字覆盖 ${pct(coverOf(mine))}。`, '', `![第 ${no} 段](${path.relative(runDir, file)})`, '');
  }
}

// ---------- 事实对照 ----------
const kinds = k => shots.filter(s => visual(s.id)?.kind === k).length;
const cards = readLines(st('cards.jsonl'));
const facts = [
  '| | 11/16 正式成片 | 这次 Agent |', '|---|---|---|',
  `| 成片 | ${task.baseline?.film ? path.basename(task.baseline.film) : '—'} | ${latest ? path.relative(runDir, latest.file) : '没出片'} |`,
  `| 时长 | ${baseMerged ? (baseMerged.timeline.totalFrames / 30).toFixed(1) : '—'} 秒 | ${latest ? latest.seconds : '—'} 秒 |`,
  `| 镜头数 | ${baseShots.length} | ${shots.length} |`,
  `| 画面来源 | 客户素材 27 / 生成 40（成片报告） | 客户素材 ${kinds('footage')} / 生成视频 ${kinds('generated')} / 生成图片 ${kinds('image')}${kinds('card') ? ` / 制卡 ${kinds('card')}` : ''} |`,
  `| 大字覆盖口播（3050 measureKeyText 同一量法） | ${pct(coverOf(baseShots))} | ${pct(coverOf(agentShots))}（案例 ${plan?.全片大字覆盖口播?.案例 != null ? pct(plan.全片大字覆盖口播.案例) : '27%'}） |`,
  `| 真实内容 | 讲题段题卡空白 | 制卡 ${cards.length} 次：${[...new Set(cards.map(c => c.name))].map(n => `「${n}」`).join('、') || '—'} |`,
  `| Seedance | 40 段 162 秒约 138 元 | ${done.length} 段 ${genSeconds} 秒约 ${yuan.toFixed(1)} 元 |`,
  `| 转场 / 配音 | 不加 / 整条 | 不加 / ${latest?.continuousVoiceover ? '整条' : '—'}（${voice ? `${voice.provider} ${voice.voice}` : '—'}） |`,
];

const manual = fs.existsSync(path.join(runDir, '人工介入记录.md')) ? fs.readFileSync(path.join(runDir, '人工介入记录.md'), 'utf8').replace(/^# .*\n/u, '') : '（没有记录文件）';
const md = [
  `# 成片 Agent 测试：${task.name || ''}（${path.basename(runDir)}）`, '',
  `- **成片**：${latest ? `\`${path.relative(path.join(root, '..', '..'), latest.file)}\`（${latest.version}，${latest.seconds} 秒；3050 项目 \`${latest.projectId}\`）` : '没出片'}${film.versions.length > 1 ? `；之前的版本：${film.versions.slice(0, -1).map(v => `${v.version} \`${path.relative(runDir, v.file)}\``).join('、')}` : ''}`,
  `- **对照**：${task.baseline?.label}，\`${task.baseline?.film}\``,
  `- **花了多少钱**：Seedance ${done.length} 段、${genSeconds} 秒，约 ${yuan.toFixed(1)} 元（上限 ${ledger.capYuan} 元；按以往账单单价折算，以实际账单为准）${refused.length ? `；提交即被拒 ${refused.length} 次（不扣费）` : ''}${failed.length ? `；生成失败 ${failed.length} 次` : ''}。本机 Codex：导演用时约 ${Math.round(minutes)} 分钟，工具调用 ${calls.length} 次（含子 Agent），子 Agent ${fs.existsSync(path.join(runDir, 'subagents')) ? fs.readdirSync(path.join(runDir, 'subagents')).length : 0} 次。`,
  '', '## 和正式成片的事实对照', '', ...facts,
  '', '## 每一轮的思路和调用轨迹', '', final?.blueprintSummary ? `**蓝图**：${final.blueprintSummary}\n` : '', ...roundLines,
  '', '## 编排器和关口', '', ...(orchestratorLog.length ? orchestratorLog : ['- （没有编排器记录）']), '', '**被关口挡下的**（代码卡：分镜不全不让生成、超预算、时长超限、重做次数）：', '', ...(gateHits.length ? gateHits : ['- 没有']),
  '', '## 子 Agent：谁调的、为什么', '', '| 时间 | 谁调的 | 子 Agent | 理由 | 结果 |', '|---|---|---|---|---|', ...(subRows.length ? subRows : ['| — | — | — | 没调 | — |']),
  '', '## 回原片读了什么、为什么', '', '| 时间 | 谁 | 工具 | 读哪里 | 为什么 |', '|---|---|---|---|---|', ...(rawRows.length ? rawRows : ['| — | — | — | 没读原始材料 | — |']),
  '', `## 每镜：文案 → 映射逻辑 → 画面（分镜第 ${storyboard.version} 版）`, '', '| 镜头 | 文案 | 要观众得到什么 | 映射逻辑（参考的案例镜头） | 画面来源 | 画面 |', '|---|---|---|---|---|---|', ...chainRows,
  '', '## 和正式成片按段并排', '', ...sideBySide,
  '', '## 包装策略', '', final?.packagingStrategy || '（没写）',
  '', '## 审片意见和改动', '', ...(final?.review || []).flatMap(r => [`**${r.round}**`, '', ...r.opinions.map(o => `- 意见：${o}`), ...r.changed.map(o => `- 改了：${o}`), ...r.notChanged.map(o => `- 没改：${o}`), '']),
  '', '## 没做完的', '', ...(final?.unfinished?.length ? final.unfinished.map(u => `- ${u}`) : ['- （无）']),
  '', '## 人工介入记录', '', manual,
  '', '## Agent 说环境里还缺什么', '', ...(final?.notes?.length ? final.notes.map(n => `- ${n}`) : ['- （没写）']),
];
fs.writeFileSync(out, md.join('\n') + '\n');
console.log(out);
