#!/usr/bin/env node
// 成片 Agent 版本库（2026-11-18 建，11/19 改成按哈希只存一份）：每次改架构、skill、工具前存一版，随时能把整套流程还原到某一版。
//
//   node scripts/film-agent-version.mjs list
//   node scripts/film-agent-version.mjs snapshot <版本> --note "一句话改了什么" [--run 运行目录名[=备注]]...
//        [--date "YYYY-MM-DD HH:MM"] [--from 目录] [--3050 相对路径,...] [--source "来源"] [--force]
//   node scripts/film-agent-version.mjs diff <版本>
//   node scripts/film-agent-version.mjs restore <版本> [--apply]
//   node scripts/film-agent-version.mjs restore <版本> --to <新目录> [--with-inputs] [--apply]
//   node scripts/film-agent-version.mjs add-run <版本> <运行目录名> [--note "备注"]
//   node scripts/film-agent-version.mjs gc [--apply]          # 删掉没有哪一版用到的文件内容
//
// 版本库在 experiments/backup-maintenance/film-agent-versions/：
//   objects/<哈希前两位>/<哈希>   文件内容，按哈希只存一份；和以前哪一版相同的文件不再存
//   <版本>/version.json          清单：整套代码、案例库 JSON、3050 文件各自的路径 → 哈希；版本号、代码时间、改了什么、跑过的运行、大小
//   <版本>/恢复说明.md
// 存的范围：代码（brains、roles、runtime、skills、tools、scripts、tests、environment.json、README.md）、
// 案例库每个案例目录顶层的 JSON（图片、音效确认页、媒体不存）、这一版相关的 3050 文件；runs 不存。
//
// 还原的规矩：默认只列出要换、要加、要删的文件，加 --apply 才改。还原线上目录前先自动存一份“<现版本>-还原前-<时间>”；
// runs/、data/、memory/、tasks/ 不碰；有运行在跑（runs 里 run-status 是 running）或 3040 的 busy-check 不过就拒绝；
// 3050 的文件和要重启的只打印，不自己改、不自己重启。本脚本自己不进版本，还原时也不动它。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const FA = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const EXP = path.dirname(FA);
const REPO = path.dirname(EXP);
const VERS = path.join(EXP, 'backup-maintenance', 'film-agent-versions');
const OBJ = path.join(VERS, 'objects');
const STUDIO = path.join(EXP, 'case-driven-studio');
const BUSY = path.join(EXP, 'montage-asr-pipeline-runtime-studio', 'scripts', 'studio-busy-check.mjs');
const CODE = ['brains', 'roles', 'runtime', 'skills', 'tools', 'scripts', 'tests', 'environment.json', 'README.md'];
const SELF = 'scripts/film-agent-version.mjs';
const INPUTS = ['tasks', 'data', 'memory'];
const RESTART_3050 = 'launchctl kickstart -k gui/$(id -u)/local.hyperframes.case-driven-studio';
const rel = p => path.relative(REPO, p) || '.';
const skipName = n => n === '.DS_Store' || n === '__pycache__' || n === 'node_modules' || n.endsWith('.pyc') || n.endsWith('~');
const sha = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const pad = n => String(n).padStart(2, '0');
const stamp = (d = new Date()) => `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
const human = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const size = b => (b >= 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const fail = msg => { console.error(`出错：${msg}`); process.exit(1); };
const objPath = h => path.join(OBJ, h.slice(0, 2), h);

// ---------- 读文件树 ----------
function walk(base, r, out) {
  const abs = path.join(base, r);
  if (!fs.existsSync(abs)) return out;
  const st = fs.lstatSync(abs);
  if (st.isDirectory()) { for (const n of fs.readdirSync(abs).sort()) if (!skipName(n)) walk(base, path.posix.join(r, n), out); }
  else if (st.isFile()) out.push(r);
  return out;
}
/** 整套代码：相对路径 → 哈希（不含本脚本）。 */
function codeTree(base) {
  const m = {};
  for (const top of CODE) for (const r of walk(base, top, [])) if (r !== SELF) m[r] = sha(path.join(base, r));
  return m;
}
/** 案例库：<案例>/<名字>.json → 哈希，只取每个案例目录顶层的 JSON。 */
function caseTree(base) {
  const m = {};
  if (!fs.existsSync(base)) return m;
  for (const id of fs.readdirSync(base).sort()) {
    const d = path.join(base, id);
    if (skipName(id) || !fs.statSync(d).isDirectory()) continue;
    for (const f of fs.readdirSync(d).sort()) if (f.endsWith('.json') && fs.statSync(path.join(d, f)).isFile()) m[`${id}/${f}`] = sha(path.join(d, f));
  }
  return m;
}

// ---------- 版本库 ----------
function readVersion(v) {
  const f = path.join(VERS, v, 'version.json');
  if (v === 'objects' || !fs.existsSync(f)) return null;
  return JSON.parse(fs.readFileSync(f, 'utf8'));
}
function allVersions() {
  if (!fs.existsSync(VERS)) return [];
  return fs.readdirSync(VERS).map(readVersion).filter(Boolean)
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.savedAt).localeCompare(String(b.savedAt)) || a.version.localeCompare(b.version));
}
function mustVersion(v) {
  if (!v) fail('要写版本号，比如 v2.7；有哪些版本用 list 看');
  const V = readVersion(v);
  if (!V) fail(`版本库里没有 ${v}（${rel(VERS)}）；有哪些版本用 list 看`);
  return V;
}
const hashesOf = V => [...Object.values(V.code || {}), ...Object.values(V.caseLibrary || {}), ...Object.values(V.studio3050 || {}).map(x => x.sha)];
/** 3050 要跟的文件：所有版本里存过的 3050 文件。 */
const tracked3050 = () => [...new Set(allVersions().flatMap(V => Object.keys(V.studio3050 || {})))].sort();
/** 和某棵代码树完全一样的版本；没有就找差得最少的。 */
function matchVersion(code) {
  let best = null;
  for (const V of allVersions()) {
    if (V.version.includes('-还原前-')) continue;
    const keys = new Set([...Object.keys(code), ...Object.keys(V.code)]);
    let n = 0; for (const k of keys) if (code[k] !== V.code[k]) n += 1;
    if (!best || n < best.n || (n === best.n && V.date >= best.V.date)) best = {V, n};
  }
  return best;
}
/** 把一个文件存进 objects（已有就不存），返回新存的字节数。 */
function storeObject(file, h) {
  const p = objPath(h);
  if (fs.existsSync(p)) return 0;
  fs.mkdirSync(path.dirname(p), {recursive:true});
  const tmp = `${p}.tmp-${process.pid}`;
  fs.copyFileSync(file, tmp);
  if (sha(tmp) !== h) { fs.rmSync(tmp); fail(`存的时候内容变了：${file}`); }
  fs.renameSync(tmp, p);
  return fs.statSync(p).size;
}
function fromObject(h, to) {
  const p = objPath(h);
  if (!fs.existsSync(p)) fail(`版本库里缺文件内容 ${h}（objects 被删过？）`);
  fs.mkdirSync(path.dirname(to), {recursive:true});
  fs.copyFileSync(p, to);
}

function writeRestoreNote(V) {
  const n = o => Object.keys(o || {}).length;
  const runs = (V.runs || []).map(r => `- \`${r.run}\`${r.note ? `：${r.note}` : ''}`);
  const st = Object.entries(V.studio3050 || {}).map(([p, x]) => `- \`${p}\`${x.changedHere === true ? '（这一版改的）' : x.changedHere === false ? '（和上一版一样）' : ''}`);
  const md = [`# 成片 Agent ${V.version} 恢复说明`, '',
    `${V.note}`, '',
    `- 代码时间：${V.date}；存进版本库：${V.savedAt}`,
    `- 来源：${V.source || '当时的线上目录'}`,
    `- 整套：代码 ${n(V.code)} 个文件、案例库 JSON ${n(V.caseLibrary)} 个、3050 文件 ${n(V.studio3050)} 个，还原出来共 ${size(V.size?.totalBytes || 0)}；这一版新存 ${V.size?.newFiles ?? '?'} 个文件 ${size(V.size?.newBytes || 0)}，其余和之前的版本相同、不重复存（内容在 ../objects/）`, '',
    '## 还原（在 experiments/film-agent-20261116 下）', '',
    `1. 先看要换、要加、要删哪些：\`node scripts/film-agent-version.mjs restore ${V.version}\``,
    `2. 确认没有运行在跑、3040 空闲，再 \`node scripts/film-agent-version.mjs restore ${V.version} --apply\`。会先把现在这套自动存成“<现版本>-还原前-<时间>”，runs/、data/、memory/、tasks/ 不动。`,
    '3. 照打印出来的提示处理 3050：要换的文件手动拷，3050 空闲时再重启。成片 Agent 自己不用重启（每次运行都新起工具进程）。', '',
    `想先在别的目录试：\`node scripts/film-agent-version.mjs restore ${V.version} --to ../film-agent-restore-${V.version} --with-inputs --apply\`，再在那个目录跑 \`node --test tests/*.test.mjs\` 和 \`bash scripts/selftest-v2.sh\`。目录要放在 experiments/ 下（装配表里的 ../case-driven-studio 等相对路径才找得到），用完删掉。`, '',
    ...(st.length ? ['## 3050 文件', '', ...st, ''] : []),
    '## 用这版跑过的运行', '', ...(runs.length ? runs : ['（还没有）']), ''];
  fs.writeFileSync(path.join(VERS, V.version, '恢复说明.md'), md.join('\n'));
}
function saveVersion(V) {
  const dir = path.join(VERS, V.version);
  fs.mkdirSync(dir, {recursive:true});
  fs.writeFileSync(path.join(dir, 'version.json'), `${JSON.stringify(V, null, 1)}\n`);
  writeRestoreNote(V);
}

