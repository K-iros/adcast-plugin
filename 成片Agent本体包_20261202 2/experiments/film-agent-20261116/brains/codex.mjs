// 大脑适配器：本机 Codex（和 Studio 同一个）。底座 agent-env-drama-20261111/brains/codex.mjs 的改版，接口不变：run() 跑一次，返回最后交出的结果。
// 改了三处：
//   1. 工具会把截图直接交给大脑看（MCP 图片内容），事件流里的图片 base64 换成占位再落盘，日志不被图片撑爆；
//   2. images：可以把本机图片随任务一起交给大脑（-i），子 Agent 看截图用；
//   3. 不加 --ephemeral，会话留在 Codex 本机记录里，事后能用 session id 追查。
// 和 Studio 调 Codex 一致：--ignore-user-config（不带用户自己的插件和 MCP）、只读沙箱、--json 事件流、--output-schema 交付格式。
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';

const str = value => JSON.stringify(String(value));
const list = values => `[${values.map(str).join(', ')}]`;
const table = object => `{${Object.entries(object).filter(([, value]) => value !== undefined).map(([key, value]) => `${key} = ${str(value)}`).join(', ')}}`;

function mcpArgs(servers) {
  return servers.flatMap(server => {
    const key = `mcp_servers.${server.name}`;
    return ['-c', `${key}.command=${str(server.command)}`, '-c', `${key}.args=${list(server.args)}`, '-c', `${key}.enabled_tools=${list(server.expose)}`,
      '-c', `${key}.default_tools_approval_mode=${str(server.approval)}`, '-c', `${key}.tool_timeout_sec=${server.timeoutSec}`, '-c', `${key}.startup_timeout_sec=60`,
      '-c', `${key}.env=${table(server.env)}`];
  });
}

/** 事件里的图片（MCP 返回的 image 内容）换成占位，只记大小。 */
/** 工具结果里的图：存成文件（events.jsonl 所在目录下 event-images/<事件 id>-<序号>.<扩展名>），事件里只留占位（file 是相对 events.jsonl 所在目录的路径）。 */
export function stripImages(event, dir = null) {
  const content = event?.item?.result?.content;
  if (!Array.isArray(content)) return event;
  event.item.result.content = content.map((part, i) => {
    if (part?.type !== 'image') return part;
    const data = String(part.data || ''), out = {type:'image', mimeType:part.mimeType, bytes:Math.round(data.length * 0.75)};
    if (dir && data) {
      const ext = /png/u.test(part.mimeType || '') ? 'png' : /webp/u.test(part.mimeType || '') ? 'webp' : 'jpg';
      const file = path.join('event-images', `${String(event.item.id || 'item').replace(/[^\w-]/gu, '_')}-${i}.${ext}`);
      try { fs.mkdirSync(path.join(dir, 'event-images'), {recursive:true}); fs.writeFileSync(path.join(dir, file), Buffer.from(data, 'base64')); out.file = file; } catch {}
    }
    return out;
  });
  return event;
}

// 正在跑的大脑进程（各自是一个进程组，下面挂着工具服务）：编排器被停止时用 stopAll 一起停掉
const LIVE = new Set();
export function stopAll(signal = 'SIGTERM') { for (const pid of LIVE) { try { process.kill(-pid, signal); } catch {} } }

