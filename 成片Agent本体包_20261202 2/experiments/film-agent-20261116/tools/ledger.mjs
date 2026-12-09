// 预算账本工具（只读）：已花、在途、剩多少，每一笔记了什么。提交拦截在 generate 工具里由代码做（lib/ledger.mjs）。
import {serve} from './lib/mcp.mjs';
import {ledger, tokensPerSecond, estimateYuan} from './lib/ledger.mjs';
import {videoModel, isWan} from './lib/video-model.mjs';

export const TOOLS = [
  {name:'budget_status', description:'看预算：Seedance 上限（这条任务可能不设）、已花（含在途）、剩多少、每一笔（哪一镜、几秒、预估和实际多少钱、成功还是被拒）。设了上限时，超了生成工具会直接拒绝提交。',
    inputSchema:{type:'object', properties:{}},
    run: () => { const l = ledger(); return {上限元:l.capYuan ?? '这条任务不设上限（照旧记账）', 已花元:l.spentYuan, 剩元:l.remainingYuan ?? '不设上限', 单价说明:(m => (isWan(m) ? `万相按生成秒数计费，约 ${estimateYuan(1, m).toFixed(2)} 元/秒（720p），4 秒一段约 ${estimateYuan(4, m).toFixed(2)} 元；以实际账单为准` : `每秒约 ${Math.round(tokensPerSecond())} token（3050 以往回执实测），4 秒一段约 ${estimateYuan(4).toFixed(2)} 元；以实际账单为准`))(videoModel().model), 笔数:l.entries.length,
      每笔:l.entries.map(e => ({镜头:e.shotId, 秒:e.seconds, 预估:e.estimateYuan, 实际:e.actualYuan ?? null, 状态:e.status, 说明:e.error || e.note || ''}))}; }},
];
serve({name:'ledger', tools:TOOLS});