// ---------- snapshot ----------
function snapshot(v, o) {
  if (!v || /[\\/]|^\./u.test(v) || v === 'objects') fail('版本号不能空，不能带 / 或以 . 开头，不能叫 objects');
  if (!o.note) fail('要写 --note "一句话改了什么"');
  if (readVersion(v) && !o.force) fail(`${v} 已经存过。要覆盖加 --force，通常应该换个版本号，比如 ${v}.1`);
  const src = path.resolve(o.from || FA);
  const code = codeTree(src);
  if (!Object.keys(code).length) fail(`${rel(src)} 里没有代码`);
  const caseSrc = path.join(src, 'case-library'), cases = caseTree(caseSrc);
  const stSrc = src === FA ? STUDIO : path.join(src, '3050');
  const date = o.date || human();
  const prev = allVersions().filter(V => V.version !== v && String(V.date) <= date && !V.version.includes('-还原前-')).pop();
  const studio3050 = {};
  for (const p of [...new Set([...tracked3050(), ...(o['3050'] || [])])].sort()) {
    const f = path.join(stSrc, p);
    if (!fs.existsSync(f)) continue;
    const h = sha(f), before = prev?.studio3050?.[p]?.sha;
    studio3050[p] = {sha:h, changedHere: before ? before !== h : null};
  }
  let newFiles = 0, newBytes = 0, totalBytes = 0;
  const put = (file, h) => { const b = storeObject(file, h); if (b) { newFiles += 1; newBytes += b; } totalBytes += fs.statSync(file).size; };
  for (const [r, h] of Object.entries(code)) put(path.join(src, r), h);
  for (const [r, h] of Object.entries(cases)) put(path.join(caseSrc, r), h);
  for (const [p, x] of Object.entries(studio3050)) put(path.join(stSrc, p), x.sha);
  const V = {version:v, date, savedAt:human(), note:o.note, source:o.source || (src === FA ? '线上目录 experiments/film-agent-20261116' : rel(src)),
    runs:(o.run || []).map(x => { const [run, ...rest] = String(x).split('='); return {run, note:rest.join('=') || ''}; }),
    size:{newFiles, newBytes, totalFiles:Object.keys(code).length + Object.keys(cases).length + Object.keys(studio3050).length, totalBytes},
    code, caseLibrary:cases, studio3050};
  saveVersion(V);
  console.log(`存好了 ${v}：代码 ${Object.keys(code).length} 个文件、案例库 JSON ${Object.keys(cases).length} 个、3050 ${Object.keys(studio3050).length} 个，整套 ${size(totalBytes)}；新存 ${newFiles} 个文件 ${size(newBytes)}（其余和之前的版本相同，不重复存）`);
  return V;
}

