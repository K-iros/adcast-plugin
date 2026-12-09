// 匹配素材工具：在客户素材库里按内容找。素材的描述是 3050 素材库自动理解的结果（每个文件、每一段都有画面描述）；
// 客户素材默认真实可用；对得上产品资料的写明可以当本片素材用。人名由代码按产品资料核对，只提示不拦：客户素材是授权的真实材料，里面出现别人不算编；描述里的人名不在产品资料里时提示一句，判断是不是张冠李戴是 Agent 的事（步骤 skill storyboard 的挑素材一节）。
import fs from 'node:fs';
import path from 'node:path';
import {serve, withImages} from './lib/mcp.mjs';
import {family, alias, combine} from './lib/family.mjs';
import {env, task, readJson, resolveFromRoot, writeState, readState, appendLog, shotOf, RUN_DIR, stateFile} from './lib/env.mjs';
import {spawnSync} from 'node:child_process';
import {framesOf, frameAt, contactSheet, isVideo, sha} from './lib/media.mjs';

import {product, catalog, fileOf, hasLibrary, NO_LIBRARY, libraryDir} from './lib/footage-lib.mjs';
import {groupsView, listView, searchView, searchMany, defaultDeps, readFolderNotes, TOOL_DEFS} from './lib/footage-search.mjs';
import {fromBase, layerWindows, swapStarts, MIN_SWAP_FRAMES} from './lib/from-base.mjs';
import {COMMON_LABELS, TITLES, anyOf} from './lib/generic-words.mjs';
import {validateShot, LAYER_HINT, layersOf, phraseIndex, PLACEMENTS, resolveReplaces} from './lib/studio-check.mjs';
import {previewFrame} from './lib/preview.mjs';
const textOf = clip => [clip.originalName, clip.analysis?.summary, ...(clip.analysis?.segments || []).map(s => s.caption)].join(' ');

