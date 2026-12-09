// 单测用的假 Seedance：交任务返回一个假任务号（交了什么记进 AGENT_SEEDANCE_MOCK_LOG），查任务直接返回“已生成”，下载把一个本地小视频拷过去。不连网络、不花钱。
import fs from 'node:fs';
export const calls = [];
let seq = 0;
export function buildSeedanceRequest(asset) { return {body:{model:'mock', content:[{type:'text', text:asset.generationPrompt}]}}; }
export async function seedanceRequest(route, {method = 'GET', body} = {}) {
  calls.push(route);
  if (method === 'POST' && /\/contents\/generations\/tasks$/u.test(route)) {
    seq += 1;
    if (process.env.AGENT_SEEDANCE_MOCK_LOG) fs.appendFileSync(process.env.AGENT_SEEDANCE_MOCK_LOG, `${JSON.stringify({id:`cgt-mock-${process.pid}-${seq}`, prompt:body?.content?.[0]?.text || ''})}\n`);
    return {id:`cgt-mock-${process.pid}-${seq}`};
  }
  if (!/\/contents\/generations\/tasks\/[\w-]+$/u.test(route)) throw new Error('假 Seedance 只答交任务和查任务');
  return {id:route.split('/').at(-1), status:'succeeded', content:{video_url:'https://mock.invalid/video.mp4'}, usage:{total_tokens:87300}};
}
export async function downloadVideo(url, target) { fs.copyFileSync(process.env.AGENT_SEEDANCE_MOCK_VIDEO, target); }
