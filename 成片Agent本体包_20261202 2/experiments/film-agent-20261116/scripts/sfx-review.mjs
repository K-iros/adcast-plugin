// 案例音效标注，写进案例库（case-library/<案例>/sfx-annotations.json），case_facts、case_packaging 用它。
//   node scripts/sfx-review.mjs auto <案例>                  默认做法（用户 11/18 定）：代码保守判定直接入库，不用人确认；判不准的一律当不是音效
//   node scripts/sfx-review.mjs build <案例>                 想人工复核时出确认页 case-library/<案例>/sfx-review/index.html（候选、前后 1 秒的声音、截图）
//   node scripts/sfx-review.mjs import <案例> <导出的.json>   人在确认页勾完导出的，写进案例库（覆盖自动判定的那份）
// 候选由 tools/lib/sfx_candidates.py 出（纯代码）。
// 自动判定的门槛（宁少勿多）：只收代码判成“音效”的（拿不准、配乐都不收）；其中对上音效库编号的收；对不上编号的，
//   要同一时刻有大字、贴纸、换镜或画面大动作，而且变响 ≥ AUTO_RISE_DB 才收。10 dB 来自 30 个音效插进干净配乐的测试：
//   插入的候选留下 28/38，不是插入的从 180 处剩 21 处（其中 19 处本来就判成配乐）。
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {ROOT, env, readJson, writeJson, resolveFromRoot} from '../tools/lib/env.mjs';
import {sfxCandidates, sfxLibrary, SFX_CATEGORIES, FOLLOWS} from '../tools/lib/sfx-review.mjs';

const AUTO_RISE_DB = 10;
const AUTO_SOURCE = '代码自动判定（未人工确认，用户 11/18 定保守收）';
const [cmd, caseId, file] = process.argv.slice(2);
const entry = caseId && env().cases?.[caseId];
if (!['auto', 'build', 'import'].includes(cmd) || !entry) { console.log('用法：node scripts/sfx-review.mjs auto <案例> | build <案例> | import <案例> <导出的.json>'); process.exit(2); }
const caseDir = resolveFromRoot(entry.dir), libDir = path.join(ROOT, 'case-library', caseId), outDir = path.join(libDir, 'sfx-review');
const ffmpeg = args => { const r = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args]); if (r.status !== 0) throw new Error(String(r.stderr).slice(0, 300)); };
const mmss = t => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

/** 画面上的事件：大字组出现、贴纸出现、换镜（都是秒）；段落范围。 */
function caseEvents() {
  const v = readJson(path.join(caseDir, 'case.json')), tl = readJson(path.join(caseDir, 'timing', 'keytext-timeline.json')) || {};
  const cuts = entry.visualCuts ? (readJson(resolveFromRoot(entry.visualCuts))?.cuts || []).map(c => c.seconds) : v.shots.map(s => s.start);
  const paras = (v.caseCard?.paragraphs || []).map(p => { const shots = v.shots.filter(s => s.paragraph === p.id); return {id:p.id, role:p.role, start:shots[0]?.start ?? 0, end:shots.at(-1)?.end ?? 0}; });
  return {v, events:{texts:(tl.groups || []).map(g => g.start), stickers:(tl.stickers || []).map(s => s.start), cuts}, paras,
    labels:{texts:(tl.groups || []).map(g => ({t:g.start, text:g.text})), stickers:(tl.stickers || []).map(s => ({t:s.start, text:s.what}))}};
}

