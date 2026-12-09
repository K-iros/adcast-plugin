// 切镜工具：Agent 按意思把口播切成一镜一镜（给每镜的文字），代码按逐字时间算出每镜的帧，用的是 3050 splitAlignedPcmWav（和 Studio 上传整段口播后切镜同一个函数，
// 所以这里算出的时间和最后合成时 3050 切出来的一样）。
import fs from 'node:fs';
import {secondsRange} from './lib/video-model.mjs';
import path from 'node:path';
import {scriptWriterOn, matchShotTexts, spokenForm, spokenWith, normalizeReadings} from './lib/spoken.mjs';
import {caseCharsPerSecond} from './lib/case-rate.mjs';
import {serve} from './lib/mcp.mjs';
import {readState, writeState, stateFile, studioImport, appendLog, writeJson, env, task, caseValue} from './lib/env.mjs';
import {outlineVersion} from './lib/outline.mjs';
import {startPrepare, voiceTask, voiceMatchesScript, voiceScriptDiff, prepareRunning, waitVoiceForScript} from './lib/voice-cache.mjs';
import {scriptProblems, scriptNotes, syncOutlineFacts} from './lib/script-check.mjs';
import {checkText} from './lib/product-facts.mjs';
/** v2.9.26：脚本一交就开配——这次要配音（任务单定了音色、步骤含脚本），存稿的是脚本写手或导演（自测、单测不起），就在后台先配上，和审稿同时进行。 */
const shouldPrepareVoice = () => { const t = task(), steps = t.steps || [0, 5], who = String(process.env.AGENT_NAME || '');
  return Boolean(t.voice?.voice || t.voice?.provider === 'minimax') && steps[0] <= 1 && (steps[1] ?? steps[0]) >= 1 && env().tools?.voice?.enabled !== false && (who === '导演' || who.startsWith('script-writer')); };

const FPS = 30;
const strip = text => String(text).replace(/\s+/gu, '');

export async function cutShots(rows) {
  const voice = readState('voice.json'), alignment = readState('alignment-global.json'), script = readState('script.json');
  const estimate = !(voice && alignment);
  if (estimate && !script) throw new Error('还没有脚本：有配音就先 voice.synthesize；这次不配音就先 shots.set_script 存脚本，切镜按字数估时长');
  const paragraphs = estimate ? script.paragraphs : voice.paragraphs;
  // 每镜文字去掉空白后按顺序拼起来要和脚本一字不差；段号要连续、和配音的段一致；段尾那一镜挂上换行（和 Studio 项目一样）
  const shots = rows.map((row, i) => ({paragraph:Number(row.paragraph), text:strip(row.text), note:row.note || ''}));
  const problems = matchShotTexts(shots, paragraphs, {spoken:!estimate});
  if (shots.some((s, i) => i && s.paragraph < shots[i - 1].paragraph)) problems.push('段号要按顺序');
  if (shots.some(s => !s.text)) problems.push('有空镜头');
  if (problems.length) throw new Error(`切镜对不上脚本：\n${problems.join('\n')}`);
  const children = shots.map((s, i) => {
    const last = i === shots.length - 1 || shots[i + 1].paragraph !== s.paragraph;
    return {shotId:`shot_${String(i + 1).padStart(3, '0')}`, asrText:`${s.text}${last && i < shots.length - 1 ? '\n' : ''}`};
  });
  let frame = 0;
  if (estimate) {
    // 没有配音：按字数估时长（代码算，标明是估算）——口播字按案例语速（案例的每秒字数已经含停顿，不另加）
    const cps = caseCharsPerSecond();
    return children.map((child, i) => {
      const chars = Array.from(child.asrText), spoken = chars.filter(ch => /[\p{L}\p{N}]/u.test(ch)).length;
      const frames = Math.max(9, Math.round(spoken / cps * FPS));
      const row = {id:child.shotId, paragraph:shots[i].paragraph, text:child.asrText, startFrame:frame, endFrame:frame + frames, frames, seconds:+(frames / FPS).toFixed(2), note:shots[i].note, timing:'estimate'};
      frame += frames;
      return row;
    });
  }
  const {splitAlignedPcmWav} = await studioImport('pipeline-studio/lib/manual-project-tts.mjs');
  const parts = splitAlignedPcmWav({wavBytes:fs.readFileSync(voice.file), asrText:voice.asrText, children, globalAlignment:alignment, fps:FPS, voice:voice.voice});
  const out = parts.map((part, i) => {
    const frames = part.alignment.totalFrames, row = {id:part.child.shotId, paragraph:shots[i].paragraph, text:part.child.asrText, startFrame:frame, endFrame:frame + frames, frames, seconds:+(frames / FPS).toFixed(2), note:shots[i].note};
    frame += frames;
    writeJson(stateFile('alignment', `${row.id}.json`), part.alignment);
    return row;
  });
  return out;
}