/** 代码核对：描述里引号中的 2–3 字中文当人名候选，产品资料里没有的 → 提示；引号中 4 字以上的说法在事实里出现 → 标出对得上哪条事实。 */
function audit(clip) {
  const facts = product().facts, factText = facts.map(f => f.text).join('；');
  const quoted = [...textOf(clip).matchAll(/[“"「]([^”"」]{1,30})[”"」]/gu)].map(m => m[1].trim());
  const COMMON = new RegExp(anyOf([...COMMON_LABELS, ...TITLES]).source, 'u'); // v3.2：常见标签和称谓换成跨行业通用表
  const names = [...new Set(quoted.filter(q => /^[\p{Script=Han}]{2,3}$/u.test(q) && !COMMON.test(q)))];
  const strangers = names.filter(n => !factText.includes(n));
  const factHits = facts.filter(f => quoted.some(q => q.length >= 4 && (f.text.includes(q) || q.includes(f.text)))).map(f => f.id);
  const personIntro = new RegExp(anyOf([...TITLES, '简介', '介绍', '履历', '资历']).source, 'u').test(textOf(clip));
  return {names, strangers, factHits, hint:strangers.length && personIntro ? `素材里的人名「${strangers.join('、')}」不在产品资料里：用之前确认不是张冠李戴（别把这个人当成本片的主角或讲述人介绍）；只当客户的真实材料出现、不冒充本片的人物就可以用` : ''};
}
const row = clip => { const a = audit(clip); return {clipId:clip.clipId, 文件:clip.originalName, 类型:clip.kind, 秒:clip.durationSeconds, 尺寸:`${clip.width}×${clip.height}`, 描述:clip.analysis?.summary, ...(a.factHits.length ? {对得上的事实:a.factHits, 能不能用:'对得上产品资料，可以当本片素材用（自动理解里“无法核实”这类话不算不用的理由）'} : {}), ...(a.hint ? {提示:a.hint} : a.names.length ? {描述里的名字:a.names} : {})}; };
const auditFields = clip => { const a = audit(clip); return {...(a.factHits.length ? {对得上的事实:a.factHits, 能不能用:'对得上产品资料，可以当本片素材用'} : {}), ...(a.hint ? {提示:a.hint} : {})}; };
const clipOf = id => { if (!hasLibrary()) throw new Error(NO_LIBRARY); const clip = catalog().find(c => c.clipId === id || c.originalName === id); if (!clip) throw new Error(`素材库里没有 ${id}`); return clip; };
const tmp = () => path.join(RUN_DIR, 'tmp', 'footage');

/** 一次看几个素材（v2.9.7）：每个视频取开头、中间、结尾 3 张，拼成一张；文字给每个的自动理解。 */
function viewMany(ids) {
  const rows = [], pics = [];
  for (const id of ids) {
    let clip; try { clip = clipOf(id); } catch (error) { rows.push({clip:id, 出错:error.message}); continue; }
    const file = fileOf(clip), frames = clip.kind === 'video' ? framesOf(file, [0.05, 0.5, 0.95], tmp(), 480, clip.clipId) : [{file:frameAt(file, 0, path.join(tmp(), `${clip.clipId}.jpg`), 480), seconds:0}];
    rows.push({...row(clip), 每段:clip.analysis?.segments, 看不清的:clip.analysis?.limitations});
    for (const f of frames) pics.push({file:f.file, label:`${clip.originalName} @${f.seconds}s`});
  }
  return pics.length ? withImages({素材:rows}, [{file:contactSheet(pics, path.join(tmp(), `view-many-${Date.now() % 1e6}.jpg`), {cols:3, width:480, title:'素材截图（每个视频开头、中间、结尾）'})}]) : {素材:rows};
}

// 把素材用到一镜（use_footage 和 use_footage_batch 共用）
const useFootageOne = ({shot_id, clip_id, start = 0, fit = 'cover', zoom = false, why}) => {
      const shot = shotOf(shot_id), clip = clipOf(clip_id), a = audit(clip);
      const before = readState(`visuals/${shot_id}.json`);
      const value = {shotId:shot_id, kind:'footage', source:fileOf(clip), clipId:clip.clipId, name:clip.originalName, start, fit, zoom, why, factHits:a.factHits, at:new Date().toISOString(), generationHistory:before?.generationHistory || [], previous:before ? {kind:before.kind, name:before.name || before.file} : null};
      writeState(`visuals/${shot_id}.json`, value);
      appendLog('visuals.jsonl', {shotId:shot_id, kind:'footage', name:clip.originalName, start, why});
      const at = clip.kind === 'video' ? Math.min(start + shot.seconds / 2, (clip.durationSeconds || 1) - 0.05) : 0;
      const rejected = validateShot(shot_id); // 存画面时也用 3050 编译时同一套检查查这一镜（画面本身不会被拒，查出来的是这镜的包装）
      return withImages(`${rejected.length ? `注意：这一镜现在 3050 会拒（包装的问题，改了再合成）：${rejected.join('；')}\n` : ''}${a.hint ? `提示：${a.hint}\n` : ''}${shot_id}（${shot.seconds} 秒，「${shot.text.trim()}」）用 ${clip.originalName}${clip.kind === 'video' ? `，从 ${start} 秒取，素材 ${clip.durationSeconds} 秒${clip.durationSeconds - start < shot.seconds ? '，不够长会放慢、停在最后一帧' : ''}` : '（图片）'}`,
        [{file:frameAt(fileOf(clip), at, path.join(tmp(), `${shot_id}-use.jpg`), 640), label:'镜头中间大概是这样（未加包装）'}]);
    };
/** 一次用一段的素材（v2.9.12）：逐镜用，出错的写原因、不影响别的镜；各镜预览拼成一张。 */
function useFootageBatch(items) {
  if (!Array.isArray(items) || !items.length) throw new Error('items 是空的：一项一镜，字段和 use_footage 一样');
  const rows = [], pics = [];
  for (const it of items) {
    try { const r = useFootageOne(it); rows.push({shot:it.shot_id, 已用:typeof r?.text === 'string' ? r.text.split('\n').slice(0, 3).join(' ') : r}); for (const img of r?.images || []) pics.push({file:img.file, label:it.shot_id}); }
    catch (error) { rows.push({shot:it.shot_id, 没用上:error.message}); }
  }
  const out = {用上了:rows.filter(x => !x.没用上).length, 没用上:rows.filter(x => x.没用上).map(x => x.shot), 每镜:rows};
  return pics.length ? withImages(out, [{file:contactSheet(pics, path.join(tmp(), `use-batch-${Date.now() % 1e6}.jpg`), {cols:Math.min(4, pics.length), width:480, title:'镜头中间大概是这样（未加包装）'})}]) : out;
}

// 给一镜定叠层（set_layers 和 set_layers_batch 共用）
const setLayersOne = ({shot_id, layers, why = ''}) => {
      const shot = shotOf(shot_id), problems = [], hints = [];
      const chars = readState(`alignment/${shot_id}.json`)?.characters || Array.from(shot.text).map(character => ({character, startFrame:0}));
      // 接替（v2.9.31）：一层写 replaces，念到 at 时在同一位置换上来，被接替的那层同时消失（一次一张轮换）；框、摆法不写就用被接替那层的
      const targets = resolveReplaces(layers, problems), inputs = [];
      layers.forEach((l, i) => { const t = targets[i] == null ? null : inputs[targets[i]]; inputs.push(t ? {...l, placement:l.placement || t.placement, box:l.box || t.box} : l); });
      const ready = inputs.map((l, i) => {
        const tag = `第 ${i + 1} 层「${l.name}」`, target = targets[i] == null ? null : inputs[targets[i]];
        const fill = l.placement === '换底';
        if ([l.clip_id, l.image_id, l.video_id, l.from_base].filter(Boolean).length !== 1) { problems.push(`${tag}：clip_id、image_id、video_id、from_base 要给且只给一个`); return null; }
        if (!String(l.element || '').trim()) problems.push(`${tag}：element 写这一层是合成方案里的哪个元素`);
        if (!PLACEMENTS.includes(l.placement)) problems.push(`${tag}：placement 要是 ${PLACEMENTS.join(' / ')} 之一（接替别的层时可以不写，用被接替那层的）`);
        if (fill && !l.at) problems.push(`${tag}：换底要写 at（念到哪几个字时换）`);
        if (!fill && !l.box) problems.push(`${tag}：叠在上面的画面要写框（box）`);
        if (l.at) { const hit = phraseIndex(chars, l.at); if (hit.index < 0) problems.push(`${tag}：at「${l.at}」在这一镜口播里${hit.count > 1 ? `出现了 ${hit.count} 次，多给几个字` : '找不到'}（口播：${shot.text.trim()}）`); }
        let file, source;
        // from_base 先记来源，等所有层的出现、消失帧算好再裁（裁出来和底一帧一帧对上，见 lib/from-base.mjs）
        if (l.from_base) { file = null; source = {kind:'from_base', box:l.from_base.box || null, blur:Number(l.from_base.blur) || 0}; }
        else if (l.image_id || l.video_id) {
          const rec = readState(l.image_id ? `images/${l.image_id}.json` : `videos/${l.video_id}.json`);
          if (!rec?.file || !fs.existsSync(rec.file)) { problems.push(`${tag}：没有生成${l.image_id ? '图片' : '视频'} ${l.image_id || l.video_id}`); return null; }
          file = rec.file; source = l.image_id ? {kind:'image_gen', imageId:l.image_id} : {kind:'video_gen', videoId:l.video_id};
        } else {
          let clip; try { clip = clipOf(l.clip_id); } catch (error) { problems.push(`${tag}：${error.message}`); return null; }
          const src = fileOf(clip);
          if (isVideo(src)) {
            file = path.join(RUN_DIR, 'state', 'media', 'layers', `${shot_id}-${sha(src).slice(0, 10)}-${Math.round((l.start || 0) * 1000)}-${Math.round(shot.seconds * 1000)}.mp4`);
            if (!fs.existsSync(file)) { fs.mkdirSync(path.dirname(file), {recursive:true});
              const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-ss', String(l.start || 0), '-i', src, '-t', (shot.seconds + 0.2).toFixed(2), '-vf', "scale='min(1280,iw)':-2,fps=30,format=yuv420p", '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', file], {encoding:'utf8'});
              if (r.status !== 0) { problems.push(`${tag}：截取视频失败 ${String(r.stderr).slice(-160)}`); return null; } }
          } else file = src;
          source = {kind:'footage', clipId:clip.clipId, name:clip.originalName, start:l.start || 0};
        }
        return {name:l.name, element:l.element, file, source, placement:l.placement, fill, box:fill ? null : l.box, at:l.at || null, fit:l.fit || (fill ? 'cover' : 'contain'),
          frame:fill ? null : (l.frame || (l.placement === '画中画' ? 'media-frame.white-shadow.v1' : 'media-frame.none.v1')),
          ...(target ? {replaces:target.name, replacesIndex:targets[i]} : {}), ...(!fill && l.keep_after_swap === true ? {keepAfterSwap:true} : {})};
      });
      if (problems.length) throw new Error(`叠层没存：\n- ${problems.join('\n- ')}`);
      ready.forEach((l, i) => { if (l.replacesIndex == null) return;
        const from = phraseIndex(chars, ready[l.replacesIndex].at || '').index, to = phraseIndex(chars, l.at).index;
        if (!(to > Math.max(from, 0))) problems.push(`第 ${i + 1} 层「${l.name}」：接替的 at 要在被接替的「${l.replaces}」出现之后（它从${ready[l.replacesIndex].at ? `「${ready[l.replacesIndex].at}」` : '镜头开头'}出现）`); });
      if (problems.length) throw new Error(`叠层没存：\n- ${problems.join('\n- ')}`);
      const fills = ready.filter(l => l.fill);
      const fillStarts = fills.map(l => phraseIndex(chars, l.at).index);
      if (fillStarts.some((k, i) => i > 0 && !(k > fillStarts[i - 1]))) throw new Error('叠层没存：几次换底要按 at 在口播里的先后排（同一时刻只有一个底）');
      // from_base：按这一层出现到消失的那几帧，从整理好的底上截下来裁框（换底的从这次换底到下一次换底）
      if (ready.some(l => l.source?.kind === 'from_base')) {
        const total = readState(`alignment/${shot_id}.json`)?.totalFrames || Math.round(shot.seconds * 30), wins = layerWindows(ready, chars, total, phraseIndex);
        const fillIdx = ready.map((l, i) => (l.fill ? i : -1)).filter(i => i >= 0);
        ready.forEach((l, i) => { if (l.source?.kind !== 'from_base') return;
          const next = l.fill ? fillIdx[fillIdx.indexOf(i) + 1] : null, w = l.fill ? {startFrame:wins[i].startFrame, endFrame:next != null ? wins[next].startFrame : total} : wins[i];
          const r = fromBase({shotId:shot_id, box:l.source.box, blur:l.source.blur, startFrame:w.startFrame, endFrame:w.endFrame, totalFrames:total});
          if (r.problem) problems.push(`第 ${i + 1} 层「${l.name}」：${r.problem}`); else l.file = r.file; });
        if (problems.length) throw new Error(`叠层没存：\n- ${problems.join('\n- ')}`);
      }
      const rejected = validateShot(shot_id, {layers:ready});
      if (rejected.length) throw new Error(`叠层没存（3050 编译时会拒）：\n- ${rejected.join('\n- ')}`);
      // 换底（2026-11-26）：句尾停不到 MIN_SWAP_FRAMES 帧的合成时不换（只提示，不拦）
      const totalFrames = readState(`alignment/${shot_id}.json`)?.totalFrames;
      if (totalFrames) for (const d of swapStarts(ready, chars, totalFrames, phraseIndex).dropped)
        hints.push(`换底「${d.layer.name}」念到「${d.layer.at}」才换，离镜头结束只有 ${totalFrames - d.from} 帧（不到 ${MIN_SWAP_FRAMES} 帧、0.5 秒），合成时不换：一闪就切走，下一镜会自己切过去。要它出现就把 at 往前挪，或者放到下一镜`);
      if (ready.length - fills.length > LAYER_HINT) hints.push(`这一镜叠了 ${ready.length - fills.length} 层画面，超过 ${LAYER_HINT} 层：确认合成方案真要这么多，画面会不会乱`);
      const before = layersOf(shot_id);
      writeState(`layers/${shot_id}.json`, {shotId:shot_id, why, layers:ready, at:new Date().toISOString(), previous:before.length ? before : null});
      appendLog('visuals.jsonl', {shotId:shot_id, kind:'layers', layers:ready.map(l => ({name:l.name, element:l.element, source:l.source, placement:l.placement})), why});
      if (!ready.length) return `${shot_id} 不叠了（只有主画面）`;
      const preview = previewFrame(shotOf(shot_id), 0.9, 960);
      const result = {已存:`${shot_id} 叠了 ${ready.length - fills.length} 层画面${fills.length ? `、换底 ${fills.length} 次` : ''}`, ...(hints.length ? {提示:hints} : {}), ...(preview ? {} : {预览:'这一镜还没有主画面，定了主画面再用 look.look（source=shots） 看叠好的样子'}),
        层:ready.map(l => ({名字:l.name, 合成方案里的:l.element, 来源:l.source.kind === 'from_base' ? '本镜底画面裁出' : l.source.kind === 'image_gen' ? `生成图片 ${l.source.imageId}` : l.source.kind === 'video_gen' ? `生成视频 ${l.source.videoId}` : `素材 ${l.source.name}`, 摆法:l.placement, ...(l.box ? {框:l.box} : {}), 出现:l.at ? `念到「${l.at}」` : '镜头开头', ...(l.replaces ? {接替:`「${l.replaces}」（它同时消失）`} : {})}))};
      return preview ? withImages(result, [{file:preview, label:`${shot_id} 叠好后（镜尾，含包装预览）`}]) : result;
    };
/** 一次交一段的叠层（v2.9.7）：逐镜存，没过的写原因、不影响别的镜；各镜预览拼成一张。 */
function setLayersBatch(items) {
  if (!Array.isArray(items) || !items.length) throw new Error('items 是空的：一项一镜，字段和 set_layers 一样');
  const rows = [], pics = [];
  for (const it of items) {
    try {
      const r = setLayersOne(it);
      const text = r?.text ? JSON.parse(r.text) : r;
      rows.push({shot:it.shot_id, ...(typeof text === 'string' ? {已存:text} : text)});
      for (const img of r?.images || []) pics.push({file:img.file, label:`${it.shot_id}`});
    } catch (error) { rows.push({shot:it.shot_id, 没存:error.message}); }
  }
  const out = {存了:rows.filter(x => !x.没存).length, 没存:rows.filter(x => x.没存).map(x => x.shot), 每镜:rows};
  return pics.length ? withImages(out, [{file:contactSheet(pics, path.join(tmp(), `layers-batch-${Date.now() % 1e6}.jpg`), {cols:Math.min(4, pics.length), width:480, title:'叠好后（镜尾，含包装预览）'})}]) : out;
}

export const TOOLS = [
  {name:'footage_groups', ...TOOL_DEFS.footage_groups,
    run: () => hasLibrary() ? {说明:product().customerFootage.note, ...groupsView(catalog(), readFolderNotes(libraryDir()), {extra:auditFields})} : NO_LIBRARY},
  {name:'list_footage', ...TOOL_DEFS.list_footage,
    run: ({type = null, domain = null, kind = null, group = null, offset = 0, limit = 60}) => hasLibrary() ? listView(catalog(), {type, domain, kind, group, offset, limit}, {notes:readFolderNotes(libraryDir()), extra:auditFields}) : NO_LIBRARY},
  {name:'search_footage', ...TOOL_DEFS.search_footage,
    run: async ({query = '', queries = null, type = null, kind = null, limit = 10}) => { if (!hasLibrary()) return NO_LIBRARY; const clips = catalog(), deps = {...await defaultDeps({libraryDir:libraryDir(), clips}), extra:auditFields};
      const many = [...(Array.isArray(queries) ? queries : []), ...(query ? [query] : [])].map(q => String(q || '').trim()).filter(Boolean);
      return many.length > 1 ? searchMany(clips, many.map(q => ({query:q, type, kind})), deps) : searchView(clips, {query:many[0] || query, type, kind, limit}, deps); }},
  {name:'view_footage', description:'看素材：返回截图（视频取开头、中间、结尾 3 张）和完整的自动理解（每段画面描述、看不清的地方）。用之前先看。一次看几个就给 clip_ids（截图拼成一张）。',
    inputSchema:{type:'object', properties:{clip_id:{type:'string', description:'clipId 或文件名'}, clip_ids:{type:'array', items:{type:'string'}, description:'一次看几个（v2.9.7）：clipId 或文件名'}}},
    run: ({clip_id = null, clip_ids = null}) => {
      if (Array.isArray(clip_ids) && clip_ids.length) return viewMany(clip_ids);
      if (!clip_id) throw new Error('给 clip_id，或者一次看几个给 clip_ids');
      const clip = clipOf(clip_id), file = fileOf(clip);
      const frames = clip.kind === 'video' ? framesOf(file, [0.05, 0.5, 0.95], tmp(), 640, clip.clipId) : [{file:frameAt(file, 0, path.join(tmp(), `${clip.clipId}.jpg`), 640), seconds:0}];
      return withImages({...row(clip), 每段:clip.analysis?.segments, 看不清的:clip.analysis?.limitations}, frames.map(f => ({file:f.file, label:`${clip.originalName} @${f.seconds}s`})));
    }},
  {name:'use_footage', description:'把一个客户素材用到一个镜头上（覆盖这个镜头原来的画面）。视频从 start 秒开始取，够长按原速截取，不够长先放慢（最慢 0.5 倍）再停在最后一帧；图片做成静止画面（zoom=true 整镜匀速缓慢推近，幅度很小）。fit=cover 裁满画面；contain 完整放进画面，空出来的地方（比如竖屏素材两边）用同一素材放大、模糊、压暗铺满，不留黑边。人名不在产品资料里的素材会提示一句，用不用你判断。',
    inputSchema:{type:'object', properties:{shot_id:{type:'string', description:'哪一镜'}, clip_id:{type:'string', description:'素材的 clipId 或文件名'}, start:{type:'number', description:'视频从第几秒起取：够长按原速截本镜长度，不够长先放慢（最慢 0.5 倍）再停在最后一帧'}, fit:{type:'string', enum:['cover', 'contain'], description:'cover 裁满画面；contain 完整放进画面，空处（比如竖屏素材两边）用同一素材放大、模糊、压暗铺满，不留黑边'}, zoom:{type:'boolean', description:'图片素材 true 时整镜匀速缓慢推近（幅度很小）'}, why:{type:'string', description:'为什么这镜用这个素材（文案意图 → 映射规则 → 这个画面）'}}, required:['shot_id', 'clip_id', 'why']},
    run: input => useFootageOne(input)},
  {name:'use_footage_batch', description:'一次把一段几镜的素材用上：items 每项一镜，字段和 use_footage 一样（shot_id、clip_id，可选 start、fit、zoom、why）。逐镜照 use_footage 做，出错的写原因、其他照用；每镜中间大概的样子拼成一张返回。',
    inputSchema:{type:'object', properties:{items:{type:'array', items:{type:'object', description:'一镜，字段和 use_footage 一样'}}}, required:['items']},
    run: ({items}) => useFootageBatch(items)},
  {name:'set_layers', description:`按合成方案给一镜叠画面、或在镜头中间换底（覆盖这一镜原来的叠层；给空数组就是不叠）。每一层都是合成方案里的一个画面元素（element 写是哪一个）：
- 叠在上面的画面：摆法是画中画 / 左右 / 上下 / 叠在实物上，写框（0–1000 坐标，和大字同一套，不能压到底部字幕带）；
- 换底：摆法写“换底”，念到 at 那几个字时把底换成这一层（铺满整屏，同一时刻只有一个底），不用写框。换底是这一镜接着讲时换画面，换的那一刻之前叠上去的画面层一起退场（方案要留在新底上的写 keep_after_swap），大字、贴纸照旧；不用它提前预告下一镜（下一镜自己会切过去），离镜头结束不到 0.5 秒才换的合成时不换。
内容来自四种来源：素材库（clip_id，视频从 start 秒起截本镜长度）、生成图片（image_id，generate.generate（kind=image） 加 as_layer）、生成视频（video_id，generate.generate（kind=video） 加 as_layer）、本镜底画面（from_base，代码按框从底裁出来）。按用途选：放大看底画面里的某个局部用 from_base，另外生成的内容和底对不上；放另一样东西（对比、补充场景、证据、产品图）照旧走生成或素材。
at：从这一镜口播里哪几个字念到时出现（要在这一镜口播里只出现一次；不给就镜头一开始就在，换底必须给）。叠上去的层默认留到这一镜结束（遇到换底一起退场），和后来的层同时在屏。
接替（replaces）：一次一张轮换（同一位置换下一张、连切）时，后一层写 replaces（“上一层”或前面某层的 name）和 at：念到 at 时它在同一位置换上来，被接替的那层同时消失；框和摆法不写就用被接替那层的，也可以另给。分镜写了同位替换、接着换下一张、连切的，用接替，不要改成并排摆。真要同时在屏上（对比、并列），才各给各的框。
层数不设上限，叠在上面的超过 ${LAYER_HINT} 层会提示。
存之前用 3050 编译时同一套检查和这一镜的大字、贴纸一起查重叠、出界、压字幕带，不过就不存、写明原因。返回叠好后的预览图。`,
    inputSchema:{type:'object', properties:{shot_id:{type:'string'}, why:{type:'string', description:'这一镜为什么这样叠（可写可不写；每层是合成方案里的哪个元素写在 element）'}, layers:{type:'array', description:'这一镜的叠层和换底（覆盖原来的；空数组就是不叠），每层字段见下；存前查重叠、出界、压字幕带', items:{type:'object', properties:{
      name:{type:'string', description:'这一层叫什么（几个字）'}, element:{type:'string', description:'这一层是合成方案里的哪个元素（照分镜 elements 里那一条的内容写几个字）'},
      clip_id:{type:'string', description:'素材库里的 clipId 或文件名'}, start:{type:'number', description:'视频素材从第几秒起'}, image_id:{type:'string', description:'生成图片的编号'}, video_id:{type:'string', description:'生成视频的编号（generate 交视频时加 as_layer 生成的）'},
      from_base:{type:'object', properties:{box:{type:'object', properties:{x:{type:'integer'}, y:{type:'integer'}, w:{type:'integer'}, h:{type:'integer'}}, description:'裁底画面的哪一块（0–1000，按画面上的位置），不写是整幅'}, blur:{type:'number', description:'模糊程度（像素），照案例把底虚化时整幅加模糊做一次换底'}}, description:'从本镜底画面按框裁出来'},
      placement:{type:'string', enum:PLACEMENTS, description:'摆法；接替别的层时可以不写，用被接替那层的'},
      replaces:{type:'string', description:'接替哪一层：“上一层”或前面某层的 name。念到 at 时在同一位置换上来，被接替的那层同时消失（一次一张轮换用这个）；不写就是和已在屏的同时在屏'},
      keep_after_swap:{type:'boolean', description:'叠在上面的层：后面换底时还留在新底上（默认换底那一刻一起退场；方案明确要留的才写 true）'},
      box:{type:'object', properties:{x:{type:'integer'}, y:{type:'integer'}, w:{type:'integer'}, h:{type:'integer'}}, required:['x', 'y', 'w', 'h'], description:'0–1000 坐标；换底不用写；接替别的层时不写就用被接替那层的框'},
      at:{type:'string', description:'从这一镜口播里的哪几个字念到时出现；换底必须写'}, fit:{type:'string', enum:['contain', 'cover'], description:'叠在上面时：contain 完整放进框（默认），cover 裁满框；换底时：cover 铺满（默认），contain 完整放进、空处模糊铺底'},
      frame:{type:'string', enum:['media-frame.none.v1', 'media-frame.white-shadow.v1', 'media-frame.rounded-white.v1'], description:'边框：无 / 白边投影 / 圆角阴影；画中画默认白边投影'}}, required:['name', 'element']}}}, required:['shot_id', 'layers']},
    run: input => setLayersOne(input)},
  {name:'set_layers_batch', description:'内容长（参数超过约 3000 字）就分几次交，短的一次交完（v2.9.52）。一次交一段（几镜）的叠层：items 每项一镜，字段和 set_layers 一样（shot_id、layers、可选 why）。代码逐镜做和 set_layers 一样的检查，过了的存，没过的写明原因不存，其他镜照存；预览拼成一张图返回。按段交更快；个别镜头返工用 set_layers。',
    inputSchema:{type:'object', properties:{items:{type:'array', items:{type:'object', description:'一镜的叠层，字段和 set_layers 的参数一样'}}}, required:['items']},
    run: ({items}) => setLayersBatch(items)},
  {name:'use_color', description:'纯色底：这一镜的底用一个纯色（颜色照案例那一镜，比如黑色 #000000），代码出一段纯色画面。纯色底的意思靠包装撑，第 4 步要落实分镜写的大字和表情包。',
    inputSchema:{type:'object', properties:{shot_id:{type:'string'}, color:{type:'string', description:'颜色，#RRGGBB'}, why:{type:'string', description:'这一镜为什么用纯色底（对应合成方案里的哪个元素）'}}, required:['shot_id', 'color', 'why']},
    run: ({shot_id, color, why}) => {
      const shot = shotOf(shot_id), hex = String(color).trim().toLowerCase();
      if (!/^#[0-9a-f]{6}$/u.test(hex)) throw new Error('color 要写成 #RRGGBB，比如 #000000');
      const file = stateFile('media', 'colors', `${hex.slice(1)}.png`); // v3.0：放本片状态目录（子 Agent 存分镜时代码自动落，也落在本片里）
      if (!fs.existsSync(file)) { fs.mkdirSync(path.dirname(file), {recursive:true}); const r = spawnSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', `color=c=0x${hex.slice(1)}:s=1920x1080`, '-frames:v', '1', file], {encoding:'utf8'}); if (r.status !== 0) throw new Error(`出纯色画面失败：${String(r.stderr).slice(-160)}`); }
      const before = readState(`visuals/${shot_id}.json`);
      writeState(`visuals/${shot_id}.json`, {shotId:shot_id, kind:'color', color:hex, file, fit:'cover', zoom:false, why, at:new Date().toISOString(), generationHistory:before?.generationHistory || [], imageHistory:before?.imageHistory || [], previous:before ? {kind:before.kind, name:before.name || before.file} : null});
      appendLog('visuals.jsonl', {shotId:shot_id, kind:'color', color:hex, why});
      return `${shot_id}（${shot.seconds} 秒，「${shot.text.trim()}」）的底换成纯色 ${hex}`;
    }},
];
// v3.0 工具家族：找素材 find，落画面 place（每项一镜，kind 选素材、纯色底或叠层）
TOOLS.push(await family({name:'find', local:TOOLS, intro:'找素材。what 选找法；参数说明里标了哪种用。', routes:{
  groups:{service:'self', tool:'footage_groups', say:'素材库概况（按内容类型分组）。'},
  list:{service:'self', tool:'list_footage', say:'按类型、领域、图片/视频或客户文件夹列素材。'},
  search:{service:'self', tool:'search_footage', say:'按意思找素材，带理由；几个画面用 queries 一起找。'},
  view:{service:'self', tool:'view_footage', say:'看几条素材的截图。'},
}}));
{
  const by = n => TOOLS.find(t => t.name === n), useOne = by('use_footage'), color = by('use_color'), layers = by('set_layers');
  const strip = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
  TOOLS.push({name:'place', description:'落画面：items 每项一镜，kind 选 clip（素材当主画面）、color（纯色底）、layers（叠层和换底）。纯色底代码已照分镜落了，这里用来落、改和画框。',
    inputSchema:{type:'object', properties:{items:{type:'array', items:{type:'object', properties:{kind:{type:'string', enum:['clip', 'color', 'layers'], description:'clip 用素材；color 纯色底；layers 叠层和换底'},
      ...useOne.inputSchema.properties, ...color.inputSchema.properties, ...layers.inputSchema.properties}, required:['kind', 'shot_id']}}}, required:['items']},
    logAs:args => [...new Set((args?.items || []).map(i => ({clip:'use_footage', color:'use_color', layers:'set_layers'})[i.kind]))].join('+') || 'place',
    run:async ({items = []}) => {
      const parts = [];
      for (const it of items) {
        const tool = {clip:useOne, color, layers}[it.kind];
        if (!tool) { parts.push({label:`${it.shot_id}`, value:`出错：kind 只能是 clip、color、layers`}); continue; }
        try { parts.push({label:`${it.shot_id}（${it.kind}）`, value:await tool.run(strip(it, ['kind']))}); }
        catch (error) { parts.push({label:`${it.shot_id}（${it.kind}）`, value:`出错：${error.message}`}); }
      }
      return combine(parts);
    }});
}
serve({name:'footage', tools:TOOLS});
