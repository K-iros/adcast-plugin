// 生成视频用的是哪个模型（3040/3050「模型 / API」里设的；和 3050 生成库 readSeedanceSettings 读同一份设置文件），以及这个模型单段能生成几秒。
// v3.0.4：生成视频换成阿里百炼万相 3.0 后，名字、价格说明按模型给。v3.0.6：单段秒数只认 3050 生成库一处（见 secondsRange）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {studioImport} from './env.mjs';

export const WAN_MODEL = 'wan3.0-video';
export const isWan = model => model === WAN_MODEL;

/** 现在设的生成视频模型：{model, label}。单测用假 Seedance（AGENT_SEEDANCE_MOCK）时照 Seedance；设置文件读不到也照 Seedance。 */
export function videoModel(env = process.env) {
  if (env.AGENT_SEEDANCE_MOCK) return {model:null, label:'Seedance'};
  const file = env.SEEDANCE_SETTINGS_FILE || (env.NODE_TEST_CONTEXT ? null : path.join(os.homedir(), 'Library', 'Application Support', 'montage-studio', 'seedance-settings.json'));
  try { const s = file ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; if (s?.model) return {model:s.model, label:s.label || s.model}; } catch { /* 读不到照 Seedance */ }
  return {model:null, label:'Seedance'};
}

/** 单段生成秒数（整数）只认一处：3050 生成库 seedanceTiming 实际收的范围（交生成时就是它校验）。用它的校验把 1–60 秒试一遍，得出最小、最大，这里不另写数。
 *  v3.0.4 曾按万相官方写成 2–30，可当时 3050 生成库对所有模型都只收 4–15（20261125-1237）。
 *  v3.2：按当前生成视频模型试（seedanceTiming(input, 秒, {model})，3050 按模型给范围：万相 2–30、其他 4–15）；缓存按模型分开存。
 *  lib：已经拿到的 3050 生成库；单测的假 Seedance 没有 seedanceTiming，照真的 3050 生成库。model 不给就用现在设的生成视频模型（videoModel）。 */
const cachedRange = new Map();
export async function secondsRange(lib = null, {model = undefined} = {}) {
  const m = model === undefined ? videoModel().model : model, key = m || '(默认)';
  if (cachedRange.has(key)) return cachedRange.get(key);
  const real = lib?.seedanceTiming ? lib : await studioImport('pipeline-studio/lib/seedance-video.mjs');
  const ok = d => { try { real.seedanceTiming({timeline:{fps:30, totalFrames:30}}, d, m ? {model:m} : {}); return true; } catch { return false; } };
  const fit = Array.from({length:60}, (_, i) => i + 1).filter(ok);
  if (!fit.length) throw new Error(`3050 生成库一个秒数都不收（模型 ${key}），查 pipeline-studio/lib/seedance-video.mjs 的 seedanceTiming`);
  const range = {min:fit[0], max:fit.at(-1)};
  cachedRange.set(key, range);
  return range;
}
/** 给 Agent 看的叫法：万相写“万相”，其余照旧写 Seedance。 */
export const videoName = model => (isWan(model) ? '万相' : 'Seedance');
