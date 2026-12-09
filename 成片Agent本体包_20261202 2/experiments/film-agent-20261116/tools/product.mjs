// 产品资料工具：读 Brief 里的事实（只能用这些），以及一个轻量的事实核对：文案里的数字、人名在不在资料里。
// 核对只标出来给 Agent 看，不拦（判断交给 Agent）；数字按读音比（24 = 二十四）。
import path from 'node:path';
import {serve} from './lib/mcp.mjs';
import {product, factIndex, checkText} from './lib/product-facts.mjs';
import {hasLibrary, NO_LIBRARY} from './lib/footage-lib.mjs';
import {appearanceBrief} from './lib/appearance.mjs';

export const TOOLS = [
  {name:'get_brief', description:'读这次要推广的产品资料：产品、受众说法、事实清单（F1…，片子里的事实只能来自这里）、规则（不能编什么）、客户素材库说明、外观素材（私有外观的参考图清单：有哪几件、编号，生成时点名用）。',
    inputSchema:{type:'object', properties:{}},
    run: () => {
      // 只给事实本身：资料的来源备注、本机路径这些是我们管资料用的，不给 Agent
      const p = product(); const {numbers, names} = factIndex(p);
      return {name:p.name, product:p.product, audience:p.audience, facts:p.facts, rules:p.rules, 客户素材:hasLibrary() ? '在 footage 工具里；只当画面素材用，素材里看得到的信息不进口播' : NO_LIBRARY, 外观素材:appearanceBrief(p), 代码从事实里认出的人名:[...names], 代码从事实里认出的数字:[...numbers]};
    }},
  {name:'check_text', description:'核对一段文案（脚本、上屏的字都行）里的数字和人名在不在产品资料里。只标出来，不拦；演示内容本身带的数字也会被标出，自己判断是不是演示内容本身，确实是资料外的事实就删或改',
    inputSchema:{type:'object', properties:{text:{type:'string'}}, required:['text']},
    run: ({text}) => {
      const {extraNumbers, extraNames} = checkText(text);
      return {资料外的数字:extraNumbers, 资料外的人名:extraNames, 说明:extraNumbers.length || extraNames.length ? '这些不在产品资料的事实里：是演示内容、痛点展开里的说法就保留；是关于本品的事实性说法（数据、人数、时间、价格、名额这类）就删掉或改成资料里的' : '数字和人名都在资料里'};
    }},
];
serve({name:'product', tools:TOOLS});
