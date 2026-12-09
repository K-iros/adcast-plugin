// 客户素材库的查找（素材工具、对照工具共用）。
import path from 'node:path';
import {env, task, readJson, resolveFromRoot} from './env.mjs';

const productFile = () => { const id = task().product || Object.keys(env().products || {})[0]; return resolveFromRoot(env().products[id].file); };
export const product = () => readJson(productFile());
// 产品资料没挂客户素材库（customerFootage.libraryDir）就是这次没有素材：找素材的工具直接说没有，不报代码错误（v3.1.3）
export const hasLibrary = () => Boolean(product().customerFootage?.libraryDir);
export const NO_LIBRARY = '这次没有客户素材库（产品资料里没挂素材库），没有素材可找';
export const libraryDir = () => { if (!hasLibrary()) throw new Error(NO_LIBRARY); return resolveFromRoot(product().customerFootage.libraryDir); };
export const catalog = () => (hasLibrary() ? readJson(path.join(libraryDir(), 'customer-footage', 'catalog.json'))?.clips || [] : []);
export const fileOf = clip => path.join(libraryDir(), 'customer-footage', 'originals', path.basename(clip.relativePath));
/** 按 clipId 或文件名找素材；找不到返回 null。 */
export const findClip = id => (id ? catalog().find(c => c.clipId === id || c.originalName === id) || null : null);