// ---------- 比较 ----------
function compare(V, base = FA) {
  const cur = codeTree(base), ver = V.code;
  const changed = Object.keys(ver).filter(k => k in cur && cur[k] !== ver[k]).sort();
  const add = Object.keys(ver).filter(k => !(k in cur)).sort();
  const del = Object.keys(cur).filter(k => !(k in ver)).sort();
  const curCase = caseTree(path.join(base, 'case-library')), verCase = V.caseLibrary || {};
  const caseChanged = Object.keys(verCase).filter(k => k in curCase && curCase[k] !== verCase[k]).sort();
  const caseAdd = Object.keys(verCase).filter(k => !(k in curCase)).sort();
  const caseKeep = Object.keys(curCase).filter(k => !(k in verCase)).sort();
  const st = Object.entries(V.studio3050 || {}).filter(([p, x]) => { const f = path.join(STUDIO, p); return !fs.existsSync(f) || sha(f) !== x.sha; }).map(([p]) => p);
  const stUnknown = tracked3050().filter(p => !(p in (V.studio3050 || {})));
  return {changed, add, del, caseChanged, caseAdd, caseKeep, st, stUnknown};
}
const lines = f => { try { return fs.readFileSync(f, 'utf8').split('\n').length; } catch { return '?'; } };
function printPlan(V, c) {
  const list = (title, arr, fmt = r => r) => { console.log(`\n${title}（${arr.length}）`); for (const r of arr) console.log(`  ${fmt(r)}`); };
  list('还原时要换成这版的', c.changed, r => `${r}（现在 ${lines(path.join(FA, r))} 行 → 这版 ${lines(objPath(V.code[r]))} 行）`);
  list('还原时要加回来的（这版有、现在没有）', c.add);
  list('还原时要删掉的（现在有、这版没有）', c.del);
  list('案例库 JSON 要换成这版的', [...c.caseChanged, ...c.caseAdd].map(r => `case-library/${r}`));
  if (c.caseKeep.length) list('案例库 JSON 这版没有、保留不删（旧代码用不到）', c.caseKeep.map(r => `case-library/${r}`));
  if (c.st.length || c.stUnknown.length) {
    console.log('\n3050（只打印，不自动改）：');
    for (const p of c.st) console.log(`  和这版不同：${p}\n    要换回这版：cp "${rel(objPath(V.studio3050[p].sha))}" "${rel(path.join(STUDIO, p))}"（先备份现在的）`);
    for (const p of c.stUnknown) console.log(`  这版没存：${p}（当时的样子不知道，保持现状）`);
    if (c.st.length) console.log(`  换完要重启 3050 才生效：先确认 3050 没任务在跑，再 ${RESTART_3050}`);
  } else console.log('\n3050：这版相关的文件和现在一样，不用动、不用重启。');
}

