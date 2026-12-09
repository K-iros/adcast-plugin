// 图片生成工具（v2.8）：走本机 Codex 自带的生图（和大脑同一个模型，花的是用户 ChatGPT 账号里 Codex 的额度，不另算钱）。
// 每张图：画面描述 + 代码自动加的通用要求（装配表 playbooks.<打法>.imageRules）+ 可选画风参考（和生成视频同一套：按本镜题材选案例镜头，去字、人脸重度模糊）
// + 可选准确文字（画面上必须一字不差的字）。有准确文字的，生成后让便宜档（limits.judgeModel）看图逐字抄出来，代码比对；对不上自动重生一次，再不对交回 Agent。
// 同时跑几张由 limits.imageConcurrency 定（默认 3）。出图后存成这一镜的画面（类型“图片”，合成时整镜匀速缓推）；as_layer=true 的只存成图片、不占主画面，给 footage.place（kind=layers） 叠用。
// 记录：state/images/<图片编号>.json、state/images.jsonl（张数、用时、核对结果，报告里单独记）。
// v2.9.24：交了先走、回头收（和 generate_videos / collect_videos 一样）：generate_images 登记好就返回，图在这个工具进程里按并发上限排队画，
//   画完马上存成画面（主画面或叠层图）；collect_images 收这期间画完的（成功的附图、失败的说原因）。在途的记在 state/image-jobs.json，
//   进程没了还没画完的标成“丢了”，收的时候交回，重交就行。
// v3.2：画风参考图交出去前先看图核一遍（和生成视频同一套，lib/ref-check.mjs）；点名的外观素材（lib/appearance.mjs）按编号把参考图一起附上，
//   点名了却没有参考图的交的时候就拒；exact_text 的字写在什么上由 text_carrier 写（代码拼进提示词），不写死载体。
// 测试用：AGENT_IMAGE_MOCK 指向假的生图和读字模块（tests/fixtures/image-mock.mjs），不调 Codex。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {serve, withImages} from './lib/mcp.mjs';
import {post as postInbox} from './lib/inbox.mjs';
import {env, task, stateFile, readState, writeState, appendLog, shotOf, RUN_DIR, ROOT, codexBrain} from './lib/env.mjs';
import {contactSheet, frameAt} from './lib/media.mjs';
import {pickStyleRef} from './lib/style-ref.mjs';
import {imagePrompt, textCheck} from './lib/image-gen.mjs';
import {product} from './lib/product-facts.mjs';
import {resolveAppearance, refusalText, APPEARANCE_PARAM} from './lib/appearance.mjs';

const CONCURRENCY = () => task().limits?.imageConcurrency ?? env().limits?.imageConcurrency ?? 3;
const IMAGE_TIMEOUT_MS = 6 * 60_000;
const tmp = () => path.join(RUN_DIR, 'tmp', 'images');
const mock = async () => (process.env.AGENT_IMAGE_MOCK ? import(pathToFileURL(path.resolve(process.env.AGENT_IMAGE_MOCK)).href) : null);
const imageRules = () => env().playbooks?.[task().playbook]?.imageRules || [];
const originalityLead = () => String(env().playbooks?.[task().playbook]?.originalityLead || '').trim();