// v3.2：写手给的念法对照（readings）：少见写法（型号、版本号这类）代码不猜，写手给念法，代码照用（tools/lib/spoken.mjs）。
// 11/26：念法是锦上添花，不挡存稿——写法在稿子里找不到的那对丢掉，回话里提示一句，脚本照存。
function splitReadings(texts, readings) {
  const all = texts.join('').replace(/\s+/gu, ''), list = normalizeReadings(readings);
  const kept = list.filter(r => all.includes(r.display.replace(/\s+/gu, ''))), dropped = list.filter(r => !kept.includes(r));
  return {kept, notes:dropped.map(r => `readings 里的「${r.display}」稿子里找不到，这一对没用上（要和正文写法一字不差）`)};
}
// v3.0（D3）：试算脚本，不存不配音。数字归代码：每段字数（和存稿同一数法）、合计对目标区间、估秒、资料外的数字和人名（原来的 shots.set_script（dry_run=true） 并进来）。
function dryRunScript(paragraphs, readings = []) {
  const texts = (paragraphs || []).map(t => strip(t)).filter(Boolean);
  if (!texts.length) throw new Error('paragraphs 是空的');
  const cps = caseCharsPerSecond(), target = Number(task().targetSeconds) || 0;
  const rows = texts.map((t, i) => { const n = Array.from(t).filter(ch => /[\p{L}\p{N}]/u.test(ch)).length; return {段:i + 1, 字数:n, 估算秒:+(n / cps).toFixed(1)}; });
  const total = rows.reduce((a, r) => a + r.字数, 0), range = target ? [Math.round(target * cps * 0.98), Math.round(target * cps * 1.06)] : null;
  const {notes:readingNotes} = splitReadings(texts, readings), problems = scriptProblems({texts}), notes = [...scriptNotes({texts}), ...readingNotes], {extraNumbers, extraNames} = checkText(texts.join('\n'));
  const spokenRows = texts.map((t, i) => ({段:i + 1, 念法:spokenWith(t, readings)})).filter((r, i) => r.念法 !== texts[i]);
  return {试算:'没存、没配音', 每段:rows, 合计字数:total, ...(range ? {目标字数区间:`${range[0]}–${range[1]}`, 离目标:total < range[0] ? `少 ${range[0] - total} 字` : total > range[1] ? `多 ${total - range[1]} 字` : '在区间里'} : {}),
    估算总秒:+rows.reduce((a, r) => a + r.估算秒, 0).toFixed(1), 说明:`按案例语速每秒 ${cps} 字估算，不是配音实测`,
    存稿会退回的问题:problems.length ? problems : '没有', ...(notes.length ? {标一下_不退回:notes} : {}),
    ...(spokenRows.length ? {配音念法:spokenRows} : {}), 资料外的数字:extraNumbers, 资料外的人名:extraNames, ...(extraNumbers.length || extraNames.length ? {怎么看:'是演示内容、痛点展开里的说法就保留；是关于本品的事实性说法（数据、人数、时间、价格、名额这类）就删掉或改成资料里的'} : {})};
}
// v3.0（D7）：切镜只给每镜结尾几个字（end），代码在本段原稿里从上一镜后面往下找，连着后面的标点一起切成这一镜；段的最后一镜要切到段尾。
// 和整条给 text 是同一份结果（之后照旧核对拼起来和脚本一字不差），只是不用把原稿重打一遍。
// 切镜的字要和配音念的稿子一字不差（数字是念法，比如“二十分”），所以在配音稿里找；还没配音时用脚本原稿。end 写原样数字的，按念法再找一次。
export function shotsFromEnds(shots, script = readState('voice.json')?.paragraphs || readState('script.json')?.paragraphs || []) {
  if (!Array.isArray(shots) || !shots.some(s => s && s.end != null && s.text == null)) return shots;
  const pos = {}, out = [], PUNCT = /[\p{P}\p{S}\s]/u;
  for (const s of shots) {
    if (s.text != null) { out.push(s); continue; }
    const no = Number(s.paragraph), para = strip(script[no - 1] || '');
    if (!para) throw new Error(`第 ${s.paragraph} 段没有脚本，切不了（先存脚本）`);
    let end = strip(s.end);
    const from = pos[no] || 0;
    if (!end) throw new Error(`第 ${no} 段有一镜 end 是空的`);
    let at = para.indexOf(end, from);
    if (at < 0) { const spoken = strip(spokenForm(s.end)); if (spoken && spoken !== end && para.indexOf(spoken, from) >= 0) { end = spoken; at = para.indexOf(end, from); } }
    if (at < 0) throw new Error(`第 ${no} 段从第 ${from + 1} 个字往后找不到「${s.end}」：end 要照原稿写这一镜最后几个字（念法和原稿不一样时照原稿）`);
    let stop = at + end.length;
    while (stop < para.length && PUNCT.test(para[stop])) stop += 1;
    out.push({...s, text:para.slice(from, stop)}); pos[no] = stop;
  }
  for (const [no, p] of Object.entries(pos)) { const para = strip(script[Number(no) - 1] || ''); if (p < para.length) throw new Error(`第 ${no} 段的最后一镜没切到段尾：还剩「${para.slice(p, p + 20)}${para.length - p > 20 ? '…' : ''}」，补一镜或把最后一镜的 end 写到段尾`); }
  return out.map(({end, ...rest}) => rest);
}
// v3.0（D6）：切镜给数：配音好了就按逐字时间算每段实配秒数，配上案例对应段平均每个画面几秒，给一个建议镜头数范围（参照，在哪切、切几镜导演定）。
async function cutGuide() {
  const voice = readState('voice.json'), alignment = readState('alignment-global.json'), outline = (await import('./lib/outline.mjs')).currentOutline();
  if (!voice?.paragraphs || !alignment?.characters) return null;
  const {timingSummary} = await import('./voice.mjs'), {caseFacts, combineFacts} = await import('./lib/case-facts.mjs');
  let facts = null; try { facts = await caseFacts(caseValue()?.caseId); } catch {}
  return timingSummary(alignment, voice.paragraphs).map(row => {
    const sec = +(row.end - row.start).toFixed(1), p = (outline?.paragraphs || []).find(x => Number(x.no) === row.段), c = facts && p ? combineFacts(facts, p.caseParagraphs || []) : null, avg = Number(c?.平均每画面秒) || null;
    const n = avg ? sec / avg : null;
    return {段:row.段, 实配秒:sec, 字数:row.字数, ...(avg ? {案例对应段平均每画面秒:+avg.toFixed(2), 建议镜头数:`${Math.max(1, Math.round(n * 0.8))}–${Math.max(1, Math.round(n * 1.2))}`} : {})};
  });
}
export const TOOLS = [
  {name:'set_script', description:'存定稿脚本：按段给正文、照原样写（数字字母配音时代码转）。段数要和总纲一致，对不上不存；存上代码按 facts 同步总纲事实、后台配音；改了脚本要重新切镜。dry_run=true 只试算不存（字数、目标区间、估秒、会退回的问题、资料外的数字人名）。',
    inputSchema:{type:'object', properties:{paragraphs:{type:'array', items:{type:'string'}, description:'每段正文，段数和总纲一致'},
      facts:{type:'array', items:{type:'array', items:{type:'string'}}, description:'和 paragraphs 一一对应：每段实际用到的事实编号（没用事实的段给空数组）；代码照这个同步总纲'},
      readings:{type:'array', items:{type:'object', properties:{display:{type:'string'}, spoken:{type:'string'}}, required:['display', 'spoken']}, description:'代码会念错的少见写法：display 稿子写法，spoken 念法'},
      dry_run:{type:'boolean', description:'true：只试算不存、不配音：回每段字数（和存稿同一数法）、合计和目标字数区间、按案例语速估的秒数、存稿时会退回的问题、资料外的数字和人名（只标不拦）'}}, required:['paragraphs']},
    run: ({paragraphs, facts = null, dry_run = false, readings = []}) => {
      if (dry_run) return dryRunScript(paragraphs, readings);
      // v2.9：脚本交给写手写时，导演不自己存脚本
      if (scriptWriterOn() && process.env.AGENT_NAME === '导演') throw new Error('这次脚本由子 Agent script-writer 写，导演不自己存脚本：要改就用 subagents.start 交给 script-writer 重写（写清哪里要改）。');
      const texts = paragraphs.map(t => strip(t)).filter(Boolean);
      if (!texts.length) throw new Error('paragraphs 是空的');
      // v2.9.34：写手存稿时代码当场查，不过就退回写手（不叫导演、不另设审稿）
      const writer = String(process.env.AGENT_NAME || '').startsWith('script-writer');
      if (writer) { const problems = scriptProblems({texts}); if (problems.length) throw new Error(`脚本没存，改好再存：\n- ${problems.join('\n- ')}`); }
      const {kept:keptReadings, notes:readingNotes} = splitReadings(texts, readings);
      const old = readState('script.json'), notes = [...(writer ? scriptNotes({texts}) : []), ...readingNotes];
      const sync = writer ? syncOutlineFacts(facts) : null;
      const given = keptReadings;
      writeState('script.json', {paragraphs:texts, asrText:texts.join('\n'), ...(given.length ? {readings:given} : {}), version:(old?.version || 0) + 1, outlineVersion:outlineVersion(), at:new Date().toISOString(),
        ...(writer ? {facts, checks:{passed:true, at:new Date().toISOString(), notes, outlineSync:sync}} : {})});
      if (old) { const fs2 = stateFile('docs', 'versions'); fs.mkdirSync(fs2, {recursive:true}); fs.writeFileSync(path.join(fs2, `script.v${old.version}.json`), JSON.stringify(old, null, 1)); }
      appendLog('docs.jsonl', {name:'script', version:(old?.version || 0) + 1});
      let prepared = null;
      if (shouldPrepareVoice()) { try { prepared = startPrepare(); } catch (error) { prepared = `没起来：${error.message}`; } }
      const cps = caseCharsPerSecond();
      const rows = texts.map((t, i) => { const n = Array.from(t).filter(ch => /[\p{L}\p{N}]/u.test(ch)).length; return {段:i + 1, 字数:n, 估算秒:+(n / cps).toFixed(1)}; });
      return {已存:`脚本第 ${(old?.version || 0) + 1} 版`, 每段:rows, 估算总秒:+rows.reduce((a, r) => a + r.估算秒, 0).toFixed(1), 说明:`按案例语速每秒 ${cps} 字估算，不是配音实测`,
        ...(sync?.changed ? {总纲:`代码按脚本同步成第 ${sync.version} 版（第 ${sync.改了的段.join('、')} 段的事实）`} : {}),
        ...(notes.length ? {标一下_不退回:notes} : {}),
        ...(prepared ? {配音:typeof prepared === 'number' ? '已经在后台按这版稿子开配，配好直接存成正式配音' : `后台开配${prepared}，切镜前要用 voice.synthesize 配`} : {})};
    }},
  {name:'cut_shots', description:'按意思切镜：shots 按顺序给每一镜的 paragraph 和 text（念的字，标点照脚本，拼起来和配音稿一字不差），或只给结尾几个字 end。短的整条一次交；长（参数超过约 3000 字）就按段分块交（part="paragraphs"）。代码按逐字时间算起止帧；文字没变的镜头保留已做好的画面和包装；只换配音、字没变时代码自动重算帧。',
    inputSchema:{type:'object', properties:{part:{type:'string', enum:['paragraphs'], description:'分块交：这次只给几段的镜头，代码按段攒着，脚本每段都交齐了再一起切'}, shots:{type:'array', items:{type:'object', properties:{paragraph:{type:'integer', description:'第几段，从 1 起'}, text:{type:'string', description:'这一镜念的字（标点照脚本）；和 end 二选一'}, end:{type:'string', description:'只给这一镜结尾的几个字（在本段原稿里从上一镜后面往下找，后面跟着的标点一起算这一镜），代码按原稿切出这一镜的字；和 text 二选一，省得整条重打'}, note:{type:'string', description:'这一镜讲什么（可选）'}}, required:['paragraph']}}}, required:['shots']},
    run: async ({shots, part = null}) => {
      shots = shotsFromEnds(shots); // v3.0（D7）：给 end 的镜头按原稿切出 text
      // v2.9.52 分块交：按段攒进草稿（state/cut-draft.json），脚本每一段都齐了再一起切
      if (part === 'paragraphs') {
        const total = (readState('script.json')?.paragraphs || []).length;
        if (!total) throw new Error('还没有脚本，先存脚本再切镜');
        const draft = readState('cut-draft.json') || {paragraphs:{}};
        for (const no of new Set(shots.map(s => Number(s.paragraph)))) draft.paragraphs[no] = shots.filter(s => Number(s.paragraph) === no);
        const missing = Array.from({length:total}, (_, i) => i + 1).filter(no => !draft.paragraphs[no]?.length);
        writeState('cut-draft.json', {...draft, at:new Date().toISOString()});
        if (missing.length) return {切镜草稿:`已交第 ${Object.keys(draft.paragraphs).sort((a, b) => a - b).join('、')} 段的镜头，脚本共 ${total} 段，还差第 ${missing.join('、')} 段`, 下一步:'接着用 part="paragraphs" 交还差的段；都交齐了代码一起切'};
        shots = Array.from({length:total}, (_, i) => draft.paragraphs[i + 1]).flat();
      }
      // v2.9.34：配音由后台按定稿配好并存成正式配音；还在配就等它（不用导演再调配音工具）
      if (voiceTask() && readState('script.json') && !voiceMatchesScript() && !(await waitVoiceForScript()))
        { const d = voiceScriptDiff();
          throw new Error(prepareRunning() ? '后台配音还没配完（等了很久），过一会儿再切' : `配音和现在的脚本对不上：${d?.说明 || ''}${d?.脚本 ? `（脚本「${d.脚本}」，配音用的稿子「${d.配音用的稿子}」）` : ''}。后台没在配：用 voice.synthesize 按现在的脚本配一遍（paragraphs 给空数组），不用改稿、不用派写手`); }
      const old = readState('shots.json');
      // v2.9.29：不卡全片时长（用户 11/23 定：配音多长就多长）；时长只在写稿时按字数目标控制
      const rows = await cutShots(shots);
      fs.rmSync(stateFile('cut-draft.json'), {force:true});
      // 文字没变的镜头：画面、包装按文字对号迁过去（编号可能变了）
      const moved = [], dropped = [];
      if (old?.shots) for (const kind of ['visuals', 'packaging']) {
        const dir = stateFile(kind);
        if (!fs.existsSync(dir)) continue;
        const files = Object.fromEntries(fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => [f.replace(/\.json$/u, ''), JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))]));
        const next = {};
        for (const [id, value] of Object.entries(files)) {
          const before = old.shots.find(s => s.id === id), after = before && rows.find(r => strip(r.text) === strip(before.text) && !next[r.id]);
          if (after) { next[after.id] = {...value, shotId:after.id}; if (after.id !== id) moved.push(`${kind} ${id}→${after.id}`); }
          else dropped.push(`${kind} ${id}`);
        }
        fs.rmSync(dir, {recursive:true, force:true});
        for (const [id, value] of Object.entries(next)) writeJson(path.join(dir, `${id}.json`), value);
      }
      writeState('shots.json', {fps:FPS, totalFrames:rows.at(-1).endFrame, seconds:+(rows.at(-1).endFrame / FPS).toFixed(2), shots:rows, outlineVersion:outlineVersion(), at:new Date().toISOString()});
      appendLog('shots.jsonl', {count:rows.length, moved, dropped});
      const maxGen = (await secondsRange()).max;
      const warn = rows.filter(r => r.seconds < 0.6).map(r => `${r.id} 只有 ${r.seconds} 秒`).concat(rows.filter(r => r.seconds > maxGen).map(r => `${r.id} ${r.seconds} 秒，超过生成上限 ${maxGen} 秒`));
      const byParagraph = {};
      for (const r of rows) (byParagraph[r.paragraph] ||= []).push(r.seconds);
      return {镜头数:rows.length, 总秒数:+(rows.at(-1).endFrame / FPS).toFixed(2), 每段:Object.entries(byParagraph).map(([p, list]) => ({段:Number(p), 镜头:list.length, 秒:+list.reduce((a, b) => a + b, 0).toFixed(2), 平均镜长:+(list.reduce((a, b) => a + b, 0) / list.length).toFixed(2)})),
        提示:warn, ...(moved.length || dropped.length ? {画面包装迁移:{保留:moved.length, 作废:dropped}} : {}), 镜头:rows.map(r => ({id:r.id, 段:r.paragraph, 秒:r.seconds, 文字:r.text.trim()}))};
    }},
  {name:'get_shots', description:'看现在的切镜：每镜编号、段、文字、起止帧、秒数，以及每镜的画面、包装做到哪了。', inputSchema:{type:'object', properties:{}},
    run: async () => {
      const s = readState('shots.json'), guide = await cutGuide();
      if (!s) return {还没切镜:true, ...(guide ? {每段切镜参照:guide} : {})};
      return {...s, ...(guide ? {每段切镜参照:guide} : {}), shots:s.shots.map(r => { const v = readState(`visuals/${r.id}.json`), p = readState(`packaging/${r.id}.json`);
        return {...r, 画面:v ? `${v.kind}${v.status ? `（${v.status}）` : ''}` : '没有', 包装:p ? `${(p.resolved?.elements || []).length} 个元素` : '没有'}; })};
    }},
];
serve({name:'shots', tools:TOOLS});
