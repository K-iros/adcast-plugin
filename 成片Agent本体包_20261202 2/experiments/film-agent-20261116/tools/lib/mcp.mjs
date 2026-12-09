// 最小的 MCP 服务端（stdio，一行一条 JSON-RPC），所有工具服务共用。底座同名文件的改版：工具可以返回图片。
// 工具 run() 返回：字符串 / 普通对象（转成 JSON 文本）/ {text, images:[{file 或 data, mimeType}]}（文字加截图，大脑能直接看图）。
// 每次调用记一行到这次运行的 calls.jsonl：谁调的（导演还是哪个子 Agent）、哪个服务、哪个工具、参数、用了多久、返回多大、几张图、有没有出错。
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

export const WITH_IMAGES = Symbol('with-images');
/** 文字 + 图片的返回值。images: [{file, label?}] 或 [{data(base64), mimeType}]。 */
export const withImages = (text, images) => ({[WITH_IMAGES]:true, text:typeof text === 'string' ? text : JSON.stringify(text, null, 1), images});

function imagePart(image) {
  if (image.data) return {type:'image', data:image.data, mimeType:image.mimeType || 'image/jpeg'};
  const ext = path.extname(image.file).toLowerCase();
  return {type:'image', data:fs.readFileSync(image.file).toString('base64'), mimeType:ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'};
}

/** 简短参数摘要（日志里不放长文本全文）。 */
/** 记日志用的工具名：家族工具记成它实际干活的那个老工具（交付关口、报告都按老名字认），另记 via 家族名。 */
function logName(tool, args) {
  let real = null; try { real = tool.logAs?.(args) || null; } catch {}
  return real && real !== tool.name ? {tool:real, via:tool.name} : {tool:tool.name};
}
const brief = args => JSON.parse(JSON.stringify(args, (key, value) => typeof value === 'string' && value.length > 600 ? `${value.slice(0, 600)}…（共 ${value.length} 字）` : value));

// v3.0：工具家族要跨服务复用别的服务的工具（比如 workspace.read 读切镜、配音状态）。被 import 的工具模块不起服务，只把工具登记到 registry；
// 只有当作入口跑的那个（node tools/<服务名>.mjs）才起 stdio 服务。服务名和文件名一样（case.mjs → case）。
export const registry = globalThis.__filmAgentTools ||= {};
/** 别的服务的工具（先 import 那个模块，它会登记进来）。 */
export async function toolsOf(name) {
  if (!registry[name]) await import(new URL(`../${name}.mjs`, import.meta.url).href);
  return registry[name];
}
/** 调别的服务里的一个工具（run 原样调，返回原样交回）。 */
export async function callTool(service, tool, args = {}) {
  const t = (await toolsOf(service))?.find(x => x.name === tool);
  if (!t) throw new Error(`没有这个工具：${service}.${tool}`);
  return t.run(args);
}
export const isEntry = name => path.basename(process.argv[1] || '', '.mjs') === name;

export function serve({name, version = '0.1.0', tools}) {
  registry[name] = tools;
  if (!isEntry(name)) return;
  const file = process.env.AGENT_CALLS_FILE || (process.env.AGENT_RUN_DIR && path.join(process.env.AGENT_RUN_DIR, 'calls.jsonl'));
  const agent = process.env.AGENT_NAME || 'main';
  const allowed = process.env.AGENT_EXPOSE ? new Set(process.env.AGENT_EXPOSE.split(',')) : null;
  const visible = tools.filter(tool => !allowed || allowed.has(tool.name));
  const log = entry => { if (file) fs.appendFileSync(file, JSON.stringify({at:new Date().toISOString(), agent, server:name, ...entry}) + '\n'); };
  const send = message => process.stdout.write(JSON.stringify(message) + '\n');
  const list = visible.map(({name: tool, description, inputSchema}) => ({name:tool, description, inputSchema}));
  readline.createInterface({input:process.stdin}).on('line', async line => {
    let request;
    try { request = JSON.parse(line); } catch { return; }
    const {id, method, params} = request;
    if (method === 'initialize') return send({jsonrpc:'2.0', id, result:{protocolVersion:params?.protocolVersion || '2025-06-18', capabilities:{tools:{}}, serverInfo:{name, version}}});
    if (method === 'tools/list') return send({jsonrpc:'2.0', id, result:{tools:list}});
    if (method === 'tools/call') {
      const tool = visible.find(item => item.name === params?.name), started = Date.now(), args = params?.arguments || {};
      try {
        if (!tool) throw new Error(`没有这个工具：${params?.name}`);
        const value = await tool.run(args);
        let content;
        if (value && value[WITH_IMAGES]) content = [{type:'text', text:value.text}, ...value.images.flatMap(image => [...(image.label ? [{type:'text', text:image.label}] : []), imagePart(image)])];
        else content = [{type:'text', text:typeof value === 'string' ? value : JSON.stringify(value, null, 1)}];
        const chars = content.filter(part => part.type === 'text').reduce((sum, part) => sum + part.text.length, 0);
        log({...logName(tool, args), args:brief(args), ms:Date.now() - started, chars, images:content.filter(part => part.type === 'image').length});
        return send({jsonrpc:'2.0', id, result:{content}});
      } catch (error) {
        log({...(tool ? logName(tool, args) : {tool:params?.name}), args:brief(args), ms:Date.now() - started, error:String(error.message).slice(0, 2000)});
        return send({jsonrpc:'2.0', id, result:{content:[{type:'text', text:`出错：${error.message}`}], isError:true}});
      }
    }
    if (id !== undefined) send({jsonrpc:'2.0', id, result:{}});
  });
}
