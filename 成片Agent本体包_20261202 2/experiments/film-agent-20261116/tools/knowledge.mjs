// 知识工具：所有知识库共用这一个工具，只有四个动作——列出有哪些库、看某个库的说明、在库里搜、读一条。
// 库存在哪里由“后端”负责，Agent 看到的永远是同一套动作。现在只有文件后端（folder）；以后某个库改存 Hive，
// 加一个 hive 后端（实现下面同样的三个函数），在 environment.json 的 knowledge 一节把那个库的 backend 换成 hive 就行。
// 新增一个库 = environment.json 登记一行 + 准备好数据；库的内容、字段怎么变，都不用改这个工具，也不用改 Agent。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {serve} from './lib/mcp.mjs';

const envFile = process.env.AGENT_ENV_FILE || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../environment.json');
// 底座 agent-env-drama-20261111/tools/knowledge.mjs 原样复用（经验库等文件夹库）。
const root = path.dirname(envFile);
const allowed = process.env.AGENT_LIBRARIES ? new Set(process.env.AGENT_LIBRARIES.split(',')) : null;
const catalog = () => JSON.parse(fs.readFileSync(envFile, 'utf8')).knowledge.libraries.filter(library => library.enabled !== false && (!allowed || allowed.has(library.id)));

/** 文件后端：<库>/README.md、index.jsonl（目录，一行一条）、records/<id>.md（全文）。 */
const folderBackend = library => {
  const dir = path.join(root, library.path);
  return {
    readme: () => fs.readFileSync(path.join(dir, 'README.md'), 'utf8'),
    rows: () => fs.readFileSync(path.join(dir, 'index.jsonl'), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)),
    body: id => { const file = path.join(dir, 'records', `${id}.md`); if (!/^[^/\\]+$/u.test(id) || !fs.existsSync(file)) throw new Error(`「${library.name}」里没有 ${id}`); return fs.readFileSync(file, 'utf8'); },
  };
};
// 以后：hive: library => ({readme: () => 表的说明, rows: () => SELECT 目录字段, body: id => SELECT 全文字段 WHERE id = ?})
const BACKENDS = {folder:folderBackend};

function open(name) {
  const library = catalog().find(item => item.id === name || item.name === name);
  if (!library) throw new Error(`没有「${name}」这个库。有：${catalog().map(item => `${item.name}（${item.id}）`).join('、')}`);
  const backend = BACKENDS[library.backend];
  if (!backend) throw new Error(`「${library.name}」的存储方式 ${library.backend} 还没接上`);
  return {library, ...backend(library)};
}
const fieldsOf = rows => [...new Set(rows.flatMap(row => Object.keys(row)))];
const flat = value => (Array.isArray(value) ? value.join('、') : String(value ?? '')).toLowerCase();

export const TOOLS = [
  {name:'list_libraries', description:'列出所有知识库：名字、是什么、什么时候用、有多少条。开始干活先调一次。',
    inputSchema:{type:'object', properties:{}},
    run: () => catalog().map(({id, name, summary, when}) => { let count = null; try { count = open(id).rows().length; } catch {} return {id, name, summary, when, count}; })},

  {name:'describe_library', description:'看一个库的说明：里面是什么、每条有哪些字段、怎么用。第一次用某个库前先看。',
    inputSchema:{type:'object', properties:{library:{type:'string', description:'库的 id 或名字'}}, required:['library']},
    run: ({library}) => { const lib = open(library), rows = lib.rows(); return {name:lib.library.name, count:rows.length, fields:fieldsOf(rows), readme:lib.readme()}; }},

  {name:'search', description:'在一个库里搜，返回命中条目的目录信息（不是全文）。query 是空格分开的关键词，命中越多越靠前；filters 按字段筛（字段值包含即算）；不给 query 和 filters 就返回整个目录。full_text=true 时也搜全文，并带回命中的那一句。',
    inputSchema:{type:'object', properties:{library:{type:'string'}, query:{type:'string'}, filters:{type:'object', additionalProperties:{type:'string'}}, full_text:{type:'boolean'}, limit:{type:'integer', description:'最多返回几条，默认 20'}}, required:['library']},
    run: ({library, query = '', filters = {}, full_text = false, limit = 20}) => {
      const lib = open(library), words = String(query).toLowerCase().split(/\s+/u).filter(Boolean);
      const hits = lib.rows().filter(row => Object.entries(filters || {}).every(([field, value]) => flat(row[field]).includes(String(value).toLowerCase()))).map(row => {
        const head = Object.values(row).map(flat).join(' ');
        const body = full_text && words.length ? lib.body(row.id) : '';
        const score = words.filter(word => head.includes(word) || body.toLowerCase().includes(word)).length;
        const line = body ? body.split('\n').find(text => words.some(word => text.toLowerCase().includes(word))) : '';
        return {row, score, ...(line ? {matched:line.trim().slice(0, 160)} : {})};
      }).filter(hit => !words.length || hit.score > 0).sort((a, b) => b.score - a.score);
      return {library:lib.library.name, total:hits.length, results:hits.slice(0, Math.max(1, Math.min(100, limit))).map(hit => ({...hit.row, ...(hit.matched ? {命中:hit.matched} : {})}))};
    }},

  {name:'read', description:'读一条的全文。长文（比如短剧原片的剧本）可以只读一段：from_line、max_lines 按行读；或者给 query，只返回含关键词的行和前后各 context 行。返回里有总行数。',
    inputSchema:{type:'object', properties:{library:{type:'string'}, id:{type:'string'}, query:{type:'string', description:'空格分开的关键词，命中任何一个的行都算'}, context:{type:'integer', description:'query 命中行前后各带几行，默认 3'}, from_line:{type:'integer', description:'从第几行开始，默认 1'}, max_lines:{type:'integer', description:'最多读几行，默认 300'}}, required:['library', 'id']},
    run: ({library, id, query = '', context = 3, from_line = 1, max_lines = 300}) => {
      const lib = open(library), lines = lib.body(id).split('\n'), total = lines.length;
      const words = String(query).toLowerCase().split(/\s+/u).filter(Boolean);
      if (words.length) {
        const keep = new Set();
        lines.forEach((text, index) => { if (words.some(word => text.toLowerCase().includes(word))) for (let k = index - context; k <= index + context; k++) if (k >= 0 && k < total) keep.add(k); });
        const picked = [...keep].sort((a, b) => a - b).slice(0, max_lines);
        let last = -2;
        const text = picked.map(k => { const gap = k > last + 1 ? '…\n' : ''; last = k; return `${gap}${k + 1}: ${lines[k]}`; }).join('\n');
        return `${lib.library.name} / ${id}（共 ${total} 行，关键词命中 ${picked.length} 行）\n${text || '（没有命中的行）'}`;
      }
      const start = Math.max(1, from_line), end = Math.min(total, start + Math.max(1, max_lines) - 1);
      return `${lib.library.name} / ${id}（共 ${total} 行，这里是第 ${start}–${end} 行${end < total ? '，没读完' : ''}）\n${lines.slice(start - 1, end).join('\n')}`;
    }},
];
serve({name:'knowledge', tools:TOOLS});
