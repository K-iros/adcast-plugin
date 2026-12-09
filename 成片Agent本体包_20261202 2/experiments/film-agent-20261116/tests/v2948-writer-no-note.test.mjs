// 单测（v2.9.48，用户 11/24 定“整份去掉”）：脚本写手存稿后不再写「脚本拆解与自查」笔记，交付只回一句存好了第几版；自查照旧做，不写成文档；写手不开 save_doc。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const role = fs.readFileSync(path.join(ROOT, 'roles/subagents/script-writer.md'), 'utf8');
const writer = JSON.parse(fs.readFileSync(path.join(ROOT, 'environment.json'), 'utf8')).subagents['script-writer'];

test('写手的说明里不再要求存「脚本拆解与自查」笔记，交付只回一句存好了第几版；自查照旧做', () => {
  assert.doesNotMatch(role, /脚本拆解与自查|save_doc/u);
  assert.match(role, /最后只回一句：存好了第几版/u);
  assert.match(role, /## 第三步：自查/u, '自查那一步还在');
  assert.doesNotMatch(writer.output, /脚本拆解与自查|save_doc/u);
  assert.ok(!(writer.expose?.workspace || []).includes('save_doc'), '写手不开 save_doc');
});
