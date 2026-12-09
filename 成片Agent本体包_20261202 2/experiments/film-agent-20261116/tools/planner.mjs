// 算数工具（纯代码）：案例每段的参照数直接取 lib/case-facts.mjs（和 case.read（what=facts） 同一份，不另算）；按本片总秒数和每段对应的案例段，算本片每段的秒数、字数、镜头数、大字和贴纸参照。
import {serve} from './lib/mcp.mjs';
import {caseEntry, writeState} from './lib/env.mjs';
import {caseFacts, combineFacts, strip} from './lib/case-facts.mjs';

const r2 = n => Math.round(n * 100) / 100;
const NOTE = '数字是参照，不是目标：偏离案例本身不算差距，只有观众能感觉到（明显太密、太空、太碎、读不完）才算；本片材料和案例不同造成的偏离，写清原因即可。全片时长不卡：这里按目标时长算的字数是写稿的参照，配音多长就多长。和 case.read（what=facts） 同一份数。';
const NUMBER_KEYS = ['段', '作用', '秒', '镜头数', '画面数', '平均每画面秒', '口播字数', '每秒字数', '平均句长', '有字镜头占比', '大字处数', '每10秒几处大字', '每处几个字', '大字平均在屏秒', '大字覆盖口播', '入场强度档', '贴纸数', '每10秒贴纸'];
const numbersOf = row => Object.fromEntries(NUMBER_KEYS.filter(k => k in row).map(k => [k, row[k]]));
const facts = () => caseFacts(caseEntry().id);

export const TOOLS = [
  {name:'case_numbers', description:'看当前案例每段量出来的数（和 case.read（what=facts） 同一份）：秒数、镜头数、画面数、平均每画面秒、口播字数、每秒字数、平均句长、有字镜头占比、大字处数、每 10 秒几处大字、每处几个字、大字平均在屏秒、大字覆盖口播、入场强度档、贴纸数、每 10 秒贴纸；全片的同样几项、各段参照范围（最小 / 中位 / 最大）和包装参照。数字都是参照，不是目标；更多项（题材顺序、亮度色调、贴纸是什么、配乐）用 case.read（what=facts） 查。',
    inputSchema:{type:'object', properties:{}},
    run: async () => { const f = await facts(); return {说明:NOTE, 段:Object.values(f.段).map(strip).map(numbersOf), 全片:{...numbersOf(f.全片), 每分钟大字:f.全片.每分钟大字, 每分钟贴纸:f.全片.每分钟贴纸, 各段参照范围:f.全片.各段参照范围, 包装参照:f.全片.包装参照}}; }},
  {name:'plan_numbers', description:'按本片要的总秒数和“本片每段对应案例哪几段”，算每段的数字：目标秒数（按案例这几段的时长比例分配，再整体缩放到总秒数）、字数参照（秒数 × 案例语速；料少的段自己少写，把秒数让给料多的段）、镜头数范围（按案例平均每画面秒数）、大字覆盖口播的上限（照案例这几段）、大字处数、贴纸数。结果存起来，写脚本、切镜、包装时照着用。',
    inputSchema:{type:'object', properties:{targetSeconds:{type:'number'}, paragraphs:{type:'array', items:{type:'object', properties:{no:{type:'integer'}, caseParagraphs:{type:'array', items:{type:'string'}}, factIds:{type:'array', items:{type:'string'}, description:'这段要讲的产品事实编号（F1…）；痛点、演示段可以为空'}, kind:{type:'string', description:'这段是讲事实、展开观众的处境、演示还是行动号召，自己写'}}, required:['no', 'caseParagraphs']}}}, required:['targetSeconds', 'paragraphs']},
    run: async ({targetSeconds, paragraphs}) => {
      const f = await facts();
      for (const p of paragraphs) for (const id of p.caseParagraphs) if (!f.段[id]) throw new Error(`第 ${p.no} 段对应的案例段 ${id} 不存在`);
      const src = paragraphs.map(p => ({p, x:combineFacts(f, p.caseParagraphs)}));
      const scale = targetSeconds / src.reduce((a, {x}) => a + x.秒, 0), cps = f.全片.每秒字数;
      const out = src.map(({p, x}) => {
        const sec = x.秒 * scale, avgPic = x.平均每画面秒 || x.秒 / Math.max(1, x.镜头数);
        return {no:p.no, kind:p.kind || '', caseParagraphs:p.caseParagraphs, 案例秒数:x.秒, 目标秒数:r2(sec), 字数上限:Math.round(sec * cps), 本段事实:p.factIds || [],
          镜头数:{约:Math.max(1, Math.round(sec / avgPic)), 范围:[Math.max(1, Math.floor(sec / avgPic * 0.75)), Math.max(1, Math.ceil(sec / avgPic * 1.25))], 案例平均每画面秒:avgPic}, 案例平均句长:x.平均句长,
          大字覆盖口播上限:x.大字覆盖口播, 大字处数约:Math.round(x.每10秒几处大字 * sec / 10), 贴纸数约:Math.round(x.每10秒贴纸 * sec / 10), 入场强度:x.入场强度档 ? [x.入场强度档] : [], 案例写法:x.包装做法 || []};
      });
      const plan = {说明:NOTE, targetSeconds, charsPerSecond:cps, 全片大字覆盖口播:{案例:f.全片.大字覆盖口播, 案例各段范围:f.全片.各段参照范围?.大字覆盖口播 ? [f.全片.各段参照范围.大字覆盖口播.最小, f.全片.各段参照范围.大字覆盖口播.最大] : null}, paragraphs:out, at:new Date().toISOString()};
      writeState('plan-numbers.json', plan);
      return plan;
    }},
];
serve({name:'planner', tools:TOOLS});
