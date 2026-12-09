// 单测用的假看图核对（v3.2，不调模型）：参考图文件名里含 AGENT_REF_CHECK_MOCK_CONFLICT 列的任一镜头号（逗号隔开）就判冲突，其余判可用；
// 每看一次记一行到 AGENT_REF_CHECK_MOCK_LOG（看了哪张、本镜提示词），用来查缓存有没有生效。
import fs from 'node:fs';
import path from 'node:path';
export async function check({refFile, prompt}) {
  const bad = String(process.env.AGENT_REF_CHECK_MOCK_CONFLICT || '').split(',').filter(Boolean), name = path.basename(refFile);
  if (process.env.AGENT_REF_CHECK_MOCK_LOG) fs.appendFileSync(process.env.AGENT_REF_CHECK_MOCK_LOG, `${JSON.stringify({ref:name, prompt})}\n`);
  const hit = bad.find(id => name.includes(`-${id}.`));
  return hit ? {冲突:true, 方面:['同类画法不对'], 理由:`假判定：${hit} 和提示词冲突`} : {冲突:false, 方面:[], 理由:'没有冲突'};
}
