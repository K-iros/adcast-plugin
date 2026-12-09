// 按步骤出的报告（短 md，不打分）：这次跑了哪几步，就写哪几步的产物和本片 ↔ 案例的对照；每一步每一轮的差距清单和改了什么；
// 读了哪些 skill、开工时说明多少字、回原片看了什么、子 Agent 调用和理由、人工介入、Agent 说缺什么。“要点”一节由人读完后补写。
//   node runtime/report-steps.mjs <运行目录名> [--baseline <旧 workflow 交接目录>]   → <运行目录>/报告.md（包装有逐段并排图，在 报告图/）
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {ourOutlineBlocks} from '../tools/lib/outline-blocks.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const runDir = path.join(root, 'runs', process.argv[2] || '');
if (!process.argv[2] || !fs.existsSync(runDir)) { console.error('用法：node runtime/report-steps.mjs <运行目录名> [--baseline <目录>]'); process.exit(2); }
process.env.AGENT_RUN_DIR = runDir; process.env.AGENT_FILM_DIR = runDir;
const {contactSheet, frameAt} = await import('../tools/lib/media.mjs');
const {materialsOf, SOURCE_NAME} = await import('../tools/lib/storyboard.mjs');
const {pictureStats, designStats} = await import('../tools/lib/picture.mjs');
const {caseFacts, combineFacts} = await import('../tools/lib/case-facts.mjs');
const readJson = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const readLines = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []);
const cell = v => String(v ?? '').replace(/\s+/gu, ' ').replace(/\|/gu, '／').trim();
const short = (v, n = 80) => { const s = cell(v); return s.length > n ? `${s.slice(0, n)}…` : s; };
const pct = n => `${Math.round(n * 100)}%`;
const st = n => path.join(runDir, 'state', n);
// 续跑过的运行目录里还留着之前的任务单（task.*.json）：步骤取几张任务单的并集，前几步和续跑的几步接起来出
const taskJson = readJson(path.join(runDir, 'task.json')), task = taskJson.task;
const earlierTasks = fs.readdirSync(runDir).filter(f => /^task\..+\.json$/u.test(f)).map(f => readJson(path.join(runDir, f))?.task).filter(Boolean);
const steps = [...new Set([task, ...earlierTasks].flatMap(t => { const [a, b] = t.steps || [0, 5]; return Array.from({length:b - a + 1}, (_, i) => a + i); }))].sort((x, y) => x - y);
const env = readJson(path.join(root, 'environment.json')), studioRoot = path.resolve(root, env.studio.root), caseDir = path.resolve(root, env.cases[task.caseId].dir);
const caseValue = readJson(path.join(caseDir, 'case.json')), caseSpine = readJson(path.resolve(root, env.cases[task.caseId].blueprint));
const {measureKeyText} = await import(pathToFileURL(path.join(studioRoot, 'pipeline-studio/lib/case-packaging.mjs')).href);
const spoken = t => Array.from(String(t || '')).filter(ch => /[\p{L}\p{N}]/u.test(ch)).length;
const clauses = t => String(t || '').split(/[，。！？；、,.!?;：:\n…—]+/u).map(spoken).filter(n => n > 0);
const avg = l => (l.length ? +(l.reduce((a, b) => a + b, 0) / l.length).toFixed(1) : 0);
const caseShotsOf = ids => caseValue.shots.filter(s => (ids || []).includes(s.paragraph));
const imgDir = path.join(runDir, '报告图');

const outline = readJson(st('docs/outline.json')), outlines = readLines(st('outline.jsonl'));
const script = readJson(st('script.json')), shots = readJson(st('shots.json'), {shots:[]}).shots, sb = readJson(st('docs/storyboard.json'), {version:0, shots:{}});
const calls = readLines(path.join(runDir, 'calls.jsonl')), rounds = readLines(st('rounds.jsonl')), reviews = readLines(st('self-reviews.jsonl')), skillReads = readLines(st('skill-reads.jsonl')), subCalls = readLines(st('subagent-calls.jsonl'));
const sessions = [runDir, ...fs.readdirSync(runDir).filter(f => f.startsWith('session-')).sort().map(f => path.join(runDir, f))];
const results = sessions.map(d => readJson(path.join(d, 'result.json'))).filter(Boolean), final = [...results].reverse().find(r => r.result)?.result || null;
const timing = readJson(path.join(runDir, 'timing.json'));
const sizes = taskJson.instructionSizes || {};
const paraOf = no => outline?.paragraphs?.find(p => Number(p.no) === Number(no));

