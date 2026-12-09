// 存包装时判每处大字（v2.7）：意思和口播一致吗（否定词、程度词不能丢），是不是这句里最该记住的点。
// 语义判断交给本机 Codex 便宜档（limits.judgeModel，默认 terra），代码只核对结果的格式、不过就打回；同一句同一处字判过就不再判（state/text-judge.json）。
// v2.9.5：拿到这一轮的结果就收工（finishOnTurn），不等 Codex 进程自己退，每次省 5–6 秒。
// 测试用：AGENT_JUDGE_MOCK 指向一个假的判定模块（tests/fixtures/judge-mock.mjs），不调 Codex。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {ROOT, RUN_DIR, env, readState, writeState, codexBrain, withLock} from './env.mjs';
// 几个包装师同时判大字：缓存写回时在锁里重读、合并再写，别把别人刚判的盖掉（v2.9.9）
const saveCache = cache => withLock('text-judge', () => writeState('text-judge.json', {...readState('text-judge.json', {}), ...cache}));

export const JUDGE_RULES = `你是短视频包装的审稿人。每一处“大字”是从这一镜口播里拎出来上屏的几个字，观众会单独看它、不一定听清口播。逐处判两件事：
1. 意思一致：单看大字，意思和口播这句一致吗？否定词（不、没、别、不等于、说不出）、程度词（最、更、只、还、都）丢了，或者陈述改成问句、肯定改成否定，都算不一致。缩写、换成数字、换个说法没关系，只要意思没变。
2. 是关键：拎的是不是这句里观众最该记住的东西——判断、结果、数字、方法名、反问的那个点？只拎了铺垫、引导词、半截短语，或者一个不带判断的名词，算不是关键。比如原句“合上答案还是说不出第一步”，只拎“第一步”就丢了“说不出”，不是关键。
拿不准就判通过，只在明显不对时判不通过。原因写一句话：哪里不对、拎什么更好。按给的顺序逐处返回，text 照抄。`;
const SCHEMA = {type:'object', additionalProperties:false, required:['items'], properties:{items:{type:'array', items:{type:'object', additionalProperties:false, required:['text', '意思一致', '是关键', '原因'],
  properties:{text:{type:'string'}, 意思一致:{type:'boolean'}, 是关键:{type:'boolean'}, 原因:{type:'string'}}}}}};
const keyOf = (shotText, t) => crypto.createHash('sha256').update(JSON.stringify([String(shotText).trim(), t.text, t.asr_phrase || ''])).digest('hex').slice(0, 20);

/** texts：[{text, asr_phrase}]。返回 {items:[{text, 意思一致, 是关键, 原因}], 没判成?}；判不成（模型出错两次）时 items 为空、写明原因，由调用方决定放行并提示。 */
export async function judgeTexts({shotId, shotText, texts}) {
  if (!texts.length) return {items:[]};
  const cache = readState('text-judge.json', {}), todo = texts.filter(t => !cache[keyOf(shotText, t)]);
  if (todo.length) {
    let got = null, why = null;
    if (process.env.AGENT_JUDGE_MOCK) got = (await import(pathToFileURL(path.resolve(process.env.AGENT_JUDGE_MOCK)).href)).judge({shotText, texts:todo});
    else {
      const brain = await import(pathToFileURL(path.join(ROOT, codexBrain().adapter)).href), model = env().limits?.judgeModel || 'gpt-6.1-terra';
      for (let attempt = 1; attempt <= 2 && !got; attempt += 1) {
        const runDir = path.join(RUN_DIR, 'tmp', 'text-judge', `${shotId}-${Date.now()}`);
        fs.mkdirSync(runDir, {recursive:true});
        const r = await brain.run({brain:{...codexBrain(), model, reasoningSummary:'none'}, effort:'low', instructions:JUDGE_RULES, schema:SCHEMA, servers:[], runDir, timeoutMs:180_000, finishOnTurn:true,
          prompt:JSON.stringify({口播:String(shotText).trim(), 大字:todo.map(t => ({text:t.text, 从这段口播出来:t.asr_phrase || ''}))}, null, 1)});
        const items = r.result?.items;
        if (r.failed || !Array.isArray(items)) { why = r.failed || '没交回结果'; continue; }
        if (items.length !== todo.length || items.some((x, i) => x.text !== todo[i].text || typeof x.意思一致 !== 'boolean' || typeof x.是关键 !== 'boolean')) { why = '交回的条数或格式对不上'; continue; }
        got = items;
      }
    }
    if (!got) return {items:[], 没判成:why || '没判成'};
    got.forEach((x, i) => { cache[keyOf(shotText, todo[i])] = {...x, at:new Date().toISOString()}; });
    await saveCache(cache);
  }
  return {items:texts.map(t => ({text:t.text, ...cache[keyOf(shotText, t)]}))};
}

