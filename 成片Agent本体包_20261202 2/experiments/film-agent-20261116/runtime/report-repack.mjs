// 测试二报告（短 md，不打分）：四条片子新旧包装逐段对照——大字覆盖口播（3050 measureKeyText 同一量法）、大字选了哪些词、贴纸和音效在哪几镜；
// 同一时刻新旧对比截图；每条的包装策略、每一轮的思路、审片和改动、Agent 说缺什么。
//   node runtime/report-repack.mjs <批次目录名>
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const batchDir = path.join(root, 'runs', process.argv[2] || '');
if (!process.argv[2] || !fs.existsSync(batchDir)) { console.error('用法：node runtime/report-repack.mjs <批次目录名>'); process.exit(2); }
const env = JSON.parse(fs.readFileSync(path.join(root, 'environment.json'), 'utf8')), studioRoot = path.resolve(root, env.studio.root);
const readJson = (f, d = null) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const readLines = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []);
const cell = v => String(v ?? '').replace(/\s+/gu, ' ').replace(/\|/gu, '／').trim();
const pct = n => `${Math.round(n * 100)}%`;
const {measureKeyText} = await import(pathToFileURL(path.join(studioRoot, 'pipeline-studio/lib/case-packaging.mjs')).href);
const catalog = readJson(path.join(studioRoot, 'atom-library/compiled-catalog.v1.json'));
const stickerEmotion = id => catalog.stickers.find(s => s.id === id)?.emotion || '';