function build() {
  const {v, events, paras, labels} = caseEvents();
  const music = path.join(caseDir, 'audio', 'music.wav'), vocals = path.join(caseDir, 'audio', 'vocals.wav'), source = resolveFromRoot(entry.source);
  const library = sfxLibrary();
  console.log(`找候选：伴奏 ${path.relative(ROOT, music)}，音效库 ${library.length} 个声音`);
  const r = sfxCandidates({music, vocals:fs.existsSync(vocals) ? vocals : null, bpm:v.audio?.bgm?.bpm || null, events, framesDir:entry.frames10fps ? resolveFromRoot(entry.frames10fps) : null, library});
  fs.rmSync(outDir, {recursive:true, force:true});
  for (const d of ['clips', 'frames', 'library']) fs.mkdirSync(path.join(outDir, d), {recursive:true});
  const near = (list, t) => list.filter(x => Math.abs(x.t - t) <= 0.15).map(x => x.text).join('、');
  const usedLib = new Map();
  const rows = r.候选.map((c, i) => {
    const n = String(i + 1).padStart(3, '0'), a = Math.max(0, c.秒 - 1);
    ffmpeg(['-ss', String(a), '-t', '2', '-i', source, '-vn', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '64k', path.join(outDir, 'clips', `${n}-原片.mp3`)]);
    ffmpeg(['-ss', String(a), '-t', '2', '-i', music, '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '64k', path.join(outDir, 'clips', `${n}-伴奏.mp3`)]);
    for (const [tag, dt] of [['前', -0.3], ['后', 0.25]]) ffmpeg(['-ss', String(Math.max(0, c.秒 + dt)), '-i', source, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '5', path.join(outDir, 'frames', `${n}-${tag}.jpg`)]);
    for (const m of c.最像的三个 || []) { const item = library.find(x => x.id === m.id); if (item && !usedLib.has(item.id)) usedLib.set(item.id, item); }
    const para = paras.find((p, k) => c.秒 >= p.start && (c.秒 < p.end || k === paras.length - 1));
    return {n, ...c, 段:para?.id || '', 段作用:para?.role || '', 那时的大字:near(labels.texts, c.秒), 那时的贴纸:near(labels.stickers, c.秒)};
  });
  for (const item of usedLib.values()) ffmpeg(['-i', item.file, '-t', '3', '-ac', '1', '-c:a', 'libmp3lame', '-b:a', '64k', path.join(outDir, 'library', `${item.id}.mp3`)]);
  const data = {caseId, title:v.title || caseId, duration:v.duration, builtAt:new Date().toISOString(), 方法:r.方法, 节拍:r.节拍, categories:SFX_CATEGORIES, follows:FOLLOWS,
    library:[...usedLib.values()].map(x => ({id:x.id, label:x.label})), allLibrary:library.map(x => ({id:x.id, label:x.label})), rows};
  writeJson(path.join(outDir, 'candidates.json'), data);
  fs.writeFileSync(path.join(outDir, 'index.html'), page(data));
  const count = k => rows.filter(x => x.代码判断 === k).length;
  console.log(`候选 ${rows.length} 处：代码判音效 ${count('音效')}、拿不准 ${count('拿不准')}、判配乐 ${count('配乐')}；对上库里编号 ${rows.filter(x => x.对上的音效).length}`);
  console.log(`确认页：${path.join(outDir, 'index.html')}`);
}

function page(data) {
  const json = JSON.stringify(data).replace(/</gu, '\\u003c');
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>案例音效确认</title>
<style>
:root{--bg:#f6f5f2;--card:#fff;--ink:#1f1f1f;--muted:#6b6b6b;--line:#e4e1da;--accent:#c2410c;--yes:#15803d;--no:#9ca3af;--chip:#f1efe9}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 -apple-system,"PingFang SC","Helvetica Neue",sans-serif}
header{position:sticky;top:0;z-index:5;background:var(--card);border-bottom:1px solid var(--line);padding:12px 20px;display:flex;gap:16px;align-items:center;flex-wrap:wrap}
h1{font-size:17px;margin:0}header .stat{color:var(--muted)}header .grow{flex:1}
button{font:inherit;border:1px solid var(--line);background:var(--card);border-radius:6px;padding:5px 12px;cursor:pointer}button.primary{background:var(--ink);color:#fff;border-color:var(--ink)}
.filters button.on{background:var(--chip);border-color:var(--ink)}
main{padding:16px 20px 80px;max-width:1500px;margin:0 auto}.note{color:var(--muted);margin:0 0 12px}
.row{display:grid;grid-template-columns:70px 330px 250px 1fr 320px;gap:14px;align-items:start;background:var(--card);border:1px solid var(--line);border-left:4px solid var(--line);border-radius:8px;padding:10px 12px;margin-bottom:8px}
.row.yes{border-left-color:var(--yes)}.row.no{border-left-color:var(--no);opacity:.72}.row.changed{box-shadow:0 0 0 2px #fde68a inset}
.t{font-weight:600;font-size:15px}.t small{display:block;color:var(--muted);font-weight:400;font-size:12px}
.shots{display:flex;gap:6px}.shots figure{margin:0}.shots img{width:160px;border-radius:4px;display:block}.shots figcaption{font-size:11px;color:var(--muted)}
.audio audio{width:100%;height:30px}.audio label{font-size:12px;color:var(--muted)}
.code{font-size:13px}.code .k{color:var(--muted)}.tag{display:inline-block;border-radius:4px;padding:0 6px;font-size:12px;background:var(--chip);margin:0 4px 2px 0}.tag.sfx{background:#ffedd5;color:var(--accent)}.tag.music{background:#e5e7eb}.tag.unsure{background:#fef3c7;color:#92400e}
.decide .yn{display:flex;gap:6px;margin-bottom:6px}.decide .yn button.on.y{background:var(--yes);color:#fff;border-color:var(--yes)}.decide .yn button.on.n{background:#6b7280;color:#fff;border-color:#6b7280}
.decide .fl{display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px}.decide .fl label{font-size:12px;background:var(--chip);border-radius:4px;padding:1px 6px;cursor:pointer}
.decide select,.decide input[type=text]{width:100%;font:inherit;font-size:13px;padding:3px 6px;border:1px solid var(--line);border-radius:5px;margin-bottom:4px}
.add{background:var(--card);border:1px dashed var(--line);border-radius:8px;padding:12px;margin:16px 0;display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.add input{font:inherit;padding:4px 8px;border:1px solid var(--line);border-radius:5px}
@media (max-width:1100px){.row{grid-template-columns:1fr}.shots img{width:140px}}
</style></head><body>
<header><h1>案例音效确认 · <span id="title"></span></h1><span class="stat" id="stat"></span><span class="grow"></span>
<span class="filters"><button data-f="all">全部</button><button data-f="sfx" class="on">代码判音效和拿不准</button><button data-f="music">代码判配乐</button><button data-f="todo">还没确认的</button></span>
<button class="primary" id="export">导出 JSON</button></header>
<main><p class="note">每行是代码找到的一处候选：左边是前后两张截图，中间可以听前后 1 秒（原片 = 带人声的原声，伴奏 = 去掉人声后的）。“是 / 不是”按代码判断预填了（判音效和拿不准的预填“是”，判配乐的预填“不是”），只改不对的，拿不准的（黄标）请重点听；跟着什么出来、是什么声音也按代码预填，可改。默认只看代码判音效和拿不准的，判成配乐的在上面切过去抽查。漏掉的在页尾按秒数加。改动自动存在这个浏览器里，做完点“导出 JSON”。</p>
<div id="list"></div>
<div class="add"><b>漏掉的音效</b> 第 <input id="addT" type="number" step="0.1" min="0" style="width:90px"> 秒 <button id="addBtn">加一处</button><span class="stat">加完在列表里改类型和跟着什么</span></div>
</main>
<script>
const DATA=${json};
const KEY='sfx-review-'+DATA.caseId+'-'+DATA.builtAt;
let state={};try{state=JSON.parse(localStorage.getItem(KEY)||'{}')}catch{}
const save=()=>{try{localStorage.setItem(KEY,JSON.stringify(state))}catch{}};
const mmss=t=>Math.floor(t/60)+':'+(t%60).toFixed(1).padStart(4,'0');
document.getElementById('title').textContent=DATA.title+'（'+DATA.caseId+'）';
const libOpts=DATA.allLibrary;
function init(r){return {是:r.代码判断!=='配乐',跟着:r.跟着.slice(),声音:r.对上的音效?('id:'+r.对上的音效.id):('类:'+r.类别),备注:''}}
function cur(r){return state[r.n]||init(r)}
function changed(r){const a=cur(r),b=init(r);return a.是!==b.是||a.声音!==b.声音||a.跟着.join()!==b.跟着.join()||!!a.备注}
let filter='sfx';
function soundSelect(r,c){const opts=[];
  for(const m of (r.最像的三个||[]))opts.push(['id:'+m.id,'库里：'+m.名字+'（相似 '+m.相似度+'）']);
  for(const k of DATA.categories)opts.push(['类:'+k,'类别：'+k]);
  opts.push(['其他库','库里别的（下面选）']);
  const v=c.声音.startsWith('id:')&&!opts.some(o=>o[0]===c.声音)?'其他库':c.声音;
  let h='<select data-k="声音">'+opts.map(o=>'<option value="'+o[0]+'"'+(o[0]===v?' selected':'')+'>'+o[1]+'</option>').join('')+'</select>';
  if(v==='其他库')h+='<select data-k="库">'+libOpts.map(o=>'<option value="id:'+o.id+'"'+('id:'+o.id===c.声音?' selected':'')+'>'+o.label+'</option>').join('')+'</select>';
  return h}
function rowHtml(r){const c=cur(r);
  const top=r.对上的音效?'<span class="tag sfx">对上：'+r.对上的音效.名字+'（'+r.对上的音效.相似度+'）</span> <audio controls preload="none" src="library/'+r.对上的音效.id+'.mp3" style="height:24px;width:160px;vertical-align:middle"></audio>':'';
  return '<div class="row '+(c.是?'yes':'no')+(changed(r)?' changed':'')+'" data-n="'+r.n+'">'+
  '<div class="t">'+mmss(r.秒)+'<small>#'+r.n+' · '+(r.段||'')+'</small><small>'+(r.段作用||'')+'</small></div>'+
  (r.手动?'<div></div>':'<div class="shots"><figure><img loading="lazy" src="frames/'+r.n+'-前.jpg"><figcaption>前 0.3 秒</figcaption></figure><figure><img loading="lazy" src="frames/'+r.n+'-后.jpg"><figcaption>后 0.25 秒</figcaption></figure></div>')+
  (r.手动?'<div class="audio">手动加的，没有剪声音</div>':'<div class="audio"><label>原片</label><audio controls preload="none" src="clips/'+r.n+'-原片.mp3"></audio><label>伴奏</label><audio controls preload="none" src="clips/'+r.n+'-伴奏.mp3"></audio></div>')+
  '<div class="code"><span class="tag '+({音效:'sfx',配乐:'music',拿不准:'unsure'}[r.代码判断]||'sfx')+'">代码判：'+r.代码判断+'</span><span class="tag">把握 '+r.把握+'</span>'+(r.音轨==='人声'?'<span class="tag">在人声音轨里找到</span>':'')+'<br>'+
  (r.手动?'':'<span class="k">变响</span> '+r.变响dB+' dB · <span class="k">拍点上</span> '+(r.在拍点上?'是':'否')+' · <span class="k">和前后小节像</span> '+r.和前后小节的相似度+' · <span class="k">形状</span> '+r.类别+'<br>')+
  (r.那时的大字?'<span class="k">那时的大字</span> '+r.那时的大字+'<br>':'')+(r.那时的贴纸?'<span class="k">那时的贴纸</span> '+r.那时的贴纸+'<br>':'')+top+'</div>'+
  '<div class="decide"><div class="yn"><button class="y'+(c.是?' on':'')+'" data-yn="1">是音效</button><button class="n'+(!c.是?' on':'')+'" data-yn="0">不是</button></div>'+
  '<div class="fl">跟着：'+DATA.follows.map(f=>'<label><input type="checkbox" data-f="'+f+'"'+(c.跟着.includes(f)?' checked':'')+'> '+f+'</label>').join('')+'</div>'+
  soundSelect(r,c)+'<input type="text" data-k="备注" placeholder="备注（可空）" value="'+(c.备注||'').replace(/"/g,'&quot;')+'"></div></div>'}
function visible(r){const c=cur(r);if(filter==='all')return true;if(filter==='sfx')return r.代码判断!=='配乐'||r.手动;if(filter==='music')return r.代码判断==='配乐';if(filter==='todo')return !state[r.n];return true}
function render(){const list=document.getElementById('list');list.innerHTML=DATA.rows.filter(visible).map(rowHtml).join('');stat()}
function stat(){const yes=DATA.rows.filter(r=>cur(r).是).length,ed=DATA.rows.filter(changed).length;document.getElementById('stat').textContent='候选 '+DATA.rows.length+' 处 · 现在算音效 '+yes+' 处 · 改过 '+ed+' 处'}
function upd(n,fn){const r=DATA.rows.find(x=>x.n===n);const c=JSON.parse(JSON.stringify(cur(r)));fn(c);state[n]=c;save();const el=document.querySelector('.row[data-n="'+n+'"]');if(el)el.outerHTML=rowHtml(r);stat()}
document.getElementById('list').addEventListener('click',e=>{const b=e.target.closest('button[data-yn]');if(!b)return;const n=b.closest('.row').dataset.n;upd(n,c=>{c.是=b.dataset.yn==='1'})});
document.getElementById('list').addEventListener('change',e=>{const row=e.target.closest('.row');if(!row)return;const n=row.dataset.n;
  if(e.target.dataset.f)upd(n,c=>{const f=e.target.dataset.f;c.跟着=c.跟着.filter(x=>x!==f);if(e.target.checked){c.跟着.push(f);if(f!=='都不是')c.跟着=c.跟着.filter(x=>x!=='都不是');else c.跟着=['都不是']}if(!c.跟着.length)c.跟着=['都不是']});
  else if(e.target.dataset.k==='声音')upd(n,c=>{c.声音=e.target.value==='其他库'?'id:'+libOpts[0].id:e.target.value});
  else if(e.target.dataset.k==='库')upd(n,c=>{c.声音=e.target.value});
  else if(e.target.dataset.k==='备注'){const r=DATA.rows.find(x=>x.n===n);const c=JSON.parse(JSON.stringify(cur(r)));c.备注=e.target.value;state[n]=c;save();stat()}});
document.querySelectorAll('.filters button').forEach(b=>b.onclick=()=>{filter=b.dataset.f;document.querySelectorAll('.filters button').forEach(x=>x.classList.toggle('on',x===b));render()});
document.getElementById('addBtn').onclick=()=>{const t=Number(document.getElementById('addT').value);if(!(t>=0&&t<=DATA.duration))return alert('秒数不对');
  const n='m'+String(DATA.rows.filter(r=>r.手动).length+1).padStart(2,'0');const r={n,秒:t,手动:true,代码判断:'音效',把握:1,跟着:['都不是'],类别:'其他',最像的三个:[],对上的音效:null,段:'',段作用:'人工补的'};
  DATA.rows.push(r);DATA.rows.sort((a,b)=>a.秒-b.秒);state[n]={是:true,跟着:['都不是'],声音:'类:其他',备注:'',手动:{秒:t}};save();render()};
for(const [n,c] of Object.entries(state))if(c.手动&&!DATA.rows.some(r=>r.n===n)){DATA.rows.push({n,秒:c.手动.秒,手动:true,代码判断:'音效',把握:1,跟着:['都不是'],类别:'其他',最像的三个:[],对上的音效:null,段:'',段作用:'人工补的'})}
DATA.rows.sort((a,b)=>a.秒-b.秒);
document.getElementById('export').onclick=()=>{const out={caseId:DATA.caseId,builtAt:DATA.builtAt,exportedAt:new Date().toISOString(),rows:DATA.rows.map(r=>{const c=cur(r);return {n:r.n,秒:r.秒,手动:!!r.手动,代码判断:r.代码判断,代码把握:r.把握,是:c.是,跟着:c.跟着,声音:c.声音,备注:c.备注||'',改过:changed(r)||!!r.手动}})};
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([JSON.stringify(out,null,1)],{type:'application/json'}));a.download='sfx-review-'+DATA.caseId+'.json';a.click()};
render();
</script></body></html>`;
}

/** 代码保守判定直接入库：不出确认页、不剪声音。 */
function auto() {
  const {v, events, paras} = caseEvents();
  const music = path.join(caseDir, 'audio', 'music.wav'), vocals = path.join(caseDir, 'audio', 'vocals.wav');
  const r = sfxCandidates({music, vocals:fs.existsSync(vocals) ? vocals : null, bpm:v.audio?.bgm?.bpm || null, events, framesDir:entry.frames10fps ? resolveFromRoot(entry.frames10fps) : null});
  const paraOf = t => paras.find((p, k) => t >= p.start && (t < p.end || k === paras.length - 1));
  const kept = r.候选.filter(c => c.代码判断 === '音效' && (c.对上的音效 || ((c.跟着 || []).some(f => f !== '都不是') && c.变响dB >= AUTO_RISE_DB)));
  const items = kept.map(c => ({秒:c.秒, 段:paraOf(c.秒)?.id || null, 跟着:c.跟着, 声音:c.对上的音效 ? {编号:c.对上的音效.id, 名字:c.对上的音效.名字} : {类别:c.类别},
    把握:c.把握, 来源:AUTO_SOURCE, 依据:c.对上的音效 ? `对上音效库「${c.对上的音效.名字}」（相似度 ${c.对上的音效.相似度}）` : `跟着${c.跟着.join('、')}出来，变响 ${c.变响dB} dB`}));
  const count = k => r.候选.filter(c => c.代码判断 === k).length;
  const out = {schemaVersion:'film-agent.case-sfx-annotations.v1', caseId, 判定方式:AUTO_SOURCE, confirmedAt:new Date().toISOString(),
    方法:`${r.方法}；自动判定：只收代码判成音效的，其中对上音效库编号的收，对不上的要同一时刻有大字、贴纸、换镜或画面大动作且变响 ≥ ${AUTO_RISE_DB} dB；拿不准的一律不算`,
    候选数:r.候选.length, 代码判断:{音效:count('音效'), 拿不准:count('拿不准'), 配乐:count('配乐')}, 确认是音效:items.length, items};
  writeJson(path.join(libDir, 'sfx-annotations.json'), out);
  console.log(`候选 ${r.候选.length} 处（判音效 ${count('音效')}、拿不准 ${count('拿不准')}、配乐 ${count('配乐')}），保守收 ${items.length} 处：对上编号 ${items.filter(x => x.声音.编号).length}、靠画面事件和变响 ${items.filter(x => !x.声音.编号).length}`);
  console.log(`写进案例库：${path.join(libDir, 'sfx-annotations.json')}`);
}

function doImport() {
  const data = readJson(path.join(outDir, 'candidates.json'));
  if (!data) throw new Error('还没出确认页：先跑 build');
  const got = readJson(path.resolve(file));
  if (!got || got.caseId !== caseId) throw new Error(`导出文件不是这个案例的（${got?.caseId}）`);
  if (got.builtAt !== data.builtAt) console.log(`注意：导出文件对应的确认页是 ${got.builtAt} 出的，现在的是 ${data.builtAt}，按导出文件里的秒数导入`);
  const lib = new Map(sfxLibrary().map(x => [x.id, x]));
  const {paras} = caseEvents();
  const items = got.rows.filter(r => r.是).map(r => {
    const [kind, value] = String(r.声音).split(/:(.*)/su);
    if (kind === 'id' && !lib.has(value)) throw new Error(`第 ${r.n} 处的音效编号库里没有：${value}`);
    if (kind === '类' && !SFX_CATEGORIES.includes(value)) throw new Error(`第 ${r.n} 处的类别不认识：${value}`);
    const follows = (r.跟着 || []).filter(f => FOLLOWS.includes(f));
    const para = paras.find((p, k) => r.秒 >= p.start && (r.秒 < p.end || k === paras.length - 1));
    return {秒:r.秒, 段:para?.id || null, 跟着:follows.length ? follows : ['都不是'], 声音:kind === 'id' ? {编号:value, 名字:lib.get(value).label} : {类别:value},
      把握:r.改过 ? '人工改过' : '人工确认', 代码把握:r.代码把握 ?? null, 来源:r.手动 ? '人工补的' : '代码候选', ...(r.备注 ? {备注:r.备注} : {})};
  }).sort((a, b) => a.秒 - b.秒);
  const out = {schemaVersion:'film-agent.case-sfx-annotations.v1', caseId, 判定方式:'人工确认', confirmedAt:new Date().toISOString(), reviewBuiltAt:data.builtAt, exportedAt:got.exportedAt,
    方法:`${data.方法}；人逐处确认（是 / 不是、跟着什么、什么声音）`, 候选数:data.rows.length, 确认是音效:items.length, 人工改过:got.rows.filter(r => r.改过).length, items};
  writeJson(path.join(libDir, 'sfx-annotations.json'), out);
  console.log(`写进案例库：${path.join(libDir, 'sfx-annotations.json')}（${items.length} 处音效，人工改过 ${out.人工改过} 处）`);
}

if (cmd === 'auto') auto(); else if (cmd === 'build') build(); else doImport();