/** 调本机 Codex 生一张图：图存到 dir/out.png（Codex 自己存）；没存就去 ~/.codex/generated_images/<会话>/ 找最新的一张。 */
function codexImage({prompt, refFiles = [], dir}) {
  fs.mkdirSync(dir, {recursive:true});
  const brain = codexBrain(), args = ['exec', '--ignore-user-config', '--skip-git-repo-check', '--ephemeral', '-s', 'workspace-write', '-C', dir, '--json', '--model', brain.model, prompt, ...refFiles.flatMap(f => ['-i', f])];
  fs.writeFileSync(path.join(dir, 'command.json'), JSON.stringify({binary:brain.binary, args}, null, 1));
  return new Promise(resolve => {
    const child = spawn(brain.binary, args, {cwd:dir, stdio:['ignore', 'pipe', 'pipe'], detached:true});
    const events = fs.createWriteStream(path.join(dir, 'events.jsonl')), errors = fs.createWriteStream(path.join(dir, 'stderr.txt'));
    let pending = '', thread = null, failed = null, turnDone = false;
    // v2.9.6：这一轮结束图就存好了，马上收工、停掉进程（Codex 一轮结束后还要拖 5 秒左右才退）
    child.stdout.on('data', chunk => { pending += chunk; const lines = pending.split('\n'); pending = lines.pop();
      for (const line of lines) { events.write(line + '\n'); try { const e = JSON.parse(line); if (e.type === 'thread.started') thread = e.thread_id; if (e.type === 'turn.failed') failed = e.error?.message || 'turn.failed'; if (e.type === 'turn.completed') { turnDone = true; try { process.kill(-child.pid, 'SIGTERM'); } catch {} } } catch {} } });
    child.stderr.pipe(errors);
    const timer = setTimeout(() => { failed = `超过 ${IMAGE_TIMEOUT_MS / 60000} 分钟没画完`; try { process.kill(-child.pid, 'SIGTERM'); } catch {} }, IMAGE_TIMEOUT_MS);
    child.on('close', code => {
      clearTimeout(timer); events.end(); errors.end();
      let file = path.join(dir, 'out.png');
      if (!fs.existsSync(file) && thread) { const g = path.join(os.homedir(), '.codex', 'generated_images', thread); file = fs.existsSync(g) ? fs.readdirSync(g).filter(f => /\.(png|jpe?g|webp)$/iu.test(f)).map(f => path.join(g, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] : null; }
      if (!file || !fs.existsSync(file)) resolve({ok:false, error:failed || (code && !turnDone ? `Codex 退出码 ${code}` : '没画出图')});
      else resolve({ok:true, file});
    });
  });
}

/** 看图逐字抄出准确文字（便宜档），返回 [{required, seen}]；代码再比对。 */
async function readText(file, required, dir) {
  const m = await mock();
  if (m) return m.readText({file, required});
  const brain = await import(pathToFileURL(path.join(ROOT, codexBrain().adapter)).href), model = env().limits?.judgeModel || 'gpt-6.1-terra';
  const r = await brain.run({brain:{...codexBrain(), model, reasoningSummary:'none'}, effort:'low', images:[file], servers:[], runDir:path.join(dir, 'read-text'), timeoutMs:180_000, finishOnTurn:true,
    instructions:'你在核对一张图片上的字。只照图抄，不猜、不改、不补。', prompt:`图上应该有下面这几条字。逐条在图上找最接近的那处，照图逐字抄出来（符号、上下标照样写，上标用 ^ 加数字也行）；找不到写空字符串。另外列出图上其他能读出来的字。\n${JSON.stringify(required)}`,
    schema:{type:'object', additionalProperties:false, required:['items', 'others'], properties:{items:{type:'array', items:{type:'object', additionalProperties:false, required:['required', 'seen'], properties:{required:{type:'string'}, seen:{type:'string'}}}}, others:{type:'array', items:{type:'string'}}}}});
  if (r.failed || !r.result) throw new Error(`读字没成：${r.failed || '没交回结果'}`);
  return {items:r.result.items, others:r.result.others || []};
}

/** 一张图：生成 →（有准确文字）读字比对 → 不对重生一次。 */
async function runOne(item, index) {
  const started = Date.now(), exact = (item.exact_text || []).map(t => String(t).trim()).filter(Boolean);
  // 11/26：生图不做看图核对（Codex 生图不照搬参考图里的东西，核了只会少附参考图、画风变弱），照旧按题材挑（和线上一样，不跳过“不宜当参考”的）
  const ref = pickStyleRef(item.shot_id, item.case_shot_id || null, {keepUnfit:true}), {refs:appearance} = resolveAppearance(item.appearance, productOrNull());
  const prompt = imagePrompt({prompt:item.prompt, exactText:exact, textCarrier:item.text_carrier || '', ref, appearance, rules:imageRules(), lead:originalityLead()});
  const refFiles = [...appearance.map(a => a.file), ...(ref.file ? [ref.file] : [])], attempts = []; // 顺序和提示词里写的一样：外观参考在前，画风参考在后
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const dir = path.join(tmp(), `${item.shot_id}-${Date.now()}-${index}-${attempt}`), m = await mock();
    const got = m ? await m.generate({prompt, refFile:ref.file || null, refFiles, dir}) : await codexImage({prompt, refFiles, dir});
    if (!got.ok) { attempts.push({第几次:attempt, 结果:'没画出图', 原因:got.error}); continue; }
    if (!exact.length) return {ok:true, file:got.file, prompt, ref, appearance, exact, attempts:[...attempts, {第几次:attempt, 结果:'画好了'}], seconds:(Date.now() - started) / 1000};
    let read;
    try { read = await readText(got.file, exact, dir); } catch (error) { attempts.push({第几次:attempt, 结果:'读字没成', 原因:error.message, file:got.file}); continue; }
    const check = textCheck(exact, read.items);
    attempts.push({第几次:attempt, 结果:check.通过 ? '字对上了' : '字对不上', 核对:check.逐条, ...(read.others?.length ? {图上别的字:read.others} : {}), file:got.file});
    if (check.通过) return {ok:true, file:got.file, prompt, ref, appearance, exact, check, others:read.others || [], attempts, seconds:(Date.now() - started) / 1000};
  }
  return {ok:false, prompt, ref, appearance, exact, attempts, seconds:(Date.now() - started) / 1000};
}
const productOrNull = () => { try { return product(); } catch { return null; } };