/**
 * 一段几镜的大字一次判完（v2.9.7，set_packaging_batch 用）：list = [{shotId, shotText, texts}]，返回 {shotId: {items, 没判成?}}。
 * 判过的照样不再判（同一个缓存）；一次判不成就退回逐镜判（judgeTexts），不让整段卡住。
 */
const BATCH_SCHEMA = {type:'object', additionalProperties:false, required:['items'], properties:{items:{type:'array', items:{type:'object', additionalProperties:false, required:['镜', 'text', '意思一致', '是关键', '原因'],
  properties:{镜:{type:'string'}, text:{type:'string'}, 意思一致:{type:'boolean'}, 是关键:{type:'boolean'}, 原因:{type:'string'}}}}}};
export async function judgeShots(list) {
  const cache = readState('text-judge.json', {}), out = {};
  const todo = list.map(x => ({...x, todo:x.texts.filter(t => !cache[keyOf(x.shotText, t)])})).filter(x => x.todo.length);
  let failed = null;
  if (todo.length && process.env.AGENT_JUDGE_MOCK) {
    const mock = await import(pathToFileURL(path.resolve(process.env.AGENT_JUDGE_MOCK)).href);
    for (const x of todo) mock.judge({shotText:x.shotText, texts:x.todo}).forEach((r, i) => { cache[keyOf(x.shotText, x.todo[i])] = {...r, at:new Date().toISOString()}; });
    await saveCache(cache);
  } else if (todo.length) {
    const brain = await import(pathToFileURL(path.join(ROOT, codexBrain().adapter)).href), model = env().limits?.judgeModel || 'gpt-6.1-terra';
    const flat = todo.flatMap(x => x.todo.map(t => ({镜:x.shotId, t, shotText:x.shotText})));
    for (let attempt = 1; attempt <= 2 && !failed && flat.some(f => !cache[keyOf(f.shotText, f.t)]); attempt += 1) {
      const runDir = path.join(RUN_DIR, 'tmp', 'text-judge', `batch-${todo[0].shotId}-${Date.now()}`);
      fs.mkdirSync(runDir, {recursive:true});
      const r = await brain.run({brain:{...codexBrain(), model, reasoningSummary:'none'}, effort:'low', instructions:`${JUDGE_RULES}\n这次给了好几镜：按给的镜头顺序、每镜按给的顺序逐处返回，镜和 text 照抄。`, schema:BATCH_SCHEMA, servers:[], runDir, timeoutMs:240_000, finishOnTurn:true,
        prompt:JSON.stringify(todo.map(x => ({镜:x.shotId, 口播:String(x.shotText).trim(), 大字:x.todo.map(t => ({text:t.text, 从这段口播出来:t.asr_phrase || ''}))})), null, 1)});
      const items = r.result?.items;
      if (r.failed || !Array.isArray(items) || items.length !== flat.length || items.some((x, i) => x.镜 !== flat[i].镜 || x.text !== flat[i].t.text || typeof x.意思一致 !== 'boolean' || typeof x.是关键 !== 'boolean')) { if (attempt === 2) failed = r.failed || '一次判不全'; continue; }
      items.forEach((x, i) => { const {镜, ...rest} = x; cache[keyOf(flat[i].shotText, flat[i].t)] = {...rest, at:new Date().toISOString()}; });
      await saveCache(cache);
    }
  }
  for (const x of list) {
    if (failed && x.texts.some(t => !cache[keyOf(x.shotText, t)])) { out[x.shotId] = await judgeTexts(x); continue; }  // 一次判不成：这镜退回单独判
    out[x.shotId] = {items:x.texts.map(t => ({text:t.text, ...cache[keyOf(x.shotText, t)]}))};
  }
  return out;
}