const md = [`# ${task.name}：第 ${steps[0]}–${steps.at(-1)} 步（${path.basename(runDir)}）`, ''];
md.push(`- 任务：打法 ${task.playbook}，产品 ${task.product}，主案例 ${task.caseId}，约 ${task.targetSeconds} 秒；审片${task.review === false ? '关' : '开'}，花钱${task.paid === false ? '关（没调任何付费接口）' : '开'}。`);
md.push(`- 用时：导演 ${Math.round(results.reduce((a, r) => a + (r.seconds || 0), 0) / 60)} 分钟${timing ? `（墙钟 ${timing.总墙钟分钟} 分钟，口径见 timing.json）` : ''}；工具调用 ${calls.length} 次；子 Agent ${subCalls.filter(c => c.event === 'start').length} 次。`);
md.push(`- 开工时说明：系统说明 ${sizes.系统说明合计 ?? '—'} 字（${Object.entries(sizes.系统说明 || {}).map(([k, v]) => `${path.basename(k)} ${v}`).join('、')}）+ 打法 skill ${sizes.打法skill ?? '—'} 字 + 资源地图 ${sizes.资源地图 ?? '—'} 字，合计 ${sizes.开工时说明合计 ?? '—'} 字。`);
md.push(`- 读了哪些 skill：${skillReads.map(r => `${r.name}（第 ${r.step} 步，${r.agent || '导演'}，${r.how === 'read_skill' ? '自己读' : r.how}，${r.at.slice(11, 16)}）`).join('；') || '没读'}。`);
if (fs.existsSync(path.join(runDir, '人工介入记录.md'))) md.push(`- 人工介入：见 \`人工介入记录.md\`（${fs.readFileSync(path.join(runDir, '人工介入记录.md'), 'utf8').split('\n').filter(l => l.startsWith('- ')).length} 处）。`);
else md.push('- 人工介入：没有。');
md.push('', '## 要点（读完后补写）', '', '（待补）', '');

// 每一步每一轮的差距清单
md.push('## 自评：每一步每一轮的差距清单', '');
for (const step of [...new Set(reviews.map(r => r.step))].sort((a, b) => a - b)) {
  md.push(`### 第 ${step} 步`, '');
  for (const r of reviews.filter(x => x.step === step)) {
    md.push(`**第 ${r.round} 轮**（${r.at.slice(11, 16)}，${r.agent}）差距 ${r.gaps.length} 条`, '', ...(r.outlineCheck ? [`- 对总纲：${cell(r.outlineCheck)}`] : []), ...r.gaps.map(g => `- ${g.shot ? `${cell(g.shot)}` : ''}${g.caseShot ? ` ↔ 案例 ${cell(g.caseShot)}` : ''}：${cell(g.gap)}`));
    if ((r.changed || []).length) md.push('', '改了：', ...r.changed.map(c => `- ${cell(c)}`));
    if ((r.remaining || []).length) md.push('', '没改 / 改不了：', ...r.remaining.map(c => `- ${cell(c)}`));
    md.push('');
  }
}
if (!reviews.length) md.push('（没记自评）', '');
if (final?.steps?.length) md.push('**Agent 交付时说每步还剩的差距**', '', ...final.steps.flatMap(s => [`- 第 ${s.step} 步（${cell(s.product)}）：${(s.remainingGaps || []).map(cell).join('；') || '无'}`]), '');

