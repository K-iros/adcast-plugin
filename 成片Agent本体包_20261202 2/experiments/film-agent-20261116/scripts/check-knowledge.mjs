// 知识检查：给 Agent 看的文字里，不能写具体案例的编号、镜头号、段号、数字、上屏词和做法，也不能写产品、人名和历史版本的字眼。
// 扫这几处：roles/、skills/；每个工具服务 tools/list 给出的说明和参数说明；工具代码里写死、会返回给 Agent 的提示文字（字符串字面量，注释不扫）；
// environment.json 里给 Agent 看的说明（工具 summary、子 Agent 登记、打法步骤名）；编排器 --dry 拼出的开工说明和任务说明（任务单里的值本身不算）。
// 规则：案例编号（装配表和 3050 整片案例库）、11 位数字、案例标题和产品名拆开的每一截、案例时长；镜头号 s000、段号 p00；百分比；不在白名单的两位以上数字；产品名、人名（从产品资料读）；历史版本字眼；
// 只属于一个行业的例子（v3.2）：一句话（或一个列表项、表格的一行）里出现了某个行业的专属词、却没有别的行业的词并列，就报；多行业并列的举例不报。
// 案例资料和产品资料本身不扫（--dry 只扫开工说明和任务说明，任务单里的值换成占位）。
//   node scripts/check-knowledge.mjs        有命中就列出来，退出码 1
import fs from 'node:fs';
import path from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {fileURLToPath, pathToFileURL} from 'node:url';

// ---- 只属于一个行业的例子（v3.2）：通用说明里的例子要多行业并列，或者只写目的 ----
// 五个行业的专属词。一个词几个行业都常用就登记在几个行业下（比如“成分”美妆和日化都用），同一句里只出现它不算单一行业。
export const INDUSTRY_WORDS = {
  教育:['老师', '讲师', '名师', '学生', '学员', '家长', '学霸', '清北', '高考', '毕业班', '提分', '讲题', '解题', '刷题', '题型', '题卡', '题目', '错题', '算式', '公式', '推导', '试卷', '作业', '成绩', '满分', '喜报', '履历', '考试', '考点', '知识点', '课堂', '网课', '看课(?!件)', '黑板', '板书', 'f\\(x\\)'],
  美妆:['祛痘', '痘痘', '毛孔', '肤质', '上脸', '妆效', '妆容', '底妆', '粉底', '口红', '面霜', '精华液', '护肤', '敏感肌', '泛红', '美白', '保湿', '补水', '控油', '气色', '脸颊', '发际线'],
  日化:['洗衣', '洗洁精', '牙膏', '洗发水', '沐浴露', '去污', '污渍', '油污', '留香', '除菌', '抑菌', '衣物', '柔顺剂', '清洁剂', '纸巾'],
  App:['App', 'APP', '应用商店', '小程序', '弹窗', '闪退', '下载量', '日活'],
  门店:['门店', '到店', '进店', '店铺', '店员', '门头', '堂食', '导购', '收银', '加盟', '连锁店', '团购'],
};
// 几个行业都常用的词：出现了算这几个行业都在场
const SHARED_WORDS = {成分:['美妆', '日化'], 皮肤:['美妆', '日化'], 涂抹:['美妆', '日化'], 会员:['App', '门店']};
const WORD_RES = [...Object.entries(INDUSTRY_WORDS).flatMap(([ind, words]) => words.map(w => ({w, re:new RegExp(w, 'gu'), inds:[ind]}))),
  ...Object.entries(SHARED_WORDS).map(([w, inds]) => ({w, re:new RegExp(w, 'gu'), inds}))];
/** 一段文字里只属于一个行业的句子：按句号、问号、叹号、换行切开（列表项、表格一行各算一句），一句里出现的专属词都属于同一个行业就报；只有一个词的不算一句。
 *  返回 [{industry, words:[命中的词], sentence}]。 */
