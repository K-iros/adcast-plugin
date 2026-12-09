#!/usr/bin/env node
// v3.0 家族工具逐项过一遍：每个 what / kind / step / source / dry_run / no_text / end，家族调用和直接调老工具比结果。
//   node scripts/family-sweep.mjs [--run <基准运行目录>] [--out <结果 md>]
// 做法：基准运行目录克隆两份（A、B，APFS 克隆，原目录不动）。A 里调家族工具，B 里同一组参数直接调老工具，按同样的先后跑；
// 读类比返回的文字（路径、时间、临时文件名抹平），写类再比写出来的文件（去掉时间字段）。花钱或调模型的不真跑：生成用替身验参数转到了对的老工具，
// 配音、派子 Agent 只验家族名接到的是同一个老工具；look 的 render 走 3050（免费）只在 A 里试 1 镜。
// 跑的时候 A、B 会在 3050 各建临时项目（film-agent-famsweepa<编号>-pN、famsweepb<编号>-pN，编号每次新取），跑完（出错也一样）用 3050 自己的删除接口删掉，只删这次编号的。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };

// ---------- worker：在一份运行副本里按顺序调一串工具，结果写进 JSON ----------
if (process.argv[2] === '--worker') {
  const [, , , side, casesFile, outFile] = process.argv;
  const {toolsOf, WITH_IMAGES} = await import('../tools/lib/mcp.mjs');
  const cases = JSON.parse(fs.readFileSync(casesFile, 'utf8')), out = {};
  const call = async ([service, tool, args]) => {
    const t = (await toolsOf(service)).find(x => x.name === tool);
    if (!t) throw new Error(`没有 ${service}.${tool}`);
    const v = await t.run(JSON.parse(JSON.stringify(args)));
    return v && v[WITH_IMAGES] ? {text:v.text, images:v.images.length} : {text:typeof v === 'string' ? v : JSON.stringify(v, null, 1), images:0};
  };
  for (const c of cases) {
    const spec = side === 'A' ? c.family : c.old;
    if (!spec) { out[c.id] = null; continue; }
    try {
      if (spec[0] === '@stub') out[c.id] = await stub(spec[1]);
      else if (spec[0] === '@same') { const fam = (await toolsOf(spec[1])).find(x => x.name === spec[2]), old = (await toolsOf(spec[1])).find(x => x.name === spec[3]); out[c.id] = {text:fam && old && fam.run === old.run && fam.logAs() === old.name ? '同一个 run' : '不是同一个', images:0}; }
      else out[c.id] = await call(spec);
    } catch (error) { out[c.id] = {error:String(error.message).slice(0, 600)}; }
  }
  fs.writeFileSync(outFile, JSON.stringify(out, null, 1));
  process.exit(0);

  /** 生成不真跑：把老工具的 run 换成替身，看家族把哪几项、去掉 kind 之后交给了谁。 */
  async function stub(kind) {
    const gen = await toolsOf('generate'), img = await toolsOf('images');
    const fam = gen.find(t => t.name === 'generate'), vid = gen.find(t => t.name === 'generate_videos'), im = img.find(t => t.name === 'generate_images');
    const seen = {}, keep = {vid:vid.run, im:im.run};
    vid.run = async a => { seen.generate_videos = a; return '替身：视频'; };
    im.run = async a => { seen.generate_images = a; return '替身：图'; };
    try { await fam.run({items:[{kind:'image', shot_id:'shot_001', prompt:'甲', why:'乙'}, {kind:'video', shot_id:'shot_002', prompt:'丙', why:'丁'}]}); }
    finally { vid.run = keep.vid; im.run = keep.im; }
    return {text:JSON.stringify(seen), images:0, logAs:fam.logAs({items:[{kind:'image'}, {kind:'video'}]})};
  }
}