// ---------- 运行中检查 ----------
function runningRuns(base = FA) {
  const R = path.join(base, 'runs'), out = [];
  if (!fs.existsSync(R)) return out;
  for (const d of fs.readdirSync(R)) {
    const f = path.join(R, d, 'run-status.json');
    if (!fs.existsSync(f)) continue;
    try {
      const s = JSON.parse(fs.readFileSync(f, 'utf8'));
      if (s.state !== 'running') continue;
      let alive = false; try { process.kill(s.pid, 0); alive = true; } catch {}
      out.push({run:d, pid:s.pid, alive});
    } catch {}
  }
  return out;
}
function busy3040() {
  const r = spawnSync(process.execPath, [BUSY], {cwd:REPO, encoding:'utf8', timeout:120_000});
  return {ok:r.status === 0, out:`${r.stdout || ''}${r.stderr || ''}`.trim()};
}

// ---------- restore ----------
function copyTree(from, to) {
  for (const r of walk(from, '.', [])) { const t = path.join(to, r); fs.mkdirSync(path.dirname(t), {recursive:true}); fs.copyFileSync(path.join(from, r), t); }
}
function restoreTo(V, o) {
  const dir = path.resolve(o.to);
  if (dir === FA || dir.startsWith(`${FA}${path.sep}`)) fail('--to 不能是线上目录或它里面');
  if (fs.existsSync(dir) && fs.readdirSync(dir).length && !o.force) fail(`${rel(dir)} 已经有东西，换个新目录`);
  if (path.dirname(dir) !== EXP) console.log(`提醒：${rel(dir)} 不在 experiments/ 下，装配表里的 ../case-driven-studio 等相对路径会找不到`);
  console.log(`把 ${V.version} 还原到新目录 ${rel(dir)}：代码 ${Object.keys(V.code).length} 个文件、案例库 JSON ${Object.keys(V.caseLibrary || {}).length} 个${o['with-inputs'] ? '；另外从线上拷输入（tasks、data、memory、案例库的图和工作目录、这版自测脚本用到的 runs 底子），线上只读' : ''}`);
  if (!o.apply) { console.log('\n只列计划，没改任何东西。加 --apply 才拷。'); return; }
  fs.mkdirSync(dir, {recursive:true});
  if (o['with-inputs']) {
    for (const top of INPUTS) if (fs.existsSync(path.join(FA, top))) copyTree(path.join(FA, top), path.join(dir, top));
    const CL = path.join(FA, 'case-library');
    for (const id of fs.existsSync(CL) ? fs.readdirSync(CL) : []) {
      const d = path.join(CL, id);
      if (skipName(id) || !fs.statSync(d).isDirectory()) continue;
      for (const n of fs.readdirSync(d)) { const p = path.join(d, n); if (fs.statSync(p).isDirectory()) copyTree(p, path.join(dir, 'case-library', id, n)); }
    }
    // 自测用到的运行目录（这版自测脚本里写到的 runs/xxx，线上有的才拷）
    const h = V.code['scripts/selftest-v2.sh'];
    const used = h ? [...new Set([...fs.readFileSync(objPath(h), 'utf8').matchAll(/runs\/([\w.-]+)/gu)].map(m => m[1]))] : [];
    for (const r of used.filter(x => fs.existsSync(path.join(FA, 'runs', x)))) copyTree(path.join(FA, 'runs', r), path.join(dir, 'runs', r));
  }
  for (const [r, h] of Object.entries(V.code)) fromObject(h, path.join(dir, r));
  for (const [r, h] of Object.entries(V.caseLibrary || {})) fromObject(h, path.join(dir, 'case-library', r));
  fs.mkdirSync(path.join(dir, 'scripts'), {recursive:true});
  fs.copyFileSync(path.join(FA, SELF), path.join(dir, SELF));
  const got = codeTree(dir), bad = Object.keys(V.code).filter(k => got[k] !== V.code[k]);
  if (bad.length) fail(`拷完核对不上：${bad.slice(0, 5).join('、')}`);
  console.log(`拷好了，代码哈希逐个核对一致。在 ${rel(dir)} 里可以跑：node --test tests/*.test.mjs；bash scripts/selftest-v2.sh`);
}
function restoreLive(V, o) {
  const c = compare(V);
  const cur = matchVersion(codeTree(FA));
  console.log(`还原线上目录到 ${V.version}（${V.note}）。现在的代码${cur ? (cur.n ? `最接近 ${cur.V.version}（差 ${cur.n} 个文件）` : `就是 ${cur.V.version}`) : '还没存过版本'}。`);
  printPlan(V, c);
  console.log('\n不碰：runs/、data/、memory/、tasks/；本脚本自己不动。成片 Agent 不用重启（每次运行都新起工具进程），3040 也不用重启（它只起 run.mjs、读结果）。');
  if (!c.changed.length && !c.add.length && !c.del.length && !c.caseChanged.length && !c.caseAdd.length) { console.log('\n代码和案例库 JSON 已经是这版，不用还原。'); return; }
  if (!o.apply) { console.log('\n只列计划，没改任何东西。确认后加 --apply。'); return; }
  const running = runningRuns();
  if (running.length) fail(`有运行状态是 running，不还原：\n${running.map(r => `  ${r.run}（pid ${r.pid}，${r.alive ? '进程在' : '进程已不在——确认是中断的，先在 Studio 里停掉或改掉状态'}）`).join('\n')}`);
  const b = busy3040();
  if (!b.ok) fail(`3040 的 busy-check 没过，不还原：\n${b.out}`);
  const pre = `${cur ? (cur.n ? `${cur.V.version}之后改动` : cur.V.version) : '未存版本'}-还原前-${stamp()}`;
  snapshot(pre, {note:`还原到 ${V.version} 之前自动存的线上代码`});
  for (const r of [...c.changed, ...c.add]) fromObject(V.code[r], path.join(FA, r));
  for (const r of c.del) fs.rmSync(path.join(FA, r));
  for (const top of CODE) {  // 删空目录
    const prune = d => { if (!fs.existsSync(d) || !fs.statSync(d).isDirectory()) return; for (const n of fs.readdirSync(d)) prune(path.join(d, n)); if (d !== path.join(FA, top) && !fs.readdirSync(d).filter(n => n !== '.DS_Store').length) fs.rmSync(d, {recursive:true}); };
    prune(path.join(FA, top));
  }
  for (const r of [...c.caseChanged, ...c.caseAdd]) fromObject(V.caseLibrary[r], path.join(FA, 'case-library', r));
  const after = compare(V);
  if (after.changed.length || after.add.length || after.del.length || after.caseChanged.length || after.caseAdd.length) fail('还原后核对还有差别，请看 diff');
  console.log(`\n已还原到 ${V.version}，代码和案例库 JSON 哈希逐个核对一致。还原前那套存成了 ${pre}，要回去：restore ${pre} --apply。`);
  if (after.st.length) console.log(`还剩 3050 的 ${after.st.length} 个文件要手动处理（见上面），处理完空闲时重启 3050。`);
}

