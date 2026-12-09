// 动态标签：把用户确认的新 label 安全追加到 ad-cast 的 config/tags.yaml。
// 只改数据文件，不改 Python 源码；写前备份、写后让 CLI 重新加载校验，失败自动回滚。
import fs from 'node:fs';
import path from 'node:path';
import {
  BASE_TAG_FIELDS,
  FIT_TAG_FIELDS,
  atomicWriteJson,
  atomicWriteText,
  ensureDir,
  readJson,
  sha256Text,
  stamp,
} from './adcast-paths.mjs';

export class TagError extends Error {
  constructor(code, message, { status = 400, hint = '' } = {}) {
    super(message);
    this.name = 'TagError';
    this.code = code;
    this.status = status;
    this.hint = hint;
  }
}

const FIELD_DIMENSION = {
  gender: 'demographic',
  age_band: 'demographic',
  role: 'social_role',
  body: 'appearance',
  hair: 'appearance',
  face_vibe: 'appearance',
  makeup: 'appearance',
  marks: 'appearance',
  category: 'fit',
  platform: 'fit',
  content_form: 'fit',
  selling_point: 'fit',
};

export function isTagField(field) {
  return Boolean(FIELD_DIMENSION[String(field || '')]);
}

export function dimensionFor(field) {
  const dimension = FIELD_DIMENSION[String(field || '')];
  if (!dimension) throw new TagError('INVALID_FIELD', `不支持的标签字段：${field}`, { status: 400 });
  return dimension;
}

export function labelIssue(label) {
  const text = String(label ?? '').trim();
  if (!text) return '标签不能为空';
  if (text.length > 24) return '标签最多 24 个字符';
  if (/[\u0000-\u001f\u007f]/u.test(text)) return '标签不能包含换行或控制字符';
  return '';
}

export function tagIdFor(field, label, length = 8) {
  return `custom_${field}_${sha256Text(`${field}:${label}`).slice(0, length)}`;
}

export function yamlTagLine({ tagId, dimension, field, label, promptPhrase }) {
  return `  - {tag_id: ${JSON.stringify(tagId)}, dimension: ${JSON.stringify(dimension)}, field: ${JSON.stringify(
    field,
  )}, label: ${JSON.stringify(label)}, prompt_phrase: ${JSON.stringify(promptPhrase)}}`;
}

function fieldLabels(catalog, field) {
  if (BASE_TAG_FIELDS.includes(field)) return catalog?.base?.[field] || [];
  if (FIT_TAG_FIELDS.includes(field)) return catalog?.fit?.[field] || [];
  return [];
}