export function singleIndustryHits(text) {
  const out = [];
  for (const sentence of String(text || '').split(/[。！？!?\n]+/u)) {
    // 只有一个词的（代码里的词表、停用词这类数据，四个字以内、不带标点）不是说明，不算一句
    if (!sentence.trim() || /^[\p{L}\p{N}]{1,4}$/u.test(sentence.trim())) continue;
    const inds = new Set(), words = [];
    for (const {w, re, inds:of} of WORD_RES) { re.lastIndex = 0; if (re.test(sentence)) { of.forEach(i => inds.add(i)); words.push(w.replace(/\\/gu, '').replace(/\(\?![^)]*\)/gu, '')); } }
    if (inds.size === 1) out.push({industry:[...inds][0], words, sentence:sentence.trim()});
  }
  return out;
}

async function main() {
  const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const env = JSON.parse(fs.readFileSync(path.join(root, 'environment.json'), 'utf8'));
  const rel = f => path.relative(root, f);

  // ---- 白名单：只放我们自己的系统常量 ----
  const ALLOWED_NUMBERS = new Set([
    '1000',          // 0–1000 坐标
    '820', '50', '950', // 字幕带上沿、安全区
    '1920', '1080',  // 画面尺寸
    '30',            // 帧率；一次最多 30 帧
    '10',            // 每秒 10 帧抽帧；每 10 秒；最多 10 帧/秒
    '24', '12', '16', // 一次最多几张截图、拼图每张几格
    '36',            // 真实内容元素字号下限（px）
    '15',            // ±15% 时长；Seedance 单次上限 15 秒
    '40', '60', '480', // 分钟数（子 Agent、大脑超时）
    '3050',          // 案例驱动 Studio 的名字（端口号）
    '25', '975', '925', // 3050 的安全区和字幕带下沿（studio/runtime.js 的校验规则，翻成人话时引用）
    '900', '500',    // 字体字重
    '00',            // 编排器审片目录名前缀
    '200', '400',    // 全片总纲篇幅上限：脚本总纲、分镜与画面总纲各几字（用户定的系统常量）
    '20',            // 分镜字段字数上限（tools/lib/field-limits.mjs：元素作用一个短语）
    '120',           // 分镜画师写的生成提示词字数上限（tools/lib/field-limits.mjs，v2.9.38）
    '3000',          // 一次调用的参数超过约 3000 字才分块交（v2.9.52，系统常量）
  ]);
  const ALLOWED_PERCENT = new Set(['15%']); // ±15% 时长上下限
  const ALLOWED_DECIMALS = new Set(['0.5', '0.0008', '1.08', '2.7']); // 素材放慢最慢 0.5 倍；图片缓慢推近的 ffmpeg 参数（系统常量）；念法说明里举的常见单位“2.7℃”（v3.2）
  const HISTORY = ['v3b', 'spine', '旧版', '上一版', '今天', '正式成片', '11/12', '11/13', '11/14', '11/16', '旧 workflow'];

  // ---- 案例和产品 ----
  // v2.9.36（照拆解那边的 check-case-words）：案例号除了装配表登记的，还有 3050 整片案例库里的；任何 11 位数字（案例号的样子）也查；
  // 案例标题、产品名按冒号、加号、括号、顿号拆开，每一截（3 个字以上）都查；案例时长“N 秒”也查
  const readOr = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  const fullDir = path.join(root, '..', 'case-driven-studio', 'pipeline-studio', 'data', 'full-cases');
  const caseIds = [...new Set([...Object.keys(env.cases || {}), ...(fs.existsSync(fullDir) ? fs.readdirSync(fullDir).filter(d => /^\d{6,}$/u.test(d)) : [])])];
  const caseValues = caseIds.map(id => readOr(env.cases?.[id]?.dir ? path.resolve(root, env.cases[id].dir, 'case.json') : path.join(fullDir, id, 'case.json')) || readOr(path.join(fullDir, id, 'case.json'))).filter(Boolean);
  const caseTitles = caseValues.map(v => v.title).filter(Boolean);
  const pieces = (str, min) => String(str || '').split(/[：:+＋（）()、，,；;\s]+/u).map(x => x.trim()).filter(x => Array.from(x).length >= min && !/^\d+(\.\d+)?秒?$/u.test(x));
  const titleWords = [...new Set(caseValues.flatMap(v => pieces(v.title, 3)))];
  const durations = [...new Set(caseValues.map(v => Math.round(v.duration)).filter(Boolean))];
  const caseProductWords = [...new Set(caseValues.flatMap(v => pieces(typeof v.product === 'string' ? v.product : v.product?.name, 3)))];
  const productNames = new Set();
  for (const p of Object.values(env.products || {})) {
    let brief; try { brief = JSON.parse(fs.readFileSync(path.resolve(root, p.file), 'utf8')); } catch { continue; }
    const texts = [brief.name, brief.product, ...(brief.facts || []).map(f => f.text)].filter(Boolean).join('；');
    // 产品名里单独的版本号、数字（如“3.0”）不算名字，和案例标题拆法一样跳过（v3.1.3）
    for (const piece of String(brief.name || '').split(/[（）()、，,\s]+/u)) if (piece.length >= 3 && !/^v?\d+(\.\d+)*$/iu.test(piece)) productNames.add(piece.replace(/老师$/u, ''));
    for (const m of texts.matchAll(/([\p{Script=Han}]{2,3})老师/gu)) productNames.add(m[1]);
    for (const m of texts.matchAll(/([\p{Script=Han}]{2,4})(网校|教育|品牌|官方|集团)/gu)) productNames.add(m[1]);
  }
  const NAMES = [...productNames].filter(n => n.length >= 2 && !/^(高考|数学|老师|学生|学员)$/u.test(n) && !/^[的了和与在]/u.test(n));

  // ---- 收集要扫的文字 ----
  const sources = []; // {where, text}
  const walk = dir => fs.existsSync(dir) ? fs.readdirSync(dir, {withFileTypes:true}).flatMap(e => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]) : [];
  for (const f of [...walk(path.join(root, 'roles')), ...walk(path.join(root, 'skills'))].filter(f => f.endsWith('.md'))) sources.push({where:rel(f), text:fs.readFileSync(f, 'utf8')});

  // 工具代码里的字符串字面量（去掉注释）：工具说明、参数说明、返回的固定提示都在这里
  /** 模板字符串里的 ${…} 是代码不是文字，换成占位再扫（嵌套两层花括号也能认）；
   *  但 ${…} 里嵌的字符串（比如 `${x || '没给就照…'}`）也会拼进给 Agent 的文字，单独再扫（v2.9.36，拆解那边发现的盲点）。 */
  const EXPR = /\$\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}/gu;
  const literalsOf = code => {
    const noComments = code.split('\n').map(line => line.replace(/^\s*\/\/.*$/u, '').replace(/\s\/\/\s.*$/u, '')).join('\n').replace(/\/\*[\s\S]*?\*\//gu, '');
    const out = [];
    for (const m of noComments.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/gu)) {
      if (m[3] === undefined) { out.push(m[1] ?? m[2]); continue; }
      out.push(m[3].replace(EXPR, '〔值〕'));
      for (const e of m[3].match(EXPR) || []) out.push(...literalsOf(e.slice(2, -1)));
    }
    return out.filter(s => /[\p{Script=Han}\d]/u.test(s));
  };
  // 不含汉字的字符串（ffmpeg 参数、协议版本这类代码值）只查案例号和 11 位数字，其余规则只查带汉字的文字
  const HAN = /\p{Script=Han}/u;
  // 关掉的工具服务（装配表 enabled=false）Agent 看不到，不扫
  const disabled = new Set(Object.values(env.tools || {}).filter(t => t && typeof t === 'object' && t.enabled === false && t.args).map(t => path.resolve(root, t.args[0])));
  const codeFiles = [...walk(path.join(root, 'tools')).filter(f => f.endsWith('.mjs') && !disabled.has(f)), path.join(root, 'runtime/run.mjs'), path.join(root, 'runtime/assemble.mjs'), path.join(root, 'runtime/film-schema.mjs')];
  for (const f of codeFiles) for (const lit of literalsOf(fs.readFileSync(f, 'utf8'))) sources.push({where:`${rel(f)}（字符串）`, text:lit, idsOnly:!HAN.test(lit)});

  // 装配表里给 Agent 看的
  for (const [name, t] of Object.entries(env.tools || {})) if (t && typeof t === 'object' && t.summary) sources.push({where:`environment.json tools.${name}.summary`, text:t.summary});
  for (const [name, a] of Object.entries(env.subagents || {})) if (a && typeof a === 'object') for (const k of ['summary', 'whenToUse', 'input', 'output']) if (a[k]) sources.push({where:`environment.json subagents.${name}.${k}`, text:a[k]});
  for (const [name, pb] of Object.entries(env.playbooks || {})) if (pb && typeof pb === 'object' && pb.steps) for (const [no, st] of Object.entries(pb.steps)) sources.push({where:`environment.json playbooks.${name}.steps.${no}`, text:st.name || ''});

  // 编排器拼出的开工说明和任务说明（--dry；任务单里的值换成占位再扫）
  const tmp = path.join(root, 'runs', '_check-knowledge');
  for (const t of fs.readdirSync(path.join(root, 'tasks')).filter(f => f.endsWith('.json'))) {
    const dir = path.join(tmp, path.basename(t, '.json'));
    const r = spawnSync(process.execPath, [path.join(root, 'runtime/run.mjs'), path.join(root, 'tasks', t), '--dry', '--run-dir', dir], {encoding:'utf8'});
    if (r.status !== 0) { sources.push({where:`tasks/${t}（--dry 失败）`, text:r.stderr}); continue; }
    const task = JSON.parse(fs.readFileSync(path.join(root, 'tasks', t), 'utf8'));
    let product = null; try { product = JSON.parse(fs.readFileSync(path.resolve(root, env.products[task.product].file), 'utf8')); } catch {}
    // dir：开工说明里写着本次运行目录的路径（资料地图在那下面），目录名取自任务单文件名，不算知识
    const values = [dir, task.caseId, task.name, product?.name, task.existingProject?.project, String(task.targetSeconds), ...Object.values(task.voice || {}).map(String)].filter(Boolean); // 任务单的配音设置（音色、语速）也是任务单的值
    const scrub = text => values.reduce((s, v) => s.split(v).join('〔任务单的值〕'), text);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'task.json'), 'utf8'));
    sources.push({where:`--dry ${t} 开工说明`, text:scrub(fs.readFileSync(path.join(dir, 'instructions.md'), 'utf8'))});
    sources.push({where:`--dry ${t} 任务说明`, text:scrub(saved.prompt || '')});
  }

  // 工具服务实际给出的说明（tools/list），确认和代码一致
  async function listTools(file) {
    return new Promise(resolve => {
      const child = spawn(process.execPath, [file], {env:{...process.env, AGENT_ENV_FILE:path.join(root, 'environment.json'), AGENT_RUN_DIR:tmp, AGENT_FILM_DIR:tmp}, stdio:['pipe', 'pipe', 'ignore']});
      let buf = ''; const timer = setTimeout(() => { child.kill(); resolve([]); }, 15000);
      child.stdout.on('data', d => { buf += d; for (const line of buf.split('\n').slice(0, -1)) { try { const m = JSON.parse(line); if (m.id === 1) child.stdin.write(JSON.stringify({jsonrpc:'2.0', id:2, method:'tools/list', params:{}}) + '\n'); if (m.id === 2) { clearTimeout(timer); child.kill(); resolve(m.result.tools); } } catch {} } buf = buf.split('\n').at(-1); });
      child.stdin.write(JSON.stringify({jsonrpc:'2.0', id:1, method:'initialize', params:{protocolVersion:'2025-06-18'}}) + '\n');
    });
  }
  const descs = (obj, out = []) => { if (obj && typeof obj === 'object') for (const [k, v] of Object.entries(obj)) { if (k === 'description' && typeof v === 'string') out.push(v); else descs(v, out); } return out; };
  for (const [name, t] of Object.entries(env.tools || {})) {
    if (!t || typeof t !== 'object' || !t.args || t.enabled === false) continue;
    const tools = await listTools(path.join(root, t.args[0]));
    for (const tool of tools) for (const d of descs(tool)) sources.push({where:`工具说明 ${name}.${tool.name}`, text:d});
  }
  fs.rmSync(tmp, {recursive:true, force:true});

  // ---- 查 ----
  const hits = [];
  const add = (where, rule, hit, text, index) => hits.push({where, rule, hit, around:text.slice(Math.max(0, index - 20), index + hit.length + 20).replace(/\s+/gu, ' ')});
  for (const {where, text, idsOnly} of sources) {
    for (const id of caseIds) for (const m of text.matchAll(new RegExp(id, 'gu'))) add(where, '案例编号', id, text, m.index);
    if (idsOnly) { for (const m of text.matchAll(/(?<!\d)\d{11}(?!\d)/gu)) if (!caseIds.includes(m[0])) add(where, '案例号样子的 11 位数字', m[0], text, m.index); continue; }
    for (const t of caseTitles) if (t && text.includes(t)) add(where, '案例标题', t, text, text.indexOf(t));
    for (const m of text.matchAll(/(?<!\d)\d{11}(?!\d)/gu)) if (!caseIds.includes(m[0])) add(where, '案例号样子的 11 位数字', m[0], text, m.index);
    for (const w of titleWords) for (const m of text.matchAll(new RegExp(w.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&'), 'gu'))) add(where, '案例标题里的词', w, text, m.index);
    for (const d of durations) for (const m of text.matchAll(new RegExp(`(?<![\\d.])${d}\\s*秒`, 'gu'))) add(where, '案例时长', m[0], text, m.index);
    for (const w of caseProductWords) for (const m of text.matchAll(new RegExp(w.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&'), 'gu'))) add(where, '案例里的产品名', w, text, m.index);
    for (const m of text.matchAll(/(?<![A-Za-z0-9_])[sp]\d{2,3}(?![0-9])/gu)) add(where, '镜头号 / 段号', m[0], text, m.index);
    for (const m of text.matchAll(/\d+(?:\.\d+)?\s*%/gu)) if (!ALLOWED_PERCENT.has(m[0].replace(/\s/gu, ''))) add(where, '百分比', m[0], text, m.index);
    for (const m of text.matchAll(/(?<![A-Za-z0-9_.\-/#])\d{2,}(?:\.\d+)?(?![\d%A-Za-z_])/gu)) if (!ALLOWED_NUMBERS.has(m[0])) add(where, '不在白名单的数字', m[0], text, m.index);
    for (const m of text.matchAll(/(?<![A-Za-z0-9_.\-/#])\d\.\d+(?![\d%A-Za-z_])/gu)) if (!ALLOWED_DECIMALS.has(m[0])) add(where, '不在白名单的小数', m[0], text, m.index);
    for (const n of NAMES) for (const m of text.matchAll(new RegExp(n, 'gu'))) add(where, '产品名 / 人名', n, text, m.index);
    for (const h of singleIndustryHits(text)) hits.push({where, rule:`只属于${h.industry}的例子`, hit:h.words.join('、'), around:h.sentence.slice(0, 90).replace(/\s+/gu, ' ')});
    for (const w of HISTORY) for (const m of text.matchAll(new RegExp(w.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&'), 'gu'))) add(where, '历史版本字眼', w, text, m.index);
  }
  const seen = new Set(), unique = hits.filter(h => { const k = `${h.where}|${h.rule}|${h.around}`; if (seen.has(k)) return false; seen.add(k); return true; });
  console.log(`扫了 ${sources.length} 段文字（roles/、skills/、${codeFiles.length} 个代码文件的字符串、装配表、--dry 开工说明和任务说明、工具说明）；查的名字：${NAMES.join('、') || '无'}；案例：${caseIds.join('、')}`)
  console.log(`另查：案例标题里的词 ${titleWords.join('、') || '无'}；案例里的产品名 ${caseProductWords.join('、') || '无'}；案例时长 ${durations.map(d => `${d} 秒`).join('、') || '无'}；任何 11 位数字`);
  if (!unique.length) { console.log('没有命中'); return 0; }
  console.log(`命中 ${unique.length} 处：`);
  for (const h of unique) console.log(`- [${h.rule}] ${h.where}：「${h.hit}」 …${h.around}…`);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) process.exit(await main());