/** 一张画完：存图、存成这一镜的画面（不是叠层的），返回给 collect_images 的一条和拼图里的一格。 */
function finalize(it, r, i) {
  const id = `img-${it.shot_id}-${Date.now().toString(36)}-${i}`, base = {shot:it.shot_id, 用时秒:Math.round(r.seconds), 参考图:r.ref.caseShotId ? `${r.ref.caseShotId}（${r.ref.why}）` : r.ref.why, 过程:r.attempts.map(({file, ...a}) => a)};
  const refInfo = {...(r.ref.checks?.length ? {styleRefChecks:r.ref.checks} : {}), ...(r.appearance?.length ? {appearance:r.appearance.map(a => ({id:a.id, what:a.what}))} : {})};
  appendLog('images.jsonl', {imageId:r.ok ? id : null, shotId:it.shot_id, ok:r.ok, seconds:+r.seconds.toFixed(1), attempts:r.attempts.length, exactText:r.exact, textCheck:r.check?.逐条 || null, styleRef:r.ref.caseShotId, asLayer:Boolean(it.as_layer), ...refInfo});
  if (!r.ok) {
    const last = r.attempts.map(a => a.file).filter(Boolean).at(-1);
    return {out:{...base, 结果:'失败', 说明:r.exact.length ? '两次都没把字画对（或没画出来），这一镜画面没动：换个写法（字少一点、写大一点、换个 text_carrier）再生，或改用素材、包装大字' : '两次都没画出图'},
      cell:last ? {file:frameAt(last, 0, path.join(tmp(), `${id}-fail.jpg`), 640), label:`${it.shot_id} 失败（最后一张）`} : null};
  }
  const file = stateFile('media', 'images', `${id}${path.extname(r.file) || '.png'}`);
  fs.mkdirSync(path.dirname(file), {recursive:true}); fs.copyFileSync(r.file, file);
  const record = {id, shotId:it.shot_id, file, prompt:it.prompt, sentPrompt:r.prompt, exactText:r.exact, textCheck:r.check?.逐条 || null, othersOnImage:r.others || [], caseShotId:r.ref.caseShotId, styleRefWhy:r.ref.why, asLayer:Boolean(it.as_layer), why:it.why, seconds:+r.seconds.toFixed(1), at:new Date().toISOString(), ...refInfo};
  writeState(`images/${id}.json`, record);
  if (!it.as_layer) {
    const before = readState(`visuals/${it.shot_id}.json`);
    writeState(`visuals/${it.shot_id}.json`, {shotId:it.shot_id, kind:'image', file, imageId:id, prompt:it.prompt, exactText:r.exact, caseShotId:r.ref.caseShotId, styleRefWhy:r.ref.why, ...refInfo, why:it.why, fit:'cover', zoom:true, at:record.at,
      imageHistory:[...(before?.imageHistory || []), {imageId:id, file, at:record.at}], generationHistory:before?.generationHistory || [], previous:before ? {kind:before.kind, name:before.name || before.file} : null});
    appendLog('visuals.jsonl', {shotId:it.shot_id, kind:'image', imageId:id, why:it.why});
  }
  return {out:{...base, 结果:'成功', 图片编号:id, ...(r.appearance?.length ? {外观素材:r.appearance.map(a => a.id)} : {}), 用在:it.as_layer ? '只存成图片（叠层用）' : '这一镜的主画面', ...(r.check ? {字:'逐字核对通过'} : {}), ...(r.others?.length ? {图上别的字:r.others} : {})},
    cell:{file:frameAt(file, 0, path.join(tmp(), `${id}.jpg`), 640), label:`${it.shot_id} ${it.as_layer ? '叠层图' : '主画面'} ${id}`}};
}