// finishOnTurn（v2.9.5）：一问一答的小调用（判大字、读字、改写）拿到这一轮的结果就收工、停掉进程，不等 Codex 退出（它在一轮结束后还要拖 5–6 秒才退）。
//   导演和子 Agent 不开。
export function run({brain, effort, instructions, prompt, servers, schema = null, runDir, timeoutMs, images = [], finishOnTurn = false}) {
  const workspace = path.join(runDir, 'workspace');
  fs.mkdirSync(workspace, {recursive:true});
  const full = `${instructions.trim()}\n\n---\n\n${prompt.trim()}\n`;
  fs.writeFileSync(path.join(runDir, 'prompt.md'), full);
  let schemaFile = null;
  if (schema) { schemaFile = path.join(runDir, 'output-schema.json'); fs.writeFileSync(schemaFile, JSON.stringify(schema, null, 1)); }
  // 推理摘要（reasoning summary）也输出成事件（item.type=reasoning），Studio 页面显示 Agent 怎么想的；environment.json 的 brain.reasoningSummary 可改成 none 关掉
  const args = ['exec', '--ignore-user-config', '--json', '--model', brain.model, '-c', `model_reasoning_effort=${str(effort || brain.effort)}`, '-c', `model_reasoning_summary=${str(brain.reasoningSummary || 'detailed')}`,
    '--sandbox', 'read-only', '--skip-git-repo-check', '-C', workspace, ...mcpArgs(servers), ...(schemaFile ? ['--output-schema', schemaFile] : []),
    ...images.flatMap(file => ['-i', file]), '-'];
  fs.writeFileSync(path.join(runDir, 'brain-command.json'), JSON.stringify({binary:brain.binary, args}, null, 1));
  const started = Date.now();
  return new Promise(resolve => {
    const child = spawn(brain.binary, args, {cwd:workspace, stdio:['pipe', 'pipe', 'pipe'], detached:true});
    if (child.pid) LIVE.add(child.pid);
    const events = fs.createWriteStream(path.join(runDir, 'events.jsonl')), errors = fs.createWriteStream(path.join(runDir, 'stderr.txt'));
    // timeline.jsonl：每条事件带上收到的时间，事后按时间回放每一步。
    const timeline = fs.createWriteStream(path.join(runDir, 'timeline.jsonl'));
    timeline.write(JSON.stringify({at:started, type:'run.started'}) + '\n');
    let pending = '', text = '', usage = null, failed = null, session = null, turnDone = false;
    child.stdout.on('data', chunk => {
      pending += chunk;
      const lines = pending.split('\n'); pending = lines.pop();
      for (const line of lines) {
        let event; try { event = JSON.parse(line); } catch { events.write(line + '\n'); continue; }
        stripImages(event, runDir);
        events.write(JSON.stringify(event) + '\n');
        timeline.write(JSON.stringify({at:Date.now(), ...event}) + '\n');
        if (event.type === 'thread.started') session = event.thread_id || null;
        if (event.type === 'item.completed' && event.item?.type === 'agent_message') text = event.item.text || '';
        if (event.type === 'turn.completed') { usage = event.usage || null; if (finishOnTurn) { turnDone = true; try { process.kill(-child.pid, 'SIGTERM'); } catch {} } }
        if (event.type === 'turn.failed') failed = event.error?.message || 'turn.failed';
      }
    });
    child.stderr.pipe(errors);
    const timer = setTimeout(() => { failed = `超过 ${Math.round(timeoutMs / 60000)} 分钟没做完，已停止`; try { process.kill(-child.pid, 'SIGTERM'); } catch {} }, timeoutMs);
    // 只交回一次：正常是进程关闭时交；Codex 根本起不来（可执行文件不存在、没权限）时 Node 发 error，不接会让整个工具进程崩掉（11/30 单独实测）
    let settled = false;
    const finish = code => {
      if (settled) return; settled = true;
      if (child.pid) LIVE.delete(child.pid);
      clearTimeout(timer);
      if (!failed && code !== 0 && !turnDone) failed = `Codex 退出码 ${code}`;
      events.end(); errors.end(); timeline.end(JSON.stringify({at:Date.now(), type:'run.finished', failed}) + '\n');
      let result = null;
      if (schema && text) { try { result = JSON.parse(text); } catch { failed ||= '最后交出的不是 JSON'; } }
      resolve({text, result, usage, failed, session, seconds:Math.round((Date.now() - started) / 1000)});
    };
    child.on('error', error => {
      if (!child.pid) { failed = `Codex 起不来（${error.code || error.message}）：${brain.binary}`; finish(null); }
      else failed ||= `Codex 出错：${error.message}`; // 进程已经起来了：记下原因，等它关闭时一起交回
    });
    child.on('close', code => finish(code));
    child.stdin.on('error', () => {}); // 起不来时往输入里写会报错，结果由上面统一交回
    child.stdin.end(full);
  });
}
