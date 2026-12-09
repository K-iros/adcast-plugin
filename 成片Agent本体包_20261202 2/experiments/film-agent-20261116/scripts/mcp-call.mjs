// 测试用：起一个工具服务，调一个工具，打印结果（图片只打印大小，另存到 --save 目录）。
//   AGENT_RUN_DIR=<目录> node scripts/mcp-call.mjs tools/case.mjs case_overview '{"case_id":"40247430291"}' [--save <目录>]
//   --then <工具> '<参数>'：同一个工具进程里接着再调一个（交了先走、回头收的工具，比如 generate_images 后 collect_images）；第二个的结果前面打一行“=== 接着调 <工具> ===”
import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const [file, tool, args = '{}'] = process.argv.slice(2);
const save = process.argv.includes('--save') ? process.argv[process.argv.indexOf('--save') + 1] : null;
const thenAt = process.argv.indexOf('--then'), then = thenAt > 0 ? {tool:process.argv[thenAt + 1], args:process.argv[thenAt + 2] || '{}'} : null;
const env = {...process.env, AGENT_ENV_FILE:process.env.AGENT_ENV_FILE || path.resolve('environment.json'), AGENT_FILM_DIR:process.env.AGENT_FILM_DIR || process.env.AGENT_RUN_DIR, AGENT_NAME:'selftest'};
const child = spawn(process.execPath, [file], {env, stdio:['pipe', 'pipe', 'inherit']});
let buf = '';
const send = m => child.stdin.write(JSON.stringify(m) + '\n');
child.stdout.on('data', d => {
  buf += d; const lines = buf.split('\n'); buf = lines.pop();
  for (const line of lines) {
    const m = JSON.parse(line);
    if (m.id === 1) send({jsonrpc:'2.0', id:2, method:tool === '--list' ? 'tools/list' : 'tools/call', params:tool === '--list' ? {} : {name:tool, arguments:JSON.parse(args)}});
    if (m.id === 2 || m.id === 3) {
      if (m.id === 3) console.log(`=== 接着调 ${then.tool} ===`);
      if (tool === '--list') console.log(m.result.tools.map(t => t.name).join(', '));
      else for (const [i, part] of (m.result.content || []).entries()) {
        if (part.type === 'text') console.log(part.text);
        else { console.log(`[图片 ${part.mimeType} ${Math.round(part.data.length * 0.75 / 1024)}KB]`); if (save) { fs.mkdirSync(save, {recursive:true}); fs.writeFileSync(path.join(save, `${tool}-${i}.${part.mimeType.split('/')[1]}`), Buffer.from(part.data, 'base64')); } }
      }
      if (m.result.isError) process.exitCode = 1;
      if (m.id === 2 && then && !m.result.isError) { send({jsonrpc:'2.0', id:3, method:'tools/call', params:{name:then.tool, arguments:JSON.parse(then.args)}}); continue; }
      child.kill();
    }
  }
});
send({jsonrpc:'2.0', id:1, method:'initialize', params:{protocolVersion:'2025-06-18'}});