// ---- 排队画（这个工具进程里）：在途的记进 state/image-jobs.json ----
const JOBS_FILE = 'image-jobs.json', jobs = new Map(), queue = [];
// collect_images 默认最多等多久：生一张图约 1 分钟，有准确文字要读字核对、可能重生一次，一批最慢 4–5 分钟；等满就先返回，不卡住导演
const DEFAULT_WAIT = 300;
let running = 0, seq = 0, wake = null;
const persist = () => writeState(JOBS_FILE, Object.fromEntries([...jobs.entries()].map(([k, j]) => [k, {shotId:j.item.shot_id, asLayer:Boolean(j.item.as_layer), status:j.status, pid:process.pid, submittedAt:j.submittedAt, finishedAt:j.finishedAt || null, collected:j.collected}])));
// 上一个进程没画完的：进程已经没了，标成丢了（收的时候交回，重交）
for (const [k, j] of Object.entries(readState(JOBS_FILE) || {})) {
  if (['queued', 'running'].includes(j.status) && j.pid !== process.pid) { let alive = false; try { process.kill(j.pid, 0); alive = true; } catch {} if (!alive) jobs.set(k, {item:{shot_id:j.shotId, as_layer:j.asLayer}, status:'lost', submittedAt:j.submittedAt, collected:false}); }
}
// v3.0 结果信箱：画完一张（成功或失败）马上投一份到 state/inbox/，subagents.wait 统一收
function postImage(key, j) {
  try { postInbox({kind:'image', id:key, shot:j.item?.shot_id, text:j.result?.out || {shot:j.item?.shot_id, 结果:j.status}, images:j.result?.cell ? [j.result.cell] : []}); } catch (error) { console.error('投结果信箱出错', error.message); }
}
function pump() {
  while (running < CONCURRENCY() && queue.length) {
    const key = queue.shift(), j = jobs.get(key); j.status = 'running'; running += 1; persist();
    runOne(j.item, j.index).then(r => { const f = finalize(j.item, r, j.index); j.result = f; j.status = r.ok ? 'done' : 'failed'; })
      .catch(error => { j.result = {out:{shot:j.item.shot_id, 结果:'失败', 说明:`出错：${error.message}`}, cell:null}; j.status = 'failed'; })
      .finally(() => { j.finishedAt = new Date().toISOString(); running -= 1; persist(); postImage(key, j); wake?.(); pump(); });
  }
}
const inflight = () => [...jobs.values()].filter(j => ['queued', 'running'].includes(j.status));

const itemSchema = {type:'object', properties:{shot_id:{type:'string'},
  prompt:{type:'string', description:'画面描述（照分镜这一镜的画面设计写：主体、动作、景别机位、场景、光线色调、画风）；人物不露正脸（分镜写了脸是重点的，写明要看清脸上哪一处）；不提明星字眼（连否定也不写）；形象写原创通用的样子，不描写会让人联想到现成作品、角色、名人、赛事、品牌的特征；不要写“文字”“标题”这类要求，要出现的字放 exact_text'},
  case_shot_id:{type:'string', description:'从案例哪一镜起选画风参考（不给就用分镜里引的那一镜）；代码按本镜题材定最后附哪张，和生成视频同一规则'},
  exact_text:{type:'array', items:{type:'string'}, description:'画面上必须一字不差的字（这一镜要观众看清的那几个字和数），生成后代码逐字核对；不需要就不给（画面里就不出现可读的字）'},
  text_carrier:{type:'string', description:'给了 exact_text 就要写：字写在画面里的什么东西上（按这一镜的场景写，代码拼进提示词）'},
  appearance:APPEARANCE_PARAM,
  as_layer:{type:'boolean', description:'true：只存成一张图（返回图片编号），给 footage.place（kind=layers） 叠在别的画面上用，不替换这一镜的主画面'},
  why:{type:'string', description:'这镜文案意图 → 用的哪条映射 → 为什么用生图、怎么画'}}, required:['shot_id', 'prompt', 'why']};

