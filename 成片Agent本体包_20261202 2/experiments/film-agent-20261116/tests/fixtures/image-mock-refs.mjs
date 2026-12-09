// 单测用的假生图（v3.2）：和 image-mock.mjs 一样出一张纯色图，另把附了哪几张图（refFiles，按顺序）写进 refs.json；读字照 image-mock.mjs。
import fs from 'node:fs';
import path from 'node:path';
import {generate as base} from './image-mock.mjs';
export {readText} from './image-mock.mjs';
export async function generate({prompt, refFile, refFiles = [], dir}) {
  const got = await base({prompt, refFile, dir});
  fs.writeFileSync(path.join(dir, 'refs.json'), JSON.stringify(refFiles));
  return got;
}