// ---------- list / add-run / gc ----------
function list() {
  const all = allVersions();
  if (!all.length) { console.log(`版本库是空的（${rel(VERS)}）`); return; }
  const m = matchVersion(codeTree(FA));
  const used = new Set(all.flatMap(hashesOf));
  let objBytes = 0; for (const h of used) if (fs.existsSync(objPath(h))) objBytes += fs.statSync(objPath(h)).size;
  console.log(`版本库：${rel(VERS)}（${all.length} 版，文件内容按哈希只存一份，共 ${size(objBytes)}）\n现在线上代码：${m ? (m.n ? `最接近 ${m.V.version}，差 ${m.n} 个文件（没存成版本）` : `就是 ${m.V.version}`) : '—'}\n`);
  for (const V of all) {
    const runs = (V.runs || []).map(r => r.run).join('、');
    const z = V.size || {};
    console.log(`${V.version.padEnd(10)} ${V.date}  ${V.note}`);
    console.log(`${' '.repeat(11)}这版新存 ${z.newFiles ?? '?'} 个文件 ${size(z.newBytes || 0)}｜还原出来整套 ${z.totalFiles ?? '?'} 个 ${size(z.totalBytes || 0)}${runs ? `｜运行：${runs}` : ''}`);
  }
}
function addRun(v, run, o) {
  const V = mustVersion(v);
  if (!run) fail('要写运行目录名');
  if (!fs.existsSync(path.join(FA, 'runs', run))) console.log(`提醒：runs/ 里没有 ${run}`);
  V.runs = (V.runs || []).filter(r => r.run !== run).concat([{run, note:o.note || ''}]);
  saveVersion(V);
  console.log(`${v} 记上了运行 ${run}`);
}
function gc(o) {
  const used = new Set(allVersions().flatMap(hashesOf)), orphan = [];
  if (fs.existsSync(OBJ)) for (const d of fs.readdirSync(OBJ)) for (const h of fs.readdirSync(path.join(OBJ, d))) if (!used.has(h)) orphan.push(path.join(OBJ, d, h));
  const bytes = orphan.reduce((a, f) => a + fs.statSync(f).size, 0);
  console.log(`没有哪一版用到的文件内容：${orphan.length} 个，${size(bytes)}`);
  if (!orphan.length) return;
  if (!o.apply) { console.log('只列出来，没删。加 --apply 才删。'); return; }
  for (const f of orphan) fs.rmSync(f);
  console.log('删好了。');
}