// ---------- 主程序 ----------
const BASE = path.resolve(arg('--run', path.join(ROOT, '..', 'film-agent-20261116', 'runs', '20261124-1354-studio-学而思数学_成片Agent_v2.9.51_新案例38687475689')));
const OUT = path.resolve(arg('--out', path.join(ROOT, 'drafts', 'v30', '家族工具逐项验.md')));
// 两份副本的目录名带这次的 4 位编号：3050 项目号取运行目录名的前 13 个字母数字（famsweepA + 编号）；3050 删过的项目号永久不让再用，所以每次取没用过的新号
const {studio} = await import('../tools/lib/env.mjs');
const S = studio(), projRoot = path.join(S.root, 'multi-shot-projects'), deletions = path.join(S.root, '.project-deletions');
const taken = t => ['a', 'b'].some(side => [projRoot, deletions].some(d => fs.existsSync(d) && fs.readdirSync(d).some(n => n.startsWith(`film-agent-famsweep${side}${t}-p`))));
let tag; do tag = Math.random().toString(36).slice(2, 6).padEnd(4, '0'); while (taken(tag));
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'famsweep-'));
const A = path.join(work, `famsweepA${tag}`), B = path.join(work, `famsweepB${tag}`);
for (const d of [A, B]) {
  spawnSync('cp', ['-cR', BASE, d]);
  for (const f of ['studio-project.json', 'project.lock.json']) fs.rmSync(path.join(d, 'state', f), {force:true}); // render 建新的 3050 项目，不碰基准运行的项目
}
const st = (d, ...p) => path.join(d, 'state', ...p);
const readJ = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const caseId = readJ(path.join(BASE, 'task.json'))?.task?.caseId;
const outline = readJ(st(BASE, 'docs', 'outline.json'));
const sb = readJ(st(BASE, 'docs', 'storyboard.json'));
const shots = readJ(st(BASE, 'shots.json'))?.shots || [];
const vis3 = readJ(st(BASE, 'visuals', 'shot_003.json'));
const pack18 = readJ(st(BASE, 'packaging', 'shot_018.json'))?.input;
const film = readJ(st(BASE, 'packaging-film.json'));
const layerCall = fs.readFileSync(path.join(BASE, 'calls.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)).find(c => c.tool === 'set_layers' && c.args?.shot_id === 'shot_016' && !c.error);
const ends = shots.map(s => ({paragraph:s.paragraph, end:Array.from(String(s.text).replace(/[\p{P}\p{S}\s]+$/u, '')).slice(-3).join('')}));
const W = 'workspace', C = 'case';
const R = (fam, sub, family, old, how, files = []) => ({id:`${fam}|${sub}`, fam, sub, family, old, how, files});
const cases = [
  // case.read 13 种
  ...[['overview', 'case_overview', {case_id:caseId}], ['paragraphs', 'case_paragraph', {case_id:caseId, paragraph_id:'p01'}], ['shot', 'case_shot', {case_id:caseId, shot_id:'s001'}],
    ['skeleton', 'case_skeleton', {case_id:caseId, shot_ids:['s001', 's002']}], ['facts', 'case_facts', {case_id:caseId, paragraph_ids:['p01']}], ['packaging', 'case_packaging', {case_id:caseId, paragraph_id:'p01'}],
    ['packaging_refs', 'case_packaging_refs', {case_id:caseId, mode:'character', limit:2}], ['search', 'search_case_shots', {case_id:caseId, query:'梗图', limit:3}], ['frames', 'case_frames', {why:'核对', case_id:caseId, shot_ids:['s001'], sheet:true}],
    ['clip', 'case_clip', {why:'核对', case_id:caseId, from:1, to:2}], ['transcript', 'case_transcript', {why:'核对', case_id:caseId, paragraph_id:'p01'}], ['raw_shots', 'case_raw_shots', {why:'核对', case_id:caseId, paragraph_id:'p01'}]]
    .map(([w, t, a]) => R('case.read', w, [C, 'read', {what:w, ...a}], [C, t, a], '同参数比返回')),
  R('case.read', 'numbers', [C, 'read', {what:'numbers'}], ['planner', 'case_numbers', {}], '同参数比返回（跨服务转到 planner）'),
  // workspace.read 10 种 + 资料地图 5 份
  ...[['outline', W, 'read_outline', {}], ['storyboard', W, 'read_storyboard', {shot_ids:['shot_001']}], ['shots', 'shots', 'get_shots', {}], ['voice', 'voice', 'voice_status', {}], ['assembly', 'look', 'assembly_of', {shot_ids:['shot_001']}],
    ['numbers', 'planner', 'plan_numbers', {targetSeconds:120, paragraphs:(outline?.paragraphs || []).map(p => ({no:p.no, caseParagraphs:p.caseParagraphs}))}, {targetSeconds:120, paragraph_plan:(outline?.paragraphs || []).map(p => ({no:p.no, caseParagraphs:p.caseParagraphs}))}], ['quota', 'packaging', 'packaging_quota', {}], ['budget', 'ledger', 'budget_status', {}],
    ['delivery', W, 'delivery_check', {}], ['rounds', W, 'list_rounds', {}]].map(([w, s, t, a, fa]) => R('workspace.read', w, [W, 'read', {what:w, ...(fa || a)}], [s, t, a], fa ? '同参数比返回（家族里叫 paragraph_plan）' : '同参数比返回')),
  // 写：存总纲、分镜（存 + dry_run）、文档、记录 4 种
  R('workspace.save_outline', '整份存', [W, 'save_outline', {outline:{film:outline?.film, paragraphs:outline?.paragraphs}, why:'逐项验'}], [W, 'save_outline', {outline:{film:outline?.film, paragraphs:outline?.paragraphs}, why:'逐项验'}], '两份各存一版，比写出的总纲', ['docs/outline.json']),
  R('workspace.save_storyboard', 'dry_run', [W, 'save_storyboard', {dry_run:true, shots:['shot_008', 'shot_009'].map(id => sb.shots[id])}], [W, 'check_storyboard', {shots:['shot_008', 'shot_009'].map(id => sb.shots[id])}], '检查部分和老的 check_storyboard 比；另回本段的数'),
  R('workspace.save_storyboard', '存', [W, 'save_storyboard', {shots:['shot_008', 'shot_009'].map(id => sb.shots[id]), note:'逐项验'}], [W, 'save_storyboard', {shots:['shot_008', 'shot_009'].map(id => sb.shots[id]), note:'逐项验'}], '比写出的分镜', ['docs/storyboard.json']),
  R('workspace.save_doc', '存', [W, 'save_doc', {name:'逐项验', content:'甲乙丙'}], [W, 'save_doc', {name:'逐项验', content:'甲乙丙'}], '比写出的文档', ['docs/逐项验.md']),
  R('workspace.record', 'review', [W, 'record', {kind:'review', step:2, round:9, gaps:[{shot:'shot_001', caseShot:'s001', gap:'逐项验'}], outline_check:'对得上'}], [W, 'record_review', {step:2, round:9, gaps:[{shot:'shot_001', caseShot:'s001', gap:'逐项验'}], outline_check:'对得上'}], '比写出的自评记录', ['self-reviews.jsonl']),
  R('workspace.record', 'round', [W, 'record', {kind:'round', round_name:'9-逐项验', thinking:'甲', decisions:['乙'], next:'丙'}], [W, 'log_round', {round:'9-逐项验', thinking:'甲', decisions:['乙'], next:'丙'}], '比写出的每一轮', ['rounds.jsonl']),
  R('workspace.record', 'decision', [W, 'record', {kind:'decision', step:2, what:'甲', chosen:'乙', considered:['丙'], why:'丁'}], [W, 'log_decision', {step:2, what:'甲', chosen:'乙', considered:['丙'], why:'丁'}], '比写出的决定', ['decisions.jsonl']),
  R('workspace.record', 'case_study', [W, 'record', {kind:'case_study', case_id:caseId, paragraph:'p01', dimension:'@DIM', conclusion:'甲', basis:'乙', relation:'@REL'}], [W, 'record_case_study', {case_id:caseId, paragraph:'p01', dimension:'@DIM', conclusion:'甲', basis:'乙', relation:'@REL'}], '比写出的自拆记录', ['case-studies.jsonl']),
  // footage.find 4 种、footage.place 3 种
  ...[['groups', 'footage_groups', {}], ['list', 'list_footage', {limit:3}], ['search', 'search_footage', {query:'老师讲课', limit:5}], ['view', 'view_footage', {clip_id:vis3?.clipId || vis3?.name}]].map(([w, t, a]) => R('footage.find', w, ['footage', 'find', {what:w, ...a}], ['footage', t, a], '同参数比返回')),
  R('footage.place', 'clip', ['footage', 'place', {items:[{kind:'clip', shot_id:'shot_003', clip_id:vis3?.clipId || vis3?.name, start:vis3?.start || 0, fit:vis3?.fit, zoom:vis3?.zoom, why:'逐项验'}]}], ['footage', 'use_footage', {shot_id:'shot_003', clip_id:vis3?.clipId || vis3?.name, start:vis3?.start || 0, fit:vis3?.fit, zoom:vis3?.zoom, why:'逐项验'}], '照基准片 shot_003 的素材重落，比写出的画面', ['visuals/shot_003.json']),
  R('footage.place', 'color', ['footage', 'place', {items:[{kind:'color', shot_id:'shot_006', color:'#000000', why:'逐项验'}]}], ['footage', 'use_color', {shot_id:'shot_006', color:'#000000', why:'逐项验'}], '比写出的画面', ['visuals/shot_006.json']),
  R('footage.place', 'layers', ['footage', 'place', {items:[{kind:'layers', ...layerCall?.args}]}], ['footage', 'set_layers', layerCall?.args], '照基准片 shot_016 的换底重放，比写出的叠层', ['layers/shot_016.json']),
  // compare 8 种
  ...[['outline', 'compare_outline', {}], ['script', 'compare_script', {paragraph:1}], ['storyboard', 'compare_storyboard', {paragraph:1}], ['shot', 'compare_shot', {shot_id:'shot_001'}], ['visuals', 'compare_visuals', {paragraphs:[1]}],
    ['packaging', 'compare_packaging', {paragraph:1}], ['film', 'compare_film', {paragraph:1}]].map(([s, t, a]) => R('compare.compare', s, ['compare', 'compare', {step:s, ...a}], ['compare', t, a], '同参数比返回')),
  R('compare.compare', 'packaging_stats', ['compare', 'compare', {step:'packaging_stats'}], ['packaging', 'packaging_stats', {}], '同参数比返回（跨服务转到 packaging）'),
  // look 4 种
  ...[['shots', 'look_shots', {shot_ids:['shot_001']}], ['film', 'look_film', {times:[3]}], ['blind', 'blind_check', {shot_ids:['shot_001']}]].map(([s, t, a]) => R('look.look', s, ['look', 'look', {source:s, ...a}], ['look', t, a], '同参数比返回')),
  R('look.look', 'render', ['look', 'look', {source:'render', shot_ids:['shot_001']}], null, '走 3050 真实渲染 1 镜（免费），看返回截图'),
  // packaging.save 3 种、stickers
  R('packaging.save', 'film_style', ['packaging', 'save', {film_style:{font_kit:film?.fontKit || film?.font_kit || 'heavy-sans', why:'逐项验'}}], ['packaging', 'set_film_style', {font_kit:film?.fontKit || film?.font_kit || 'heavy-sans', why:'逐项验'}], '比写出的本片字体包', ['packaging-film.json']),
  R('packaging.save', 'shots', ['packaging', 'save', {shots:[pack18]}], ['packaging', 'set_packaging_batch', {shots:[pack18]}], '照基准片 shot_018（只有贴纸，不调模型判大字）重存，比写出的包装', ['packaging/shot_018.json']),
  R('packaging.save', 'no_text', ['packaging', 'save', {no_text:[{shot_id:'shot_007', why:'逐项验：照案例不上字'}]}], null, '看映射是不是照分镜补（表意权重=分镜 weight、参考镜头=分镜引的第一镜）'),
  R('packaging.stickers', '筛选', ['packaging', 'stickers', {emotion:'惊讶', limit:4}], ['packaging', 'preview_stickers', {emotion:'惊讶', limit:4}], '同参数比返回'),
  // 写手、切镜、合成
  R('shots.set_script', 'dry_run', ['shots', 'set_script', {dry_run:true, paragraphs:readJ(st(BASE, 'script.json'))?.paragraphs || []}], ['product', 'check_text', {text:(readJ(st(BASE, 'script.json'))?.paragraphs || []).join('\n')}], '资料外的数字和人名和老的 check_text 比'),
  R('shots.cut_shots', 'text / end', ['shots', 'cut_shots', {shots:shots.map(s => ({paragraph:s.paragraph, text:s.text}))}], ['shots', 'cut_shots', {shots:ends}], 'A 整条给 text、B 只给每镜结尾几个字，比切出的镜头', ['shots.json']),
  R('compose.build', 'dry_run', ['compose', 'build', {dry_run:true}], ['compose', 'check_ready', {}], '同参数比返回'),
  // 生成、配音、派子 Agent、等待：不真跑
  R('generate.generate', 'dry_run', ['generate', 'generate', {dry_run:true, items:[{kind:'video', shot_id:'shot_002', prompt:'甲', why:'乙'}]}], ['generate', 'estimate_generation', {shot_ids:['shot_002']}], '估价和老的 estimate_generation 比'),
  R('generate.generate', 'image + video', ['@stub', 'generate'], null, '替身：看图、视频各转到 generate_images、generate_videos，kind 去掉'),
  R('voice.synthesize', '转接', ['@same', 'voice', 'synthesize', 'synthesize_voiceover'], null, '家族名接到的是同一个老工具的 run（不真配音）'),
  R('subagents.start', '转接', ['@same', 'subagents', 'start', 'start_subagents'], null, '家族名接到的是同一个老工具的 run（不真派）'),
  R('subagents.wait', '没在跑的', ['subagents', 'wait', {timeout_sec:3}], null, '没有在跑的事时直接说'),
];
// case_study 的维度、关系取装配表里的第一个合法值
const {DIMENSIONS, RELATIONS} = await import('../tools/lib/case-studies.mjs');
const fix = v => JSON.parse(JSON.stringify(v).replaceAll('"@DIM"', JSON.stringify(Array.isArray(DIMENSIONS) ? DIMENSIONS[0] : Object.keys(DIMENSIONS)[0])).replaceAll('"@REL"', JSON.stringify(Array.isArray(RELATIONS) ? RELATIONS[0] : Object.keys(RELATIONS)[0])));
const casesFile = path.join(work, 'cases.json');
fs.writeFileSync(casesFile, JSON.stringify(fix(cases)));
const envFor = d => ({...process.env, AGENT_ENV_FILE:path.join(ROOT, 'environment.json'), AGENT_RUN_DIR:d, AGENT_FILM_DIR:d, AGENT_NAME:'导演', AGENT_CALLS_FILE:path.join(d, 'calls-sweep.jsonl')});
// 资料地图（A）：开工时整理的 5 份文件和老工具的返回比
// 3050 临时项目：只删这次编号的（项目目录和它自己的子运行；共用的生成图 3050 自己会留）；删完看目录真没了才算删掉
const sweepProjects = () => (fs.existsSync(projRoot) ? fs.readdirSync(projRoot).filter(n => ['a', 'b'].some(side => n.startsWith(`film-agent-famsweep${side}${tag}-p`))) : []);
async function dropSweepProjects() {
  const made = sweepProjects(), done = [], failed = [];
  for (const id of made) {
    try {
      const r = await fetch(`${S.api}/api/projects/${id}`, {method:'DELETE', headers:{'content-type':'application/json'}, body:JSON.stringify({confirmProjectId:id}), signal:AbortSignal.timeout(180_000)});
      const v = await r.json().catch(() => ({}));
      const gone = v.status === 'deleted' && !fs.existsSync(path.join(projRoot, id));
      (gone ? done : failed).push(gone ? id : `${id}（${r.status} ${v.error || v.status || ''}${v.status === 'deleted' ? '，但目录还在' : ''}）`);
    } catch (error) { failed.push(`${id}（${error.message}）`); }
  }
  const line = made.length ? `3050 临时项目：建了 ${made.length} 个，已删 ${done.length} 个${done.length ? `（${done.join('、')}）` : ''}${failed.length ? `；没删掉 ${failed.join('、')}，要手动删` : ''}` : '3050 临时项目：这次没建';
  console.log(line);
  return line;
}
spawnSync(process.execPath, [path.join(ROOT, 'runtime', 'data-map.mjs')], {env:envFor(A), encoding:'utf8'});
const res = {};
for (const [side, d] of [['A', A], ['B', B]]) {
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--worker', side, casesFile, path.join(work, `${side}.json`)], {cwd:ROOT, env:envFor(d), encoding:'utf8', timeout:1_200_000, maxBuffer:1 << 26});
  if (r.status !== 0) { console.error(`${side} 出错：${r.stderr.slice(-2000)}`); await dropSweepProjects(); fs.rmSync(work, {recursive:true, force:true}); process.exit(1); }
  res[side] = readJ(path.join(work, `${side}.json`), {});
}
// 抹平：两份副本的目录、临时文件、时间、毫秒数、带时间的编号
const norm = (t, d) => String(t ?? '').split(d).join('<run>').replace(/\/(private\/)?var\/folders\/[^\s"'）)]+/gu, '<tmp>').replace(/\/(private\/)?tmp\/[^\s"'）)]+/gu, '<tmp>')
  .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/gu, '<iso>').replace(/\b\d{13}\b/gu, '<ms>').replace(/-[a-z0-9]{8}(-\d+)?\b/gu, '-<id>').replace(/"用时秒": [\d.]+/gu, '"用时秒": <s>').replace(/\d+(\.\d+)? 秒（这次）/gu, '<s>');
const dropTime = v => (Array.isArray(v) ? v.map(dropTime) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !/^(at|savedAt|updatedAt|createdAt|time|ms)$/u.test(k)).map(([k, x]) => [k, dropTime(x)])) : v);
const fileOf = (d, rel) => { const f = st(d, rel); if (!fs.existsSync(f)) return null; const raw = fs.readFileSync(f, 'utf8'); const lines = raw.trim().split('\n');
  const parse = s => { try { return JSON.parse(s); } catch { return s; } }; return norm(JSON.stringify(dropTime(rel.endsWith('.jsonl') ? parse(lines.at(-1)) : parse(raw))), d); };
const rows = [];
for (const c of cases) {
  const a = res.A[c.id], b = res.B[c.id];
  let ok, note = '';
  if (a?.error && b?.error && /只能是/u.test(a.error) && /没有 /u.test(b.error)) { ok = true; note = `按设计这次不挂给导演（老工具也没挂）：${a.error.slice(0, 80)}`; }
  else if (a?.error) { ok = false; note = `家族出错：${a.error.slice(0, 160)}`; }
  else if (c.old && b?.error) { ok = false; note = `老工具出错：${b.error.slice(0, 160)}`; }
  else if (c.sub === 'dry_run' && c.fam === 'workspace.save_storyboard') { const ta = JSON.parse(a.text); ok = norm(JSON.stringify(ta.检查), A) === norm(b.text.startsWith('{') || b.text.startsWith('[') ? JSON.stringify(JSON.parse(b.text)) : JSON.stringify(b.text), B); note = ok ? `检查一样；另回 ${ta.这几段的数?.length || 0} 段的数` : `检查不一样：${String(a.text).slice(0, 120)} ｜ ${String(b.text).slice(0, 120)}`; }
  else if (c.fam === 'shots.set_script') { const ta = JSON.parse(a.text), tb = JSON.parse(b.text); ok = JSON.stringify([ta.资料外的数字, ta.资料外的人名]) === JSON.stringify([tb.资料外的数字, tb.资料外的人名]); note = ok ? `资料外的数字 ${ta.资料外的数字.length}、人名 ${ta.资料外的人名.length}，和老工具一样；另回每段字数和目标区间` : `不一样：${JSON.stringify([ta.资料外的数字, ta.资料外的人名])} ｜ ${JSON.stringify([tb.资料外的数字, tb.资料外的人名])}`; }
  else if (c.fam === 'packaging.save' && c.sub === 'no_text') { const p = readJ(st(A, 'packaging', 'shot_007.json'))?.input, row = sb.shots.shot_007; const ref = String(row?.caseShot || '').split(/[,，、\s]+/u)[0];
    ok = Boolean(p) && p.mapping?.auto === true && p.mapping?.case_shot === ref && p.mapping?.visual_role === ({visual:'visual', shared:'shared', packaging:'packaging'}[row?.plan?.weight] || 'visual'); note = p ? `映射：${JSON.stringify(p.mapping)}` : `没存上：${String(a.text).slice(0, 200)}`; }
  else if (c.fam === 'generate.generate' && c.sub === 'image + video') { const seen = JSON.parse(a.text); ok = seen.generate_images?.items?.[0]?.shot_id === 'shot_001' && !('kind' in (seen.generate_images?.items?.[0] || {})) && seen.generate_videos?.items?.[0]?.shot_id === 'shot_002' && !('kind' in (seen.generate_videos?.items?.[0] || {})); note = `${a.logAs}；${a.text.slice(0, 160)}`; }
  else if (!c.old) { ok = Boolean(a) && !a.error && (c.sub === 'render' ? a.images > 0 : a.text.length > 0) && !/不是同一个/u.test(a.text); note = `${String(a?.text || '').replace(/\s+/gu, ' ').slice(0, 140)}${a?.images ? `（${a.images} 张图）` : ''}`; }
  else {
    // 家族把几次调用的结果合成一个返回（footage.place、packaging.save），每段前面多一行“## …”标题，比的时候去掉
    const unhead = t => (['footage.place', 'packaging.save'].includes(c.fam) ? String(t).replace(/^## [^\n]*\n/gmu, '') : t);
    const same = norm(unhead(a.text), A) === norm(b.text, B) && a.images === b.images;
    const filesSame = c.files.every(f => fileOf(A, f) === fileOf(B, f));
    ok = same && filesSame && a.text.length > 0;
    const empty = /^\[\]$|^\{\}$/u.test(a.text.trim());
    note = `${same ? '返回一样' : '返回不一样'}${c.files.length ? `，写出的文件${filesSame ? '一样' : '不一样'}` : ''}；${a.text.length} 字${a.images ? `、${a.images} 张图` : ''}${empty ? '（空）' : ''}`;
    if (!same) { const x = norm(unhead(a.text), A), y = norm(b.text, B), i = [...x].findIndex((ch, k) => ch !== y[k]); note += `，第 ${i} 个字起：${x.slice(Math.max(0, i - 30), i + 60)} ｜ ${y.slice(Math.max(0, i - 30), i + 60)}`; }
    if (!filesSame) note += `：${c.files.filter(f => fileOf(A, f) !== fileOf(B, f)).join('、')}`;
  }
  rows.push({...c, ok, note});
}
// 资料地图 5 份：文件内容 = 老工具的返回
for (const [file, service, tool] of [['产品资料.md', 'product', 'get_brief'], ['表现手段.md', 'means', 'list_means'], ['包装说明.md', 'packaging', 'packaging_guide'], ['配音音色.md', 'voice', 'voice_options'], ['子Agent.md', 'subagents', 'list_subagents']]) {
  const r = spawnSync(process.execPath, ['scripts/mcp-call.mjs', `tools/${service}.mjs`, tool, '{}'], {cwd:ROOT, env:envFor(B), encoding:'utf8', timeout:120_000});
  const body = fs.existsSync(path.join(A, '资料', file)) ? fs.readFileSync(path.join(A, '资料', file), 'utf8').replace(/^# .*\n\n/u, '').trim() : null;
  const ok = body != null && norm(body, A) === norm(r.stdout.trim(), B);
  rows.push({fam:'资料地图（读文件）', sub:file.replace('.md', ''), how:`资料/${file} 和老的 ${service}.${tool} 返回比`, ok, note:ok ? `一样，${body.length} 字` : `不一样或没生成`});
}
const cleanup = await dropSweepProjects();
const md = ['# v3.0 家族工具逐项验', '', `基准运行：\`${path.basename(BASE)}\`（克隆两份跑，原目录不动）。生成时间 ${new Date().toISOString()}。`, '',
  '| 家族 | 细分 | 怎么验 | 结果 |', '|---|---|---|---|', ...rows.map(r => `| ${r.fam} | ${r.sub} | ${r.how} | ${r.ok ? '✅' : '❌'} ${String(r.note).replace(/\|/gu, '｜').replace(/\n/gu, ' ')} |`), '',
  `合计 ${rows.length} 项：通过 ${rows.filter(r => r.ok).length}，不通过 ${rows.filter(r => !r.ok).length}。`, '', cleanup].join('\n');
fs.mkdirSync(path.dirname(OUT), {recursive:true});
fs.writeFileSync(OUT, `${md}\n`);
console.log(md.split('\n').at(-3));
for (const r of rows.filter(x => !x.ok)) console.log(`❌ ${r.fam} ${r.sub}：${r.note}`);
fs.rmSync(work, {recursive:true, force:true});
