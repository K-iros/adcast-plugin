// 单测用的假百炼（万相 3.0）：用 node --import 预先装进生成工具服务进程，换掉全局 fetch，不连网络、不花钱。
// 每个请求记一行到 WAN_MOCK_LOG（方法、地址、Key 是不是假 Key、异步头、请求体）；不认识的地址一律报错，绝不放行真的网络请求。
// WAN_MOCK_MODE：ok（交任务 → 查任务成功 → 下载）、task-inspect（查任务时报 DataInspectionFailed 输出不合规）、submit-arrearage（交任务就报欠费）。
import fs from 'node:fs';

const MODE = process.env.WAN_MOCK_MODE || 'ok', LOG = process.env.WAN_MOCK_LOG, VIDEO = process.env.WAN_MOCK_VIDEO;
const log = entry => { if (LOG) fs.appendFileSync(LOG, `${JSON.stringify(entry)}\n`); };
const json = (status, value) => new Response(JSON.stringify(value), {status, headers:{'content-type':'application/json'}});
const VIDEO_URL = 'https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/mock/wan-out.mp4';
let seq = 0; // 每交一次给一个新任务号 wan-task-1、wan-task-2…

globalThis.fetch = async (input, init = {}) => {
  const url = String(input?.url || input), method = String(init.method || 'GET').toUpperCase(), headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
  let body = null; try { body = init.body ? JSON.parse(init.body) : null; } catch { body = '(不是 JSON)'; }
  log({method, url, auth:headers.authorization ? (headers.authorization === `Bearer ${process.env.MONTAGE_WAN_VIDEO_API_KEY}` ? '假 Key' : '别的 Key') : null, async:headers['x-dashscope-async'] || null, body});
  const u = new URL(url);
  if (u.host.endsWith('.cn-beijing.maas.aliyuncs.com') && u.pathname === '/api/v1/services/aigc/video-generation/video-synthesis' && method === 'POST') {
    if (MODE === 'submit-arrearage') return json(400, {code:'Arrearage', message:'Access denied, please make sure your account is in good standing.', request_id:'r-1'});
    seq += 1;
    return json(200, {request_id:'r-1', output:{task_id:`wan-task-${seq}`, task_status:'PENDING'}});
  }
  const task = u.pathname.match(/^\/api\/v1\/tasks\/(wan-task-\d+)$/u)?.[1];
  if (u.host.endsWith('.cn-beijing.maas.aliyuncs.com') && task && method === 'GET') {
    if (MODE === 'task-inspect') return json(200, {request_id:'r-2', output:{task_id:task, task_status:'FAILED', code:'DataInspectionFailed', message:'Output data may contain inappropriate content.'}});
    return json(200, {request_id:'r-2', output:{task_id:task, task_status:'SUCCEEDED', video_url:VIDEO_URL}, usage:{video_count:1, duration:4.0, input_video_duration:0.0, output_video_duration:4.0, fps:30, SR:720, ratio:'16:9'}});
  }
  if (url === VIDEO_URL && method === 'GET') { const bytes = fs.readFileSync(VIDEO); return new Response(bytes, {status:200, headers:{'content-type':'video/mp4', 'content-length':String(bytes.length)}}); }
  throw new Error(`假百炼不认这个请求，没有放行：${method} ${url}`);
};
