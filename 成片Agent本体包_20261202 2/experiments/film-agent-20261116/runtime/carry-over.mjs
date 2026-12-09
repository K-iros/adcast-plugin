// 补救会话接着上一个会话做（v2.9.51）：交付关口没过、编排器起补救会话时，以前只带“哪几步没过”，新会话从头再查一遍案例、产品和素材
// （11/24 测试片第二个会话光重查就用了 6 分钟以上）。现在把上一个会话做过的带上：它最后交回的话、已经存下的东西（总纲或总纲草稿、脚本、分镜、文档）、
// 它调过的工具，以及被 agy 丢掉、没存上的那次调用的原文（内容多半能直接用，换成分块存就行）。
import fs from 'node:fs';
import path from 'node:path';

const readJson = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const lines = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : []);
const MAX_RAW = 9000;

/** 上一个会话的目录：运行目录下最新的 session-*；还没有就是运行目录本身（第一个会话）。 */
export function lastSessionDir(runDir) {
  const s = fs.readdirSync(runDir).filter(f => f.startsWith('session-') && fs.statSync(path.join(runDir, f)).isDirectory()).sort();
  return s.length ? path.join(runDir, s.at(-1)) : runDir;
}

/** 这个会话里被 agy 丢掉的工具调用原文（每个工具留最后一次）。 */
export function droppedCalls(sessionDir) {
  const text = lines(path.join(sessionDir, 'acp-events.jsonl')).map(e => e?.params?.update).filter(u => u?.sessionUpdate === 'agent_message_chunk').map(u => u.content?.text || '').join('');
  const out = new Map(), re = /Malformed function call: (call:(?:default_api:)?([A-Za-z0-9_]+)[\s\S]*?)(?=\n\s*\n|\n\s*⚠|Malformed function call:|$)/gu;
  for (const m of text.matchAll(re)) out.set(m[2], m[1].trim());
  return [...out].map(([tool, raw]) => ({tool, raw:raw.length > MAX_RAW ? `${raw.slice(0, MAX_RAW)}……（后面截断了）` : raw}));
}

/** 补救会话开头带的那一节 Markdown。 */
export function carryOver({runDir, prevDir = lastSessionDir(runDir)}) {
  const st = f => path.join(runDir, 'state', f), parts = [];
  const prev = readJson(path.join(prevDir, 'result.json'));
  const said = prev?.result?.summary || (typeof prev?.text === 'string' ? prev.text : '') || '';
  if (said) parts.push(`上一个会话最后交回的话：\n\n> ${String(said).slice(0, 1500).replace(/\n/gu, '\n> ')}`);
  const saved = [];
  const outline = readJson(st('docs/outline.json')), draft = readJson(st('docs/outline-draft.json'));
  if (outline) saved.push(`总纲第 ${outline.version} 版（${outline.paragraphs?.length || 0} 段，workspace.read（what=outline） 看）`);
  if (draft) { const have = Object.keys(draft.paragraphs || {}).sort((a, b) => a - b); saved.push(`总纲草稿：全片方向${draft.film ? '已存' : '没存'}，分段${have.length ? `已有第 ${have.join('、')} 段` : '一段都没存'}${draft.total ? `（共 ${draft.total} 段）` : ''}；接着用 save_outline 的 part 存还差的那块`); }
  const script = readJson(st('script.json')); if (script?.paragraphs?.length) saved.push(`脚本第 ${script.version || 1} 版（${script.paragraphs.length} 段）`);
  const sb = readJson(st('docs/storyboard.json')); if (sb && Object.keys(sb.shots || {}).length) saved.push(`分镜第 ${sb.version} 版（${Object.keys(sb.shots).length} 镜）`);
  const docs = fs.existsSync(st('docs')) ? fs.readdirSync(st('docs')).filter(f => f.endsWith('.md')).map(f => f.replace(/\.md$/u, '')) : [];
  if (docs.length) saved.push(`文档：${docs.join('、')}（在本片 state/docs/ 下，直接读文件）`);
  const plan = readJson(st('plan-numbers.json')); if (plan) saved.push('本片每段的秒数和字数参照已经算过（workspace.read（what=numbers） 结果在 state/plan-numbers.json，再调一次直接给）');
  parts.push(`已经存下的：${saved.length ? `\n${saved.map(x => `- ${x}`).join('\n')}` : '没有'}`);
  const calls = lines(path.join(runDir, 'calls.jsonl')).filter(c => c.agent === '导演'), count = new Map();
  for (const c of calls) count.set(`${c.server}.${c.tool}`, (count.get(`${c.server}.${c.tool}`) || 0) + 1);
  if (count.size) parts.push(`前面已经调过的工具（次数）：${[...count].map(([k, n]) => `${k}×${n}`).join('、')}。查过的案例、产品、素材不用从头再查，缺什么只补什么。`);
  for (const d of droppedCalls(prevDir)) parts.push(`上一个会话调 ${d.tool} 时格式不对、被 agy 整条丢掉、没存上。它当时要存的内容在下面，内容能用就直接拿来，按工具说明换成分块存（每次少给几项，字符串值都加引号）：\n\n\`\`\`\n${d.raw}\n\`\`\``);
  return `\n\n# 接着上一个会话做（编排器带上的，v2.9.51）\n\n${parts.join('\n\n')}\n`;
}