// ---------- 参数 ----------
function parse(argv) {
  const pos = [], o = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const k = a.slice(2);
    if (['apply', 'force', 'with-inputs'].includes(k)) { o[k] = true; continue; }
    const val = argv[i + 1]; i += 1;
    if (val === undefined) fail(`--${k} 后面要跟值`);
    if (k === 'run') (o.run ||= []).push(val);
    else if (k === '3050') o['3050'] = [...(o['3050'] || []), ...val.split(',').map(s => s.trim()).filter(Boolean)];
    else o[k] = val;
  }
  return {pos, o};
}
const {pos:[cmd, ...args], o} = parse(process.argv.slice(2));
if (cmd === 'list') list();
else if (cmd === 'snapshot') snapshot(args[0], o);
else if (cmd === 'diff') {
  const V = mustVersion(args[0]), c = compare(V);
  console.log(`${V.version}（${V.date}）和现在的线上代码比：不同 ${c.changed.length}、这版有现在没有 ${c.add.length}、现在有这版没有 ${c.del.length}；案例库 JSON 不同 ${c.caseChanged.length + c.caseAdd.length}；3050 不同 ${c.st.length}`);
  printPlan(V, c);
} else if (cmd === 'restore') { const V = mustVersion(args[0]); if (o.to) restoreTo(V, o); else restoreLive(V, o); }
else if (cmd === 'add-run') addRun(args[0], args[1], o);
else if (cmd === 'gc') gc(o);
else {
  console.log('用法：list | snapshot <版本> --note "…" | diff <版本> | restore <版本> [--apply] [--to 新目录 --with-inputs] | add-run <版本> <运行> | gc [--apply]');
  process.exit(cmd ? 1 : 0);
}