export function createTagService({ paths, cli }) {
  const backupDir = path.join(paths.dataDir, 'adcast-tag-backups');
  const ledgerFile = path.join(paths.dataDir, 'adcast-custom-tags.json');
  const mainFile = path.join(paths.repo, 'config', 'tags.yaml');
  const pluginFile = path.join(paths.repo, 'adcast-plugin', 'config', 'tags.yaml');
  let chain = Promise.resolve();

  function uniqueTagId(text, field, label) {
    for (const length of [8, 12, 16, 20, 24]) {
      const id = tagIdFor(field, label, length);
      if (!text.includes(`tag_id: ${JSON.stringify(id)}`) && !text.includes(`tag_id: ${id}`)) return id;
    }
    return `custom_${field}_${Date.now().toString(16)}`;
  }

  function backup(file, prefix) {
    if (!fs.existsSync(file)) return '';
    ensureDir(backupDir);
    const dest = path.join(backupDir, `${prefix}-${stamp()}.yaml`);
    fs.copyFileSync(file, dest);
    return dest;
  }

  function readLedger() {
    const data = readJson(ledgerFile, null);
    return data && Array.isArray(data.entries) ? data : { entries: [] };
  }

  function writeLedger(entry) {
    const ledger = readLedger();
    const index = ledger.entries.findIndex((item) => item.field === entry.field && item.label === entry.label);
    if (index >= 0) ledger.entries[index] = { ...ledger.entries[index], ...entry };
    else ledger.entries.push(entry);
    atomicWriteJson(ledgerFile, ledger);
  }

  function mirrorPlugin(line, tagId) {
    try {
      if (!fs.existsSync(pluginFile)) return false;
      const text = fs.readFileSync(pluginFile, 'utf8');
      if (text.includes(`tag_id: ${JSON.stringify(tagId)}`) || text.includes(`tag_id: ${tagId}`)) return false;
      backup(pluginFile, 'plugin-tags');
      atomicWriteText(pluginFile, `${text}${text.endsWith('\n') ? '' : '\n'}${line}\n`);
      return true;
    } catch {
      return false;
    }
  }

  function addInner({ field, label, promptPhrase }) {
    const cleanField = String(field || '').trim();
    const cleanLabel = String(label || '').trim();
    const issue = labelIssue(cleanLabel);
    if (issue) throw new TagError('INVALID_LABEL', issue, { status: 400 });
    if (!isTagField(cleanField)) throw new TagError('INVALID_FIELD', `不支持的标签字段：${cleanField}`, { status: 400 });
    const phrase = String(promptPhrase || cleanLabel).trim();
    if (!phrase || phrase.length > 80 || /[\u0000-\u001f\u007f]/u.test(phrase)) {
      throw new TagError('INVALID_LABEL', 'prompt 短语不合法（1–80 字，不能有换行）', { status: 400 });
    }

    const before = cli.getCatalog({ force: true });
    if (fieldLabels(before, cleanField).includes(cleanLabel)) {
      return { added: false, tag: { field: cleanField, label: cleanLabel, tagId: null }, catalog: before };
    }

    if (!fs.existsSync(mainFile)) {
      throw new TagError('TAGS_FILE_MISSING', `找不到标签文件：${mainFile}`, {
        status: 500,
        hint: '检查 environment.windows.json 的 adcast.repo',
      });
    }
    const text = fs.readFileSync(mainFile, 'utf8');
    const dimension = dimensionFor(cleanField);
    const tagId = uniqueTagId(text, cleanField, cleanLabel);
    const line = yamlTagLine({ tagId, dimension, field: cleanField, label: cleanLabel, promptPhrase: phrase });
    const fileBackup = backup(mainFile, 'tags');

    atomicWriteText(mainFile, `${text}${text.endsWith('\n') ? '' : '\n'}${line}\n`);
    let catalog;
    try {
      catalog = cli.getCatalog({ force: true });
      if (!fieldLabels(catalog, cleanField).includes(cleanLabel)) {
        throw new Error('新标签没有出现在 CLI 目录里');
      }
    } catch (error) {
      if (fileBackup && fs.existsSync(fileBackup)) {
        try {
          atomicWriteText(mainFile, fs.readFileSync(fileBackup, 'utf8'));
        } catch {
          /* ignore */
        }
      }
      cli.getCatalog({ force: true });
      throw new TagError('TAG_WRITE_FAILED', `标签写入后校验失败，已恢复原文件：${error.message}`, {
        status: 500,
      });
    }

    const mirrored = mirrorPlugin(line, tagId);
    writeLedger({
      field: cleanField,
      label: cleanLabel,
      tagId,
      promptPhrase: phrase,
      createdAt: new Date().toISOString(),
      mirrored,
    });
    return {
      added: true,
      tag: { field: cleanField, label: cleanLabel, tagId },
      catalog,
    };
  }

  function addManyInner(entries) {
    if (!Array.isArray(entries) || !entries.length) {
      return { added: [], existing: [], catalog: cli.getCatalog() };
    }
    const normalized = [];
    const seen = new Set();
    for (const entry of entries) {
      const cleanField = String(entry?.field || '').trim();
      const cleanLabel = String(entry?.label || '').trim();
      const issue = labelIssue(cleanLabel);
      if (issue) throw new TagError('INVALID_LABEL', issue, { status: 400 });
      if (!isTagField(cleanField)) throw new TagError('INVALID_FIELD', `不支持的标签字段：${cleanField}`, { status: 400 });
      const phrase = String(entry?.promptPhrase || cleanLabel).trim();
      if (!phrase || phrase.length > 80 || /[\u0000-\u001f\u007f]/u.test(phrase)) {
        throw new TagError('INVALID_LABEL', 'prompt 短语不合法（1–80 字，不能有换行）', { status: 400 });
      }
      const key = `${cleanField}:${cleanLabel}`;
      if (seen.has(key)) continue;
      seen.add(key);
      normalized.push({ field: cleanField, label: cleanLabel, promptPhrase: phrase });
    }

    const before = cli.getCatalog({ force: true });
    const existing = [];
    const toAdd = [];
    for (const entry of normalized) {
      if (fieldLabels(before, entry.field).includes(entry.label)) existing.push({ field: entry.field, label: entry.label, tagId: null });
      else toAdd.push(entry);
    }
    if (!toAdd.length) return { added: [], existing, catalog: before };

    if (!fs.existsSync(mainFile)) {
      throw new TagError('TAGS_FILE_MISSING', `找不到标签文件：${mainFile}`, {
        status: 500,
        hint: '检查 environment.windows.json 的 adcast.repo',
      });
    }
    let text = fs.readFileSync(mainFile, 'utf8');
    const lines = [];
    const added = [];
    for (const entry of toAdd) {
      const dimension = dimensionFor(entry.field);
      const tagId = uniqueTagId(text, entry.field, entry.label);
      const line = yamlTagLine({ tagId, dimension, field: entry.field, label: entry.label, promptPhrase: entry.promptPhrase });
      text = `${text}${text.endsWith('\n') ? '' : '\n'}${line}\n`;
      lines.push({ line, tagId, ...entry });
      added.push({ field: entry.field, label: entry.label, tagId });
    }
    const fileBackup = backup(mainFile, 'tags');
    atomicWriteText(mainFile, text);

    let catalog;
    try {
      catalog = cli.getCatalog({ force: true });
      for (const entry of added) {
        if (!fieldLabels(catalog, entry.field).includes(entry.label)) {
          throw new Error(`新标签 ${entry.field}=${entry.label} 没有出现在 CLI 目录里`);
        }
      }
    } catch (error) {
      if (fileBackup && fs.existsSync(fileBackup)) {
        try {
          atomicWriteText(mainFile, fs.readFileSync(fileBackup, 'utf8'));
        } catch {
          /* ignore */
        }
      }
      cli.getCatalog({ force: true });
      throw new TagError('TAG_WRITE_FAILED', `标签写入后校验失败，已恢复原文件：${error.message}`, { status: 500 });
    }

    for (const entry of lines) {
      const mirrored = mirrorPlugin(entry.line, entry.tagId);
      writeLedger({
        field: entry.field,
        label: entry.label,
        tagId: entry.tagId,
        promptPhrase: entry.promptPhrase,
        createdAt: new Date().toISOString(),
        mirrored,
      });
    }
    return { added, existing, catalog };
  }

  function addMany(entries) {
    const run = chain.then(() => addManyInner(entries));
    chain = run.catch(() => {});
    return run;
  }

  async function add(body) {
    const result = await addMany([body]);
    return { added: Boolean(result.added.length), tag: result.added[0] || result.existing[0] || null, catalog: result.catalog };
  }

  function customIndex(catalog) {
    const ledger = readLedger();
    const out = { base: {}, fit: {} };
    for (const entry of ledger.entries) {
      if (!isTagField(entry.field)) continue;
      const list = fieldLabels(catalog, entry.field);
      if (!list.includes(entry.label)) continue;
      const bucket = BASE_TAG_FIELDS.includes(entry.field) ? out.base : out.fit;
      if (!bucket[entry.field]) bucket[entry.field] = [];
      if (!bucket[entry.field].includes(entry.label)) bucket[entry.field].push(entry.label);
    }
    return out;
  }

  function version() {
    try {
      return sha256Text(fs.readFileSync(mainFile, 'utf8')).slice(0, 16);
    } catch {
      return '';
    }
  }

  return { add, addMany, customIndex, version, mainFile, pluginFile };
}
