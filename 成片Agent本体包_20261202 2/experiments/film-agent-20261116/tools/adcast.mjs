// 口播角色资产工具：素材库 / 角色库 / 角色生产 / 选角+prompt / 参考图生图。
// 真正的业务在 ../ad-casting-agent 的 Python CLI（src.adcast）；这里只做 MCP 壳、参数校验、
// 每部片独立 workspace、把图片以 MCP image 内容交回给导演看。模型不执行 shell，spawn 在宿主 Python 里做。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {serve, withImages} from './lib/mcp.mjs';
import {FILM_DIR, env, task, shotOf, stateFile, writeState, readState, appendLog} from './lib/env.mjs';
import {findClip, fileOf, hasLibrary, NO_LIBRARY} from './lib/footage-lib.mjs';

const ROOT_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const resolveInput = file => (!file ? file : path.isAbsolute(file) ? file : path.join(ROOT_DIR, file));

const cfg = () => env().adcast || {};
const REPO = () => process.env.ADCAST_REPO || cfg().repo || 'D:/Work/bilibili/ad-casting-agent';
const PY = () => {
  const candidates = [
    process.env.ADCAST_PYTHON,
    cfg().python,
    path.join(REPO(), '.venv/Scripts/python.exe'),
    path.join(REPO(), '.venv/bin/python'),
  ].filter(Boolean);
  return candidates.find(file => fs.existsSync(file)) || (process.platform === 'win32' ? 'python' : 'python3');
};
const WS = () => process.env.ADCAST_WORKSPACE || path.join(FILM_DIR, 'adcast-workspace');
const ART = () => process.env.ADCAST_ARTIFACTS_DIR || path.join(FILM_DIR, 'state', 'adcast-artifacts');
const URL_PREFIX = '/artifacts';

function runCli(command, extra = [], {timeout = 300_000} = {}) {
  const args = ['-m', 'src.adcast.cli', '--workspace', WS(), '--artifacts-dir', ART(), '--artifacts-url-prefix', URL_PREFIX, '--json', command, ...extra];
  const result = spawnSync(PY(), args, {
    cwd: REPO(),
    env: {...process.env, PYTHONPATH: REPO()},
    encoding: 'utf8',
    timeout,
    maxBuffer: 20 * 1024 * 1024,
  });
  if (result.error) throw new Error(`adcast CLI 启动失败：${result.error.message}（检查 ADCAST_REPO / ADCAST_PYTHON）`);
  const out = (result.stdout || '').trim();
  if (!out) {
    const err = (result.stderr || '').trim().slice(-1200);
    throw new Error(`adcast CLI 没有输出 JSON${err ? `：${err}` : ''}`);
  }
  try {
    return JSON.parse(out);
  } catch {
    const err = (result.stderr || '').trim().slice(-1200);
    throw new Error(`adcast CLI 输出不是 JSON：${out.slice(0, 800)}${err ? `\n${err}` : ''}`);
  }
}

function ensureWorkspace() {
  const file = path.join(WS(), 'adcast.json');
  if (fs.existsSync(file)) return;
  const payload = runCli('workspace', ['init', '--name', path.basename(FILM_DIR)]);
  if (!payload.ok) throw new Error(`adcast workspace 初始化失败：${payload.error?.message || '未知错误'}`);
}

function tagArgs(tags) {
  const args = [];
  for (const [field, value] of Object.entries(tags || {})) {
    for (const item of Array.isArray(value) ? value : [value]) args.push('--tag', `${field}=${item}`);
  }
  return args;
}

function jsonArgs(flag, value) {
  return value && typeof value === 'object' ? [flag, JSON.stringify(value)] : [];
}

function imageFiles(payload) {
  const found = [];
  const add = file => {
    if (!file) return;
    const full = path.isAbsolute(file) ? file : path.join(WS(), file);
    if (fs.existsSync(full) && !found.includes(full)) found.push(full);
  };
  const data = payload?.data || {};
  const lists = [data.reference_images, data.referenceImages, data.characters?.flatMap?.(c => c.reference_images || []) || [], data.generated_assets, data.asset ? [data.asset] : [], data.image ? [data.image] : [], data.film_file ? [{local_path: data.film_file}] : []];
  for (const list of lists) for (const item of list || []) add(item?.local_path || item?.path);
  if (!found.length) add(data.source?.path);
  return found.slice(0, 4);
}

function present(payload) {
  const files = imageFiles(payload);
  if (!files.length) return payload;
  return withImages(JSON.stringify(payload, null, 1), files.map((file, i) => ({file, label: i === 0 ? 'adcast 参考/生成图' : `adcast 图 ${i + 1}`})));
}