export const TOOLS = [
  {name:'generate_images', description:'内容长（参数超过约 3000 字）就分几次交，短的一次交完（v2.9.52）。图片生成（本机 Codex 自带生图，约 1 分钟一张，同时画几张有上限）：交了马上返回，不用在这里等；图在后台排队画，画完自动存成这一镜的画面，用 subagents.wait 收结果（看图、看失败原因）。适合生成视频做不出来的——画面上要有准确的字（写在画面里某个实物上，载体用 text_carrier 写；生成后代码逐字核对，对不上自动重生一次，再不对交回给你）、需要定格看清的画面、画风统一的单张。附的画风参考图和生成视频同一规则（按本镜题材选案例镜头，去字、人脸重度模糊）。出图后存成这一镜的画面（类型“图片”，合成时整镜匀速缓推，不抖）；as_layer=true 只存成图片，用 footage.place（kind=layers） 叠到别的画面上。证据分两类：公开知识（原理、成分、公式、题目和解法、公开研究数据）可以生成示意，准确的字和数可以写进画面；品牌私有的（本品实测数据、证书、获奖、好评、销量、讲师资历、真人前后对比）只能来自产品资料和客户素材，没有素材就用包装大字或数据卡讲，不生成像证明的载体（报告、截图、证书、前后对比照）冒充。画面里出现本品实物、包装这类私有外观的，在 appearance 点名产品资料登记的外观素材编号，没有参考图的不生成。',
    inputSchema:{type:'object', properties:{items:{type:'array', items:itemSchema, maxItems:24}}, required:['items']},
    run: async ({items}) => {
      for (const it of items) shotOf(it.shot_id);
      // v3.2 私有外观：点名了却没有参考图，交的时候就拒（不画）
      const refused = [];
      items = items.filter(it => { const look = resolveAppearance(it.appearance, productOrNull()); if (look.problems.length) refused.push({shot:it.shot_id, 原因:refusalText(look.problems)}); return !look.problems.length; });
      if (!items.length) return {已交:0, 被拒:refused};
      const keys = items.map((it, i) => { const key = `${it.shot_id}#${++seq}`; jobs.set(key, {item:it, index:seq, status:'queued', submittedAt:new Date().toISOString(), collected:false}); queue.push(key); return key; });
      persist(); pump();
      return {已交:items.length, 编号:keys, ...(refused.length ? {被拒:refused} : {}), 在画:running, 排队:queue.length, 同时画最多:CONCURRENCY(), 说明:'图在后台画（约 1 分钟一张），画完自动存成这一镜的画面；先去做别的（交 Seedance、叠层、素材），回头用 subagents.wait 收'};
    }},
  {name:'collect_images', description:'收生图结果：等到至少有一张画完（或者没有在画的了、或者等满 wait_seconds）就返回这期间画完的几张——成功的附图（主画面已经存好，叠层图给了图片编号），失败的写原因；进程中断丢了的也列出来，重交就行。',
    inputSchema:{type:'object', properties:{wait_seconds:{type:'integer', description:'最多等多少秒；不给就等到有画完的、或者等满默认的几分钟（一批图一般几分钟内画完）；只想看看有没有画完的给 0'}}},
    run: async ({wait_seconds = DEFAULT_WAIT}) => {
      const deadline = Date.now() + Math.max(0, wait_seconds) * 1000;
      const fresh = () => [...jobs.entries()].filter(([, j]) => ['done', 'failed', 'lost'].includes(j.status) && !j.collected);
      while (!fresh().length && inflight().length && Date.now() < deadline) await new Promise(resolve => { wake = resolve; setTimeout(resolve, Math.min(5000, Math.max(50, deadline - Date.now()))); });
      const out = [], sheet = [];
      for (const [, j] of fresh()) {
        j.collected = true;
        if (j.status === 'lost') { out.push({shot:j.item.shot_id, 结果:'丢了', 说明:'画图的工具进程中断了，这张没画完：重交'}); continue; }
        out.push(j.result.out); if (j.result.cell) sheet.push(j.result.cell);
      }
      persist();
      const text = {这次收到:out, 还在画:inflight().filter(j => j.status === 'running').map(j => j.item.shot_id), 还在排队:inflight().filter(j => j.status === 'queued').map(j => j.item.shot_id), ...(!out.length && !inflight().length ? {说明:'没有在画的图'} : {})};
      return sheet.length ? withImages(text, [{file:contactSheet(sheet, path.join(tmp(), `collect-${Date.now()}.jpg`), {cols:3, width:520, title:'这次画完的图'})}]) : text;
    }},
];
serve({name:'images', tools:TOOLS});
