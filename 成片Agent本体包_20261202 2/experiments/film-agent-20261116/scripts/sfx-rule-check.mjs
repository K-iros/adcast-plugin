// 音效规则检查：拿一条运行最后合并的成片稿，按 v2.8 的规则（同一个音效全片最多 2 次、相邻不同）重排一遍，打印改前改后。只读，不改运行目录。
//   node scripts/sfx-rule-check.mjs <运行目录名> [--out <写改后合并稿的文件>]
import fs from 'node:fs';
import path from 'node:path';
import {readSfxCatalog, applyFilmSfxRule} from '../tools/lib/sfx-rule.mjs';
import {studio} from '../tools/lib/env.mjs';

const runDir = path.resolve('runs', process.argv[2] || '');
const out = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : null;
const project = JSON.parse(fs.readFileSync(path.join(runDir, 'state', 'studio-project.json'), 'utf8'));
const film = JSON.parse(fs.readFileSync(path.join(runDir, 'state', 'film.json'), 'utf8')).versions.at(-1);
const cached = path.join(runDir, 'state', 'render-cache', project.projectId, `${film.version}.authoring.json`);
const projectDir = path.join(studio().root, 'multi-shot-projects', project.projectId);
const mergedFile = fs.existsSync(cached) ? cached : path.join(projectDir, 'runtime', 'authoring.multi-shot.v1.json');
const merged = JSON.parse(fs.readFileSync(mergedFile, 'utf8'));
const receiptFile = path.join(projectDir, 'runtime', 'merge-receipt.json');
const receipt = fs.existsSync(receiptFile) ? JSON.parse(fs.readFileSync(receiptFile, 'utf8')).soundSelection : null;
const result = applyFilmSfxRule(merged, await readSfxCatalog(), receipt);
if (out) { fs.mkdirSync(path.dirname(out), {recursive:true}); fs.writeFileSync(out, JSON.stringify(merged, null, 1)); }
console.log(JSON.stringify({成片:`${film.version}（${path.relative(runDir, mergedFile)}）`, 情绪来自:receipt ? '3050 合并回执' : '音效自己的情绪标签', ...result}, null, 1));