/** 一版包装的逐段统计：shots = [{id, paragraph, text, startFrame}], elementsOf(id) → 这镜的大字和贴纸。 */
function stats(shots, elementsOf) {
  const rows = {};
  for (const s of shots) {
    const els = elementsOf(s.id), texts = els.filter(e => e.type === 'text'), stickers = els.filter(e => e.type === 'sticker');
    const r = rows[s.paragraph] ||= {段:s.paragraph, 镜头:0, 有字镜头:0, 处:0, 口播字:0, 盖:0, 词:[], 贴纸:[], 音效:[]};
    const c = measureKeyText(s.text, texts.map(e => e.text));
    r.镜头 += 1; r.有字镜头 += texts.length ? 1 : 0; r.处 += texts.length; r.口播字 += c.spokenChars; r.盖 += c.matchedChars;
    r.词.push(...texts.map(e => e.text));
    r.贴纸.push(...stickers.map(e => `${s.id}${stickerEmotion(e.stickerId) ? `（${stickerEmotion(e.stickerId)}）` : ''}`));
    r.音效.push(...els.filter(e => e.soundEffectId).map(e => `${s.id}${e.type === 'sticker' ? ' 贴纸' : ` 「${e.text}」`}`));
  }
  const list = Object.values(rows), all = list.reduce((a, r) => ({字:a.字 + r.口播字, 盖:a.盖 + r.盖}), {字:0, 盖:0});
  return {rows:list, coverage:all.字 ? all.盖 / all.字 : 0, texts:list.reduce((a, r) => a + r.处, 0), stickers:list.reduce((a, r) => a + r.贴纸.length, 0), sounds:list.reduce((a, r) => a + r.音效.length, 0)};
}
const frame = (file, t, out) => { spawnSync('ffmpeg', ['-y', '-v', 'error', '-ss', t.toFixed(3), '-i', file, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', out]); return out; };

const md = [`# 测试二：按新逻辑重做包装（${path.basename(batchDir)}）`, '', '画面和配音沿用原片，只重做大字、贴纸、音效。每条先复制成新的 3050 项目（原项目、原成片不动），本地原生渲染，不花钱。覆盖率 = 被大字照抄的口播字 / 口播字（3050 measureKeyText，新旧同一量法）；案例全片约 27%，各段 6%–59%。', ''];
const summary = ['| 片子 | 旧：覆盖率 / 大字处 / 贴纸 / 有声 | 新：覆盖率 / 大字处 / 贴纸 / 有声 | 新成片 |', '|---|---|---|---|'], details = [];
const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1].split(',') : null; // 只写哪几条（如 repack-spine-v3b）
for (const name of fs.readdirSync(batchDir).filter(f => fs.existsSync(path.join(batchDir, f, 'state', 'film-info.json')) && (!only || only.includes(f))).sort()) {
  const dir = path.join(batchDir, name), st = n => path.join(dir, 'state', n), info = readJson(st('film-info.json')), task = readJson(path.join(dir, 'task.json'))?.task || {};
  const shots = readJson(st('shots.json')).shots;
  const oldMerged = readJson(path.join(studioRoot, 'multi-shot-projects', info.sourceProject, 'runtime', 'authoring.multi-shot.v1.json'));
  const oldEls = id => oldMerged.contentShots.find(c => c.shotId === id)?.authoring.elements || [];
  const film = readJson(st('film.json'), {versions:[]}), latest = film.versions.at(-1);
  const newMerged = latest ? readJson(path.join(studioRoot, 'multi-shot-projects', info.project, 'runtime', 'authoring.multi-shot.v1.json')) : null;
  const newEls = id => newMerged?.contentShots.find(c => c.shotId === id)?.authoring.elements || readJson(st(`packaging/${id}.json`))?.resolved?.elements || [];
  const o = stats(shots, oldEls), n = stats(shots, newEls);
  summary.push(`| ${info.film} | ${pct(o.coverage)} / ${o.texts} / ${o.stickers} / ${o.sounds} | ${pct(n.coverage)} / ${n.texts} / ${n.stickers} / ${n.sounds} | ${latest ? `\`${path.relative(path.join(root, '..', '..'), latest.file)}\`（${latest.version}，3050 项目 \`${info.project}\`）` : '没出片'} |`);
  details.push(`## ${info.film}`, '', `原项目 \`${info.sourceProject}\`、原成片 \`${task.film?.file}\` 不动；新项目 \`${info.project}\`。`, '');
  details.push('| 段 | 旧覆盖率 | 新覆盖率 | 旧大字 | 新大字 | 旧贴纸 | 新贴纸 | 新的有声位置 |', '|---|---|---|---|---|---|---|---|');
  for (const r of n.rows) { const or = o.rows.find(x => x.段 === r.段) || {词:[], 贴纸:[], 盖:0, 口播字:1};
    details.push(`| ${r.段} | ${pct(or.盖 / or.口播字)} | ${pct(r.口播字 ? r.盖 / r.口播字 : 0)} | ${cell(or.词.join('、'))} | ${cell(r.词.join('、')) || '—'} | ${cell(or.贴纸.join('、')) || '—'} | ${cell(r.贴纸.join('、')) || '—'} | ${cell(r.音效.join('、')) || '—'} |`); }
  details.push('');
  // 同一时刻新旧对比：挑新包装里有字的镜头，均匀取 4 个
  if (latest && fs.existsSync(latest.file)) {
    const withText = shots.filter(s => newEls(s.id).some(e => e.type === 'text'));
    const picks = [0, 1, 2, 3].map(i => withText[Math.floor(i * withText.length / 4)]).filter(Boolean);
    const imgDir = path.join(batchDir, '报告图'); fs.mkdirSync(imgDir, {recursive:true});
    for (const s of [...new Set(picks)]) {
      const t = (s.startFrame + s.endFrame) / 2 / 30, a = frame(path.resolve(root, task.film.file), t, path.join(imgDir, `${name}-${s.id}-old.jpg`)), b = frame(latest.file, t, path.join(imgDir, `${name}-${s.id}-new.jpg`));
      const both = path.join(imgDir, `${name}-${s.id}.jpg`);
      spawnSync('ffmpeg', ['-y', '-v', 'error', '-i', a, '-i', b, '-filter_complex', 'hstack=inputs=2', '-q:v', '4', both]);
      details.push(`**${s.id}**（${t.toFixed(1)} 秒「${cell(s.text)}」）左旧右新`, '', `![${s.id}](${path.relative(batchDir, both)})`, '');
    }
  }
  const results = [dir, ...fs.readdirSync(dir).filter(f => f.startsWith('session-')).sort().map(f => path.join(dir, f))].map(d => readJson(path.join(d, 'result.json'))).filter(Boolean);
  const final = [...results].reverse().find(r => r.result)?.result || null, rounds = readLines(st('rounds.jsonl'));
  const strategy = fs.existsSync(st('docs/packaging-strategy.md')) ? fs.readFileSync(st('docs/packaging-strategy.md'), 'utf8') : final?.packagingStrategy || '（没存）';
  details.push('<details><summary>包装策略、每一轮、审片、缺什么</summary>', '', '**包装策略**（全文在 `' + path.relative(batchDir, st('docs/packaging-strategy.md')) + '`）', '', cell(strategy).slice(0, 600) + (strategy.length > 600 ? '…' : ''), '', '**每一轮**', '', ...rounds.flatMap(r => [`- ${r.round}：${cell(r.thinking)}`]), '',
    '**审片和改动**', '', ...(final?.review || []).flatMap(r => [`- ${r.round}：意见 ${r.opinions.length} 条；改了 ${cell(r.changed.join('；'))}；没改 ${cell(r.notChanged.join('；'))}`]), '',
    '**Agent 说缺什么**', '', ...(final?.notes || []).map(x => `- ${cell(x)}`), '', '</details>', '');
}
md.push(...summary, '', '## 要点（读完后补写）', '', '（待补）', '', ...details);
const out = path.join(batchDir, '测试二报告.md');
fs.writeFileSync(out, md.join('\n') + '\n');
console.log(out);
