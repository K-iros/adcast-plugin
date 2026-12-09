// 脚本一交就开配（v2.9.26）：shots.set_script 存好脚本后在后台起这个，调一次配音工具（FILM_VOICE_PREPARE=1：结果放进 state/voice-cache/<键>/，不改正式配音）。
// v2.9.34：配好后接着存成正式配音（再调一次配音工具，不带 FILM_VOICE_PREPARE，稿子和设置一样就直接用刚配好的，几秒），第 1 步不用导演再调配音；切镜时等它。日志在 state/voice-cache/prepare.log。
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const started = Date.now(), at = () => new Date().toLocaleTimeString('zh-CN', {hour12:false});
console.log(`${at()} 后台开配（脚本刚存好）`);
const child = spawn(process.execPath, [path.join(root, 'tools', 'voice.mjs')], {cwd:root, env:process.env, stdio:['pipe', 'pipe', 'inherit']});
let buf = '';
const send = m => child.stdin.write(`${JSON.stringify(m)}\n`);
child.stdout.on('data', d => {
  buf += d; const ls = buf.split('\n'); buf = ls.pop();
  for (const l of ls) {
    let m; try { m = JSON.parse(l); } catch { continue; }
    if (m.id === 1) send({jsonrpc:'2.0', id:2, method:'tools/call', params:{name:'synthesize_voiceover', arguments:{paragraphs:[]}}});
    if (m.id === 2) {
      const text = (m.result?.content || []).filter(p => p.type === 'text').map(p => p.text).join('\n');
      console.log(`${at()} ${m.result?.isError ? '没配成' : '配好了'}（${Math.round((Date.now() - started) / 1000)} 秒）：${text.slice(0, 300).replace(/\n/gu, ' ')}`);
      child.kill();
      if (m.result?.isError) process.exit(0);
      finalize();
    }
  }
});
send({jsonrpc:'2.0', id:1, method:'initialize', params:{protocolVersion:'2025-06-18'}});

/** 存成正式配音（voice.json、逐字对齐）：不带 FILM_VOICE_PREPARE 再调一次，直接用刚配好的那份。这期间脚本又改了，这个进程会被新的后台配音停掉。 */
function finalize() {
  const {FILM_VOICE_PREPARE, ...rest} = process.env;
  const final = spawn(process.execPath, [path.join(root, 'tools', 'voice.mjs')], {cwd:root, env:rest, stdio:['pipe', 'pipe', 'inherit']});
  let fbuf = '';
  const fsend = m => final.stdin.write(`${JSON.stringify(m)}\n`);
  final.stdout.on('data', d => {
    fbuf += d; const ls = fbuf.split('\n'); fbuf = ls.pop();
    for (const l of ls) {
      let m; try { m = JSON.parse(l); } catch { continue; }
      if (m.id === 1) fsend({jsonrpc:'2.0', id:2, method:'tools/call', params:{name:'synthesize_voiceover', arguments:{paragraphs:[]}}});
      if (m.id === 2) { console.log(`${at()} ${m.result?.isError ? '存正式配音没成' : '已存成正式配音'}`); final.kill(); process.exit(0); }
    }
  });
  fsend({jsonrpc:'2.0', id:1, method:'initialize', params:{protocolVersion:'2025-06-18'}});
}