// 第 0 步 总纲
if (outline) {
  md.push('## 总纲', '', `第 ${outline.version} 版。改版：${outlines.map(o => `v${o.version}（${o.at.slice(11, 16)}，${short(o.why, 60)}）`).join('；')}`, '');
  // v2.9.16：全片按块（v2.9.19 起老版本总纲的旧字段不再拼进块里，没写就显示没写）
  md.push(...ourOutlineBlocks(outline.film || {}).filter(r => r.key !== 'truthRules').map(r => `- ${r.块}：${short(r.内容, 300)}`), ...((outline.film?.truthRules || []).length ? [`- 真实性底线：${outline.film.truthRules.map(cell).join('；')}`] : []), '');
  md.push('| 段 | 作用 | 主旨 | 案例段 | 事实 | 脚本方向 | 分镜画面方向 | 包装方向 | 和案例不一样 |', '|---|---|---|---|---|---|---|---|---|');
  for (const p of outline.paragraphs) md.push(`| ${p.no} | ${cell(p.role)} | ${short(p.mainIdea, 60)} | ${(p.caseParagraphs || []).join('+')} | ${(p.facts || []).map(f => (typeof f === 'string' ? f : f.id)).join('、')} | ${short(p.script || p.sentencePattern, 50)} | ${short(p.visuals || p.style, 60)} | ${short(p.packaging, 50)} | ${short(p.deviation, 50)} |`);
  md.push('');
}
// 第 1 步 脚本
if (script && steps.includes(1)) {
  md.push('## 脚本（和案例对应段并排）', '', `第 ${script.version} 版，${script.paragraphs.length} 段，${spoken(script.paragraphs.join(''))} 字；案例语速 ${caseValue.spokenCharsPerSecond} 字/秒。`, '');
  md.push('| 段 | 本片口播 | 字 / 平均句长 | 案例段 | 案例字 / 秒 / 平均句长 |', '|---|---|---|---|---|');
  script.paragraphs.forEach((t, i) => { const p = paraOf(i + 1), cs = caseShotsOf(p?.caseParagraphs); md.push(`| ${i + 1} | ${cell(t)} | ${spoken(t)} / ${avg(clauses(t))} | ${(p?.caseParagraphs || []).join('+')} | ${spoken(cs.map(s => s.asr).join(''))} / ${cs.reduce((a, s) => a + s.seconds, 0).toFixed(1)} / ${avg(cs.flatMap(s => clauses(s.asr)))} |`); });
  md.push('');
}
// 第 2 步 分镜
if (steps.includes(2) && sb.version) {
  const rows = Object.values(sb.shots || {}), name = src => SOURCE_NAME[src] || src;
  const first = rows.reduce((m, r) => { const k = name(materialsOf(r)[0]?.source || '—'); m[k] = (m[k] || 0) + 1; return m; }, {});
  const all = rows.flatMap(r => materialsOf(r)), bySrc = all.reduce((m, x) => { const k = name(x.source); m[k] = (m[k] || 0) + 1; return m; }, {});
  const v23 = rows.some(r => r.mapping || r.plan), v28 = rows.some(r => r.plan), usedCase = caseValue.shots.filter(s => (outline?.paragraphs || []).some(p => (p.caseParagraphs || []).includes(s.paragraph)));
  const film = v23 ? designStats(shots.map(s => ({seconds:s.seconds, row:sb.shots[s.id]})), usedCase, caseValue.shots.map(s => s.visualSystem)) : pictureStats(shots.map(s => ({seconds:s.seconds, row:sb.shots[s.id]})), usedCase);
  if (v23) {
    const pct = o => Object.entries(o).map(([k, v]) => `${k} ${Math.round(v * 100)}%`).join('、');
    md.push('## 分镜', '', `第 ${sb.version} 版，${rows.length} 镜（切镜 ${shots.length} 镜，按字数估 ${shots.length ? (shots.at(-1).endFrame / 30).toFixed(1) : '—'} 秒）。需要真实来源的镜头 ${film.本片.需要真实来源的镜头} 个；写了“同 shot_xxx 的人物”的镜头 ${rows.filter(r => /同\s*shot_\d{3}/u.test(String(r.mapping?.ours?.people || ''))).length} 个。`, '',
      `全片题材组成（按时长）：本片 ${pct(film.本片.各题材时长占比)}；用到的案例段 ${pct(film.案例.各题材时长占比)}。同一画面最长连续：本片 ${film.本片.同一画面最长连续.秒} 秒，案例 ${film.案例.同一画面最长连续.秒} 秒。${film.本片.本片新题材 ? `本片新题材（案例没有）：${pct(film.本片.本片新题材)}。` : ''}`, '');
  } else {
    md.push('## 分镜', '', `第 ${sb.version} 版，${rows.length} 镜（切镜 ${shots.length} 镜，按字数估 ${shots.length ? (shots.at(-1).endFrame / 30).toFixed(1) : '—'} 秒）。主画面来源：${Object.entries(first).map(([k, v]) => `${k} ${v}`).join('、')}；全部画面素材 ${all.length} 个（${Object.entries(bySrc).map(([k, v]) => `${k} ${v}`).join('、')}），多画面的镜头 ${rows.filter(r => materialsOf(r).length > 1).length} 个；写了 2 种以上方案的镜头 ${rows.filter(r => (r.options || []).length >= 2).length} 个。`, '',
      `全片画面构成（本片 / 用到的案例段）：整屏字卡占比 ${Math.round(film.本片.整屏字卡占比 * 100)}% / ${Math.round(film.案例.整屏字卡占比 * 100)}%；同一主画面最长连续 ${film.本片.同一主画面最长连续.秒} 秒 / ${film.案例.同一主画面最长连续.秒} 秒；各类几镜 本片 ${Object.entries(film.本片.各类几镜).map(([k, v]) => `${k} ${v}`).join('、')}，案例 ${Object.entries(film.案例.各类几镜).map(([k, v]) => `${k} ${v}`).join('、')}。`, '');
  }
  const baseline = process.argv.includes('--baseline') ? path.resolve(root, process.argv[process.argv.indexOf('--baseline') + 1]) : null;
  const oBoard = baseline ? readJson(path.join(baseline, 'storyboard.json')) : null, oScript = baseline ? readJson(path.join(baseline, 'script.json')) : null;
  for (const p of outline?.paragraphs || []) {
    const own = shots.filter(s => Number(s.paragraph) === Number(p.no));
    md.push(`### 第 ${p.no} 段 ${cell(p.role)}（案例 ${(p.caseParagraphs || []).join('+')}，${own.length} 镜）`, '');
    if (oScript) { const os = oScript.paragraphs.filter(o => o.caseParagraphs.some(id => (p.caseParagraphs || []).includes(id))); if (os.length) md.push(`旧 workflow 对应段（${os.map(o => o.no).join('、')}）：${short(os.map(o => o.text).join(' ／ '), 200)}；${os.flatMap(o => oBoard.shots.filter(s => s.paragraphNo === o.no)).length} 镜`, ''); }
    const desc = x => x ? [x.genre, x.scene, x.people, x.action, x.technique, x.composition].filter(Boolean).map(v => short(v, 30)).join(' · ') : '';
    // v2.8：分镜是镜头合成方案（plan）
    if (v28) { md.push('| 镜 | 口播 | 要观众得到 | 参考 | 本片要达成的效果 | 那一招 / 意思靠 | 元素 | 为什么这样合成 | 真实来源 |', '|---|---|---|---|---|---|---|---|---|');
      for (const s of own) { const r = sb.shots[s.id], p = r?.plan; md.push(r ? `| ${s.id} | ${cell(s.text)} | ${short(r.audienceGets, 30)} | ${cell(r.caseShot)} | ${short(p?.effect, 40)} | ${cell(p?.device)} / ${cell(p?.weight)} | ${(p?.elements || []).map(e => `${e.layer === '底' ? '底' : '叠'}·${e.kind}：${short(e.content, 24)}`).join('<br>')} | ${short(p?.why, 40)} | ${short(r.realSource, 30)} |` : `| ${s.id} | ${cell(s.text)} | 没写 | | | | | | |`); }
      md.push(''); continue; }
    if (v23) { md.push('| 镜 | 口播 | 要观众得到 | 参考 | 案例那一镜 | 本片这一镜 | 为什么这样迁移 | 真实来源 |', '|---|---|---|---|---|---|---|---|');
      for (const s of own) { const r = sb.shots[s.id]; md.push(r ? `| ${s.id} | ${cell(s.text)} | ${short(r.audienceGets, 30)} | ${cell(r.caseShot)} | ${desc(r.mapping?.case)} | ${desc(r.mapping?.ours)} | ${short(r.mapping?.why, 50)} | ${short(r.realSource, 40)} |` : `| ${s.id} | ${cell(s.text)} | 没写 | | | | | |`); }
      md.push(''); continue; }
    md.push('| 镜 | 口播 | 要观众得到 | 参考 + 映射逻辑 | 画面素材 | 怎么合成 | 包装 | 想过的方案 / 为什么 |', '|---|---|---|---|---|---|---|---|');
    for (const s of own) { const r = sb.shots[s.id]; md.push(r ? `| ${s.id} | ${cell(s.text)} | ${short(r.audienceGets, 40)} | ${cell(r.caseShot)}：${short(r.logic, 80)} | ${materialsOf(r).map((m, i) => `${i + 1}.${name(m.source)}·${m.type || ''} ${short(m.content, 60)}`).join('<br>')} | ${short(r.compose, 40)} | ${short(r.packagingIdea, 40)} | ${(r.options || []).map(o => short(o, 30)).join('；')}${r.why ? ` → ${short(r.why, 50)}` : ''} |` : `| ${s.id} | ${cell(s.text)} | 没写 | | | | | |`); }
    md.push('');
  }
}
// 第 4 步 包装：逐段本片 ↔ 案例样张并排，统计旧 / 新 / 案例
if (steps.includes(4)) {
  const info = readJson(st('film-info.json')), film = readJson(st('film.json'), {versions:[]}), latest = film.versions.at(-1);
  const oldMerged = info ? readJson(path.join(studioRoot, 'multi-shot-projects', info.sourceProject, 'runtime', 'authoring.multi-shot.v1.json')) : null;
  const oldEls = id => oldMerged?.contentShots.find(c => c.shotId === id)?.authoring.elements || [];
  const newEls = id => readJson(st(`packaging/${id}.json`))?.resolved?.elements || [];
  const meta = id => readJson(st(`packaging/${id}.json`))?.meta || [];
  const statOf = (list, elsOf, isCase = false) => {
    let cov = 0, tot = 0, spots = 0, textShots = 0, stickers = 0, sounds = 0, sec = 0;
    for (const s of list) {
      const words = isCase ? (s.keyText || []).map(k => k.text) : elsOf(s.id).filter(e => e.type === 'text').map(e => e.text), m = measureKeyText(isCase ? s.asr : s.text, words);
      cov += m.matchedChars; tot += m.spokenChars; spots += words.length; textShots += words.length ? 1 : 0; sec += s.seconds;
      if (!isCase) { stickers += elsOf(s.id).filter(e => e.type === 'sticker').length; sounds += elsOf(s.id).filter(e => e.soundEffectId).length; }
    }
    return {cov:tot ? cov / tot : 0, per10:sec ? spots / sec * 10 : 0, textShare:list.length ? textShots / list.length : 0, stickers, sounds, spots};
  };
  md.push('## 包装：逐段对照', '', `原项目 \`${info?.sourceProject}\`、原成片不动；新项目 \`${info?.project}\`。渲染了 ${film.versions.length} 版${latest ? `，最新 ${latest.version}：\`${path.relative(path.join(root, '..', '..'), latest.file)}\`（${latest.seconds} 秒）` : ''}。`, '');
  // 案例这一列直接取案例原子数据（和工具里同一份）：大字按原片逐格读出、出现一次算一处
  const facts = await caseFacts(task.caseId), caseStat = x => ({cov:x?.大字覆盖口播 || 0, per10:x?.每10秒几处大字 || 0, textShare:x?.有字镜头占比 || 0, stickers:x?.贴纸数 || 0, spots:x?.大字处数 || 0});
  const allOld = statOf(shots, oldEls), allNew = statOf(shots, newEls), allCase = caseStat(facts.全片);
  md.push(`全片：大字覆盖口播 旧 ${pct(allOld.cov)} → 新 ${pct(allNew.cov)}（案例 ${pct(allCase.cov)}）；大字 旧 ${allOld.spots} → 新 ${allNew.spots} 处；贴纸 旧 ${allOld.stickers} → 新 ${allNew.stickers}（案例全片 ${allCase.stickers} 张、每分钟 ${facts.全片.每分钟贴纸}）；有声元素 旧 ${allOld.sounds} → 新 ${allNew.sounds}。案例列取案例原子数据。`, '');
  md.push('| 段 | 案例段 | 覆盖率 旧/新/案例 | 每10秒几处字 旧/新/案例 | 有字镜头 旧/新/案例 | 贴纸 旧/新/案例 | 新的强度档（安静/点缀/强） |', '|---|---|---|---|---|---|---|');
  for (const p of outline?.paragraphs || []) {
    const own = shots.filter(s => Number(s.paragraph) === Number(p.no)), o = statOf(own, oldEls), n = statOf(own, newEls), c = caseStat(combineFacts(facts, p.caseParagraphs || []));
    const lv = own.flatMap(s => meta(s.id).map(m => m.level)), cnt = k => lv.filter(x => x === k).length;
    md.push(`| ${p.no} ${cell(p.role)} | ${(p.caseParagraphs || []).join('+')} | ${pct(o.cov)} / ${pct(n.cov)} / ${pct(c.cov)} | ${o.per10.toFixed(1)} / ${n.per10.toFixed(1)} / ${c.per10.toFixed(1)} | ${pct(o.textShare)} / ${pct(n.textShare)} / ${pct(c.textShare)} | ${o.stickers} / ${n.stickers} / ${c.stickers} | ${cnt('quiet')}/${cnt('accent')}/${cnt('strong')} |`);
  }
  md.push('');
  fs.mkdirSync(imgDir, {recursive:true});
  const settledT = s => { const starts = newEls(s.id).map(e => e.startFrame); const local = starts.length ? Math.max(...starts) + 12 : (s.endFrame - s.startFrame) / 2; return (s.startFrame + Math.min(local, s.endFrame - s.startFrame - 6)) / 30; };
  for (const p of outline?.paragraphs || []) {
    const own = shots.filter(s => Number(s.paragraph) === Number(p.no)), cs = caseShotsOf(p.caseParagraphs);
    md.push(`### 第 ${p.no} 段 ${cell(p.role)} ↔ 案例 ${(p.caseParagraphs || []).join('+')}`, '');
    md.push('| 镜 | 原句 | 旧大字 | 新大字（角色/强度） | 贴纸 |', '|---|---|---|---|---|');
    for (const s of own) { const els = newEls(s.id), m = meta(s.id); md.push(`| ${s.id} | ${cell(s.text)} | ${oldEls(s.id).filter(e => e.type === 'text').map(e => cell(e.text)).join('、') || '—'} | ${els.filter(e => e.type === 'text').map(e => { const x = m.find(y => y.id === e.id); return `${cell(e.text)}${x ? `（${x.role}/${x.level}）` : ''}`; }).join('、') || '—'} | ${els.some(e => e.type === 'sticker') ? '有' : ''} |`); }
    md.push('', `案例：${cs.map(s => `${s.id}「${cell(s.asr)}」→ ${(s.keyText || []).map(k => k.text).join('、') || '—'}`).join('；')}`, '');
    if (latest && fs.existsSync(latest.file)) {
      const ours = own.slice(0, 12).map(s => ({file:frameAt(latest.file, settledT(s), path.join(imgDir, 'tmp', `${latest.version}-${s.id}.jpg`), 320), label:`本片 ${s.id}`}));
      const theirs = cs.slice(0, 12).map(s => { const f = path.join(caseDir, 'sample-frames', 'settled', `${s.id}.jpg`); const t = Math.max(s.start, s.end - 0.2); return {file:fs.existsSync(f) ? frameAt(f, 0, path.join(imgDir, 'tmp', `case-${s.id}.jpg`), 320) : frameAt(path.resolve(root, env.cases[task.caseId].source), t, path.join(imgDir, 'tmp', `case-${s.id}.jpg`), 320), label:`案例 ${s.id}`}; });
      const a = contactSheet(ours, path.join(imgDir, 'tmp', `p${p.no}-ours.jpg`), {cols:6, width:320, title:`本片第 ${p.no} 段（${latest.version}，字落定时）`});
      const b = contactSheet(theirs, path.join(imgDir, 'tmp', `p${p.no}-case.jpg`), {cols:6, width:320, title:`案例 ${(p.caseParagraphs || []).join('+')}（样张，没有样张的取镜尾）`});
      const both = path.join(imgDir, `第${String(p.no).padStart(2, '0')}段.jpg`);
      spawnSync('ffmpeg', ['-y', '-v', 'error', '-i', a, '-i', b, '-filter_complex', 'vstack=inputs=2', '-q:v', '4', both]);
      md.push(`![第 ${p.no} 段](${path.relative(runDir, both)})`, '');
    }
  }
}
// 关键决定
const decisions = readLines(st('decisions.jsonl'));
if (decisions.length) md.push('## 关键决定', '', '| 第几步 | 决定什么 | 选了什么 | 还考虑过 | 为什么 | 主要的制约 |', '|---|---|---|---|---|---|', ...decisions.map(d => `| ${d.step} | ${cell(d.what)} | ${short(d.chosen, 60)} | ${(d.considered || []).map(x => short(x, 30)).join('；')} | ${short(d.why, 80)} | ${cell(d.constraint)} |`), '');
// 过程
md.push('## 每一轮', '', ...rounds.flatMap(r => [`**${r.round}**（${r.at.slice(11, 16)}）：${cell(r.thinking)}`, ...(r.decisions || []).map(d => `- ${cell(d)}`), '']));
const RAW = new Set(['case_frames', 'case_clip', 'case_transcript', 'case_raw_shots']), rawCalls = calls.filter(c => c.server === 'case' && RAW.has(c.tool));
const what = c => { const a = c.args || {}; return cell(a.paragraph_id || a.shot_id || (a.shot_ids || []).join('、') || (a.from !== undefined ? `${a.from}–${a.to}s` : (a.times || []).join('、'))); };
md.push(`## 回原片看了什么（${rawCalls.length} 次）`, '', '| 时间 | 谁 | 工具 | 看哪里 | 为什么 |', '|---|---|---|---|---|', ...rawCalls.map(c => `| ${c.at.slice(11, 16)} | ${c.agent} | ${c.tool} | ${short(what(c), 60)} | ${short(c.args?.why, 80)} |`), '');
const cmp = calls.filter(c => c.server === 'compare');
md.push(`## 对照工具用了几次`, '', Object.entries(cmp.reduce((m, c) => (m[c.tool] = (m[c.tool] || 0) + 1, m), {})).map(([k, v]) => `${k} ${v} 次`).join('、') || '没用', '');
if (subCalls.length) md.push('## 子 Agent', '', '| 时间 | 谁调的 | 子 Agent | 理由 | 结果 |', '|---|---|---|---|---|', ...subCalls.filter(x => x.event === 'start').map(c => { const e = subCalls.find(x => x.event === 'end' && x.dir === c.dir); return `| ${c.at.slice(11, 16)} | ${c.by} | ${c.name} | ${short(c.reason, 80)} | ${e ? (e.failed ? `没做完：${short(e.failed, 60)}` : `${e.minutes} 分钟`) : '—'} |`; }), '');
// Seedance：每次提交、被拒或失败的镜头、原因、怎么处理的（自动补救不经过 Agent，记在 generation-rescues.jsonl）
{
  const gens = readLines(st('generations.jsonl')), rescues = readLines(st('generation-rescues.jsonl')), ledgerRows = readJson(st('ledger.json'))?.entries || [];
  if (gens.length || rescues.length) {
    const bad = ledgerRows.filter(e => e.status !== 'done' && e.status !== 'reserved');
    const byKind = rescues.reduce((a, r) => ({...a, [r.kind]:(a[r.kind] || 0) + 1}), {});
    md.push('## Seedance 提交、被拒和自动补救', '', `提交 ${gens.filter(g => g.status === 'submitted').length} 次，出画面 ${gens.filter(g => g.status === 'done').length} 次；被拒或失败 ${bad.length} 次；自动补救 ${rescues.length} 次（${Object.entries(byKind).map(([k, n]) => `${k} ${n}`).join('、') || '无'}），不算重做次数。花费约 ${(ledgerRows.reduce((a, e) => a + (e.status === 'done' ? (e.actualYuan ?? e.estimateYuan) : 0), 0)).toFixed(1)} 元。`, '');
    if (bad.length) md.push('| 镜 | 状态 | 原因 |', '|---|---|---|', ...bad.map(e => `| ${e.shotId} | ${e.status} | ${short(e.error || e.note, 120)} |`), '');
    if (rescues.length) md.push('| 时间 | 镜 | 类型 | 怎么处理的 |', '|---|---|---|---|', ...rescues.map(r => `| ${r.at.slice(11, 16)} | ${r.shotId} | ${r.kind} | ${short(r.action + (r.changes ? `：${r.changes}` : ''), 120)} |`), '');
  }
}
md.push('## 出错的工具调用', '', ...(calls.filter(c => c.error).map(c => `- ${c.at.slice(11, 16)} ${c.agent} ${c.server}.${c.tool}：${short(c.error, 160)}`)), calls.some(c => c.error) ? '' : '（没有）', '');
md.push('## Agent 交付', '', `**概述**：${cell(final?.summary) || '（没交付）'}`, '', '**没做完的**', '', ...(final?.unfinished?.length ? final.unfinished.map(n => `- ${cell(n)}`) : ['- （无）']), '', '**Agent 说环境里还缺什么**', '', ...(final?.notes?.length ? final.notes.map(n => `- ${cell(n)}`) : ['- （没写）']), '');
{
  const {readCaseStudies, summarizeCaseStudies} = await import('../tools/lib/case-studies.mjs');
  const cs = summarizeCaseStudies(readCaseStudies(path.join(runDir, 'state')));
  md.push('## 这次自己拆了什么（从自拆记录汇总）', '', ...(cs.条数 ? [`共 ${cs.条数} 条：${Object.entries(cs.按关系).map(([k, n]) => `${k} ${n}`).join('、')}。`, '', ...cs.条目.map(x => `- ${cell(x)}`)] : ['没有自拆记录（这次只读了案例库现成的拆解）。']), '');
}
{
  // 运行状态和续跑（run-status.json）：服务重启、被停之后从哪一步接着跑的
  const st = readJson(path.join(runDir, 'run-status.json'));
  if (st) md.push('## 运行状态和续跑', '', `- 现在：${st.state}${st.finishedAt ? `（${st.finishedAt.slice(0, 16).replace('T', ' ')} 结束）` : ''}${st.error ? `；出错：${st.error}` : ''}`,
    ...(st.resumes || []).map((r, i) => `- 第 ${i + 1} 次续跑（${r.at.slice(0, 16).replace('T', ' ')}）：${r.自动续跑 ? `大脑进程断了自动续跑（${r.why}，等网络 ${r.waitedSeconds} 秒）` : `上次 ${r.上次状态}`}；已做完 ${r.已做完?.length ? r.已做完.join('、') : '无'}；这次${r.这次从 != null ? `从第 ${r.这次从} 步接着` : '只收尾交付'}`),
    ...((st.resumes || []).length ? [] : ['- 没有续跑过']),
    ...(st.network ? [`- 网络：导演会话里网络断了续上 ${st.network.会话里网络续上} 次、共等 ${st.network.会话里等网络秒} 秒；子 Agent 里续上 ${st.network.子Agent网络续上 || 0} 次、共等 ${st.network.子Agent等网络秒 || 0} 秒；大脑进程断了自动续跑 ${st.network.自动续跑} 次、共等 ${st.network.自动续跑等网络秒} 秒`] : []), '');
  const recovered = readLines(path.join(runDir, 'state', 'generation-rescues.jsonl')).filter(x => x.kind === '续跑');
  if (recovered.length) md.push(`续跑时接着查回中断前在途的生成 ${recovered.length} 镜（没重交）：${recovered.map(x => x.shotId).join('、')}`, '');
}
md.push('## 编排器记录', '', ...(fs.existsSync(path.join(runDir, 'orchestrator.log')) ? fs.readFileSync(path.join(runDir, 'orchestrator.log'), 'utf8').trim().split('\n').map(l => `- ${l.slice(11, 19)} ${l.slice(25)}`) : []), '');
fs.rmSync(path.join(imgDir, 'tmp'), {recursive:true, force:true});
const out = path.join(runDir, '报告.md');
fs.writeFileSync(out, md.join('\n') + '\n');
console.log(out);