const action = (values, extra = {}) => ({type: 'string', enum: values, ...extra});
const filterProps = {
  gender: {type: 'string', description: '如 女 / 男'},
  age_band: {type: 'string', description: '如 25-30'},
  role: {type: 'string', description: '如 职场白领'},
  query: {type: 'string', description: '一句话/关键词搜索：匹配名字、描述、基础标签'},
  limit: {type: 'integer', minimum: 1, maximum: 100},
};

export const TOOLS = [
  {name: 'adcast_material_library', description: '口播角色素材库：add 入库（图片，或视频+timestamp 抽一帧；也可给客户素材库 clip_id），手填基础标签 gender/age_band/role/body/hair/face_vibe/makeup/marks；按文件/参考图哈希去重；list/get/archive 查询。不含 performance/styling 标签。',
    inputSchema: {type: 'object', properties: {
      action: action(['add', 'list', 'get', 'archive', 'catalog']),
      file: {type: 'string', description: '本地图片或视频绝对路径（add 必填；或用 clip_id）'},
      clip_id: {type: 'string', description: '客户素材库 clipId/文件名；给了就忽略 file；视频仍需 timestamp'},
      timestamp: {type: 'number', description: '视频抽帧时间点（秒）；图片不要给'},
      tags: {type: 'object', description: '基础标签：gender/age_band/role 必填，body/hair/face_vibe/makeup/marks 可选；值用标签中文名或 tag_id'},
      fit: {type: 'object', description: '品类等匹配元数据：category/platform/content_form/selling_point'},
      name: {type: 'string'}, notes: {type: 'string'}, merge_tags: {type: 'boolean'},
      id: {type: 'string'}, status: {type: 'string', enum: ['active', 'archived']},
      ...filterProps,
    }, required: ['action']},
    run: async args => {
      ensureWorkspace();
      if (args.action === 'add') {
        let file = args.file;
        if (args.clip_id) {
          let clip = null;
          try { clip = hasLibrary() ? findClip(args.clip_id) : null; } catch { clip = null; }
          if (!clip) throw new Error(`${NO_LIBRARY}；或没有 clip ${args.clip_id}`);
          file = fileOf(clip);
          if (clip.kind === 'video' && args.timestamp == null) throw new Error('客户素材是视频：必须给 timestamp（秒）');
        }
        if (!file) throw new Error('add 需要 file 或 clip_id');
        const extra = ['add', '--file', resolveInput(file), ...(args.timestamp != null ? ['--timestamp', String(args.timestamp)] : []), ...tagArgs(args.tags), ...jsonArgs('--fit-json', args.fit)];
        if (args.name) extra.push('--name', args.name);
        if (args.notes) extra.push('--notes', args.notes);
        if (args.merge_tags) extra.push('--merge-tags');
        return present(runCli('materials', extra));
      }
      if (args.action === 'list') {
        const extra = ['list', '--limit', String(args.limit || 20)];
        if (args.status) extra.push('--status', args.status);
        if (args.query) extra.push('--query', args.query);
        for (const key of ['gender', 'age_band', 'role']) if (args[key]) extra.push(`--${key.replace('_', '-')}`, args[key]);
        return present(runCli('materials', extra));
      }
      if (args.action === 'get') return present(runCli('materials', ['get', '--id', args.id]));
      if (args.action === 'archive') return runCli('materials', ['archive', '--id', args.id]);
      if (args.action === 'catalog') return runCli('tags', ['catalog']);
      throw new Error(`未知 action：${args.action}`);
    }},
  {name: 'adcast_character_library', description: '口播角色库：list/get/update/archive/dedup/catalog。角色记录含基础标签、1–3 张参考图、identity_key/description、fit；不含 performance 标签。',
    inputSchema: {type: 'object', properties: {
      action: action(['list', 'get', 'update', 'archive', 'dedup', 'catalog']),
      id: {type: 'string', description: '角色 id，如 CH0001'},
      tags: {type: 'object', description: 'update 时替换基础标签'},
      fit: {type: 'object', description: 'update 时替换匹配元数据'},
      name: {type: 'string', description: 'update 时改显示名'},
      status: {type: 'string', enum: ['active', 'archived']},
      has_refs: {type: 'boolean'},
      ...filterProps,
    }, required: ['action']},
    run: async args => {
      ensureWorkspace();
      if (args.action === 'list') {
        const extra = ['list', '--limit', String(args.limit || 20)];
        if (args.status) extra.push('--status', args.status);
        if (args.query) extra.push('--query', args.query);
        for (const key of ['gender', 'age_band', 'role']) if (args[key]) extra.push(`--${key.replace('_', '-')}`, args[key]);
        if (args.has_refs) extra.push('--has-refs');
        return present(runCli('characters', extra));
      }
      if (args.action === 'get') return present(runCli('characters', ['get', '--id', args.id]));
      if (args.action === 'update') {
        const extra = ['update', '--id', args.id, ...tagArgs(args.tags), ...jsonArgs('--fit-json', args.fit)];
        if (args.name) extra.push('--name', args.name);
        return runCli('characters', extra);
      }
      if (args.action === 'archive') return runCli('characters', ['archive', '--id', args.id]);
      if (args.action === 'dedup') return runCli('characters', ['dedup']);
      if (args.action === 'catalog') return runCli('characters', ['catalog']);
      throw new Error(`未知 action：${args.action}`);
    }},
  {name: 'adcast_character_production', description: '角色生产：从 1–3 个素材或图片生成可复用口播角色；继承/覆盖基础标签、聚合 fit、按参考图集合去重；返回 character_id 和参考图。',
    inputSchema: {type: 'object', properties: {
      action: action(['produce']),
      materials: {type: 'array', items: {type: 'string'}, description: '素材 id，如 M0001；1–3 个'},
      images: {type: 'array', items: {type: 'string'}, description: '图片绝对路径；会先入库，需同时给 tags'},
      tags: {type: 'object', description: '基础标签；不给则继承第一个素材'},
      fit: {type: 'object'}, name: {type: 'string'}, merge_tags: {type: 'boolean'},
    }, required: ['action']},
    run: async args => {
      ensureWorkspace();
      if (args.action !== 'produce') throw new Error(`未知 action：${args.action}`);
      const extra = ['produce'];
      for (const id of args.materials || []) extra.push('--material', id);
      for (const file of args.images || []) extra.push('--image', resolveInput(file));
      extra.push(...tagArgs(args.tags), ...jsonArgs('--fit-json', args.fit));
      if (args.name) extra.push('--name', args.name);
      if (args.merge_tags) extra.push('--merge-tags');
      return present(runCli('characters', extra));
    }},
  {name: 'adcast_casting', description: '选角：brief/商品信息 → 规则打分 → 候选/选中角色 → 身份/场景/image prompt + 参考图，写入 AdCastingResult v1。空库返回 needs_character 和下一步命令；不伪造角色。',
    inputSchema: {type: 'object', properties: {
      action: action(['run', 'show', 'select', 'result']),
      brief_file: {type: 'string', description: 'brief .md/.txt 路径（推荐，长文本走文件）'},
      brief_text: {type: 'string'},
      product: {type: 'object', description: '商品信息：name/category/audience/selling_points/platform/content_form/scene 等'},
      script_text: {type: 'string'}, script_file: {type: 'string'},
      tags: {type: 'object', description: '选角约束：gender/age_band/role 等基础标签'},
      top_k: {type: 'integer', minimum: 1, maximum: 10}, strict: {type: 'boolean'},
      character: {type: 'string', description: '强制选择角色（run）；select 时必填'},
      run_id: {type: 'string', description: 'show/select/result 的 RUN id'},
      export: {type: 'string', description: 'result 导出路径'},
    }, required: ['action']},
    run: async args => {
      ensureWorkspace();
      if (args.action === 'run') {
        const extra = ['run'];
        if (args.brief_file) extra.push('--brief-file', resolveInput(args.brief_file));
        else if (args.brief_text) extra.push('--brief-text', args.brief_text);
        else throw new Error('run 需要 brief_file 或 brief_text');
        if (args.product && Object.keys(args.product).length) extra.push('--product-json', JSON.stringify(args.product));
        if (args.script_file) extra.push('--script-file', resolveInput(args.script_file));
        else if (args.script_text) extra.push('--script-text', args.script_text);
        extra.push(...tagArgs(args.tags));
        if (args.top_k) extra.push('--top-k', String(args.top_k));
        if (args.strict) extra.push('--strict');
        if (args.character) extra.push('--character', args.character);
        return present(runCli('casting', extra));
      }
      if (args.action === 'show') return present(runCli('casting', ['show', '--run', args.run_id]));
      if (args.action === 'select') return present(runCli('casting', ['select', '--run', args.run_id, '--character', args.character]));
      if (args.action === 'result') {
        const extra = ['result', '--run', args.run_id];
        if (args.export) extra.push('--export', args.export);
        return present(runCli('casting', extra));
      }
      throw new Error(`未知 action：${args.action}`);
    }},
  {name: 'adcast_image_generation', description: '参考图生图：用选中角色的 1–3 张参考图，Wan 2.5 i2i（异步）或 mock，生成竖屏角色图；先 generate（可 dry_run），submitted 后用 poll，禁止重复提交。图片落 artifacts 并返回路径/URL。',
    inputSchema: {type: 'object', properties: {
      action: action(['generate', 'poll', 'list', 'get']),
      run_id: {type: 'string', description: 'casting run 的 RUN id'},
      character: {type: 'string', description: '默认用结果里选中的角色'},
      prompt: {type: 'string', description: '覆盖 image prompt；不给用角色结果里的'},
      size: {type: 'string', description: '默认 960*1696（9:16）'},
      seed: {type: 'integer'}, provider: {type: 'string', enum: ['wan', 'mock']},
      wait_seconds: {type: 'number', description: '0=只提交；>0=最多等这么久'},
      dry_run: {type: 'boolean', description: '只看请求，不提交不花钱'},
      job_id: {type: 'string', description: 'poll/get 的任务 id'},
      shot_id: {type: 'string', description: '可选：把生成图存成这一镜的主画面（需要先切镜）'},
      as_layer: {type: 'boolean', description: 'true：只存成图片，给 footage.place(kind=layers) 叠层用，不改主画面'},
    }, required: ['action', 'run_id']},
    run: async args => {
      ensureWorkspace();
      if (args.action === 'generate') {
        if (task().paid === false && args.provider !== 'mock' && !args.dry_run) throw new Error('任务单 paid=false：真实生图关闭；只能 dry_run 或 provider=mock');
        const extra = ['generate', '--run', args.run_id];
        if (args.character) extra.push('--character', args.character);
        if (args.prompt) extra.push('--prompt', args.prompt);
        if (args.size) extra.push('--size', args.size);
        if (args.seed != null) extra.push('--seed', String(args.seed));
        if (args.provider) extra.push('--provider', args.provider);
        if (args.wait_seconds != null) extra.push('--wait-seconds', String(args.wait_seconds));
        if (args.dry_run) extra.push('--dry-run');
        const payload = runCli('images', extra);
        if (args.shot_id && payload.ok && payload.data?.status === 'generated' && payload.data?.asset?.local_path) {
          const shot = shotOf(args.shot_id);
          const id = `adcast-${payload.data.job_id}`;
          const source = payload.data.asset.local_path;
          const ext = path.extname(source) || '.png';
          const file = stateFile('media', 'images', `${id}${ext}`);
          fs.mkdirSync(path.dirname(file), {recursive: true});
          fs.copyFileSync(source, file);
          const at = new Date().toISOString();
          const before = readState(`visuals/${args.shot_id}.json`);
          writeState(`images/${id}.json`, {
            id, shotId: args.shot_id, file, prompt: payload.data.asset.prompt || '',
            exactText: [], textCheck: null, othersOnImage: [], caseShotId: null,
            styleRefWhy: 'adcast 角色参考图', asLayer: Boolean(args.as_layer),
            why: 'adcast 角色参考图', seconds: 0, at,
          });
          if (!args.as_layer) {
            writeState(`visuals/${args.shot_id}.json`, {
              shotId: args.shot_id, kind: 'image', file, imageId: id,
              prompt: payload.data.asset.prompt || '', why: 'adcast 角色参考图',
              fit: 'cover', zoom: true, at,
              imageHistory: [...(before?.imageHistory || []), {imageId: id, file, at}],
              generationHistory: before?.generationHistory || [],
              previous: before ? {kind: before.kind, name: before.name || before.file} : null,
            });
            appendLog('visuals.jsonl', {shotId: args.shot_id, kind: 'image', imageId: id, why: 'adcast'});
          }
          Object.assign(payload.data, {shot_id: args.shot_id, image_id: id, film_file: file, as_layer: Boolean(args.as_layer)});
        }
        return present(payload);
      }
      if (args.action === 'poll') {
        const extra = ['poll', '--run', args.run_id];
        if (args.job_id) extra.push('--job-id', args.job_id);
        if (args.wait_seconds != null) extra.push('--wait-seconds', String(args.wait_seconds));
        return present(runCli('images', extra));
      }
      if (args.action === 'list') return runCli('images', ['list', '--run', args.run_id]);
      if (args.action === 'get') return present(runCli('images', ['get', '--run', args.run_id, '--job-id', args.job_id]));
      throw new Error(`未知 action：${args.action}`);
    }},
];

serve({name: 'adcast', tools: TOOLS});
