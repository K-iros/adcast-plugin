// 私有外观（v3.2）：画面里出现品牌私有的东西（本品的实物和包装、App 界面、门店、具体真人），必须有真实参考才能生成；没有参考就不生成这类画面。
// 通用的东西（一片叶子、一团凝胶、皮肤、手机、书桌这类谁家都一样的）不算；生成一个“长得像本品”的替身也算私有外观。
// 产品资料登记在 appearance：[{id, what, file, note}]——id 编号（A1…），what 是什么，file 相对成片 Agent 根目录、或客户素材库（customerFootage.libraryDir）里的相对路径，note 说明。
// 生成视频、生图的每项用 appearance 点名这一镜要出现哪几件（填编号），代码按编号把参考图带上；点名了却没有参考图（编号不存在、文件不在），提交前拒绝，不花钱。
// 开工信息（产品资料.md、分镜画师和包装画师的开工材料、product.get_brief）都列这份清单：有参考图的列编号和是什么，没有的写明没有。
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {ROOT} from './env.mjs';

export const MAX_APPEARANCE = 9; // 3050 生成库一次最多带 9 张商品参考图
export const PRIVATE_RULE = '画面里出现品牌私有的东西（本品的实物和包装、App 界面、门店、具体真人），必须有真实参考才能生成；生成一个“长得像本品”的替身也算。通用的东西（谁家都一样的原料、皮肤、日常用品、场景）不算。';
export const NO_REF_ADVICE = '换成不出现它的画面：只拍使用场景或效果示意（不露出它）、用大字或数据卡讲，或者用客户素材';

const isImage = file => /\.(png|jpe?g|webp)$/iu.test(file);
/** 一件外观素材的本机文件：先按成片 Agent 根目录找，再按客户素材库目录找；找不到返回 null。 */
export function appearanceFile(item, p, root = ROOT) {
  const rel = String(item?.file || '').trim();
  if (!rel) return null;
  const tries = path.isAbsolute(rel) ? [rel] : [path.resolve(root, rel), ...(p?.customerFootage?.libraryDir ? [path.resolve(root, p.customerFootage.libraryDir, rel)] : [])];
  return tries.find(f => fs.existsSync(f) && fs.statSync(f).isFile() && isImage(f)) || null;
}

/** 产品资料里登记的外观素材，逐件标出有没有参考图。返回 [{id, what, note, file|null}]。 */
export function appearanceList(p, root = ROOT) {
  return (Array.isArray(p?.appearance) ? p.appearance : []).filter(x => x?.id).map(x => ({id:String(x.id), what:String(x.what || ''), note:String(x.note || ''), file:appearanceFile(x, p, root)}));
}

/** 给 Agent 看的清单（product.get_brief、产品资料.md）。 */
export function appearanceBrief(p, root = ROOT) {
  const list = appearanceList(p, root), have = list.filter(x => x.file), missing = list.filter(x => !x.file);
  return {规矩:PRIVATE_RULE,
    有参考图的:have.length ? have.map(x => ({编号:x.id, 是什么:x.what, ...(x.note ? {说明:x.note} : {})})) : '没有：本品没有登记带参考图的外观素材，画面里不生成本品实物、包装、App 界面、门店、具体真人',
    ...(missing.length ? {登记了但没有参考图的:missing.map(x => ({编号:x.id, 是什么:x.what, 说明:'参考图文件找不到，不能点名生成'}))} : {}),
    怎么用:'生成视频、生图时，这一镜画面里要出现哪件就在那一项的 appearance 填编号，代码把参考图一起交；没有参考图的私有外观不生成：' + NO_REF_ADVICE};
}

/** 开工材料里的一段（分镜画师、包装画师）。 */
export function appearanceMarkdown(p, root = ROOT) {
  const list = appearanceList(p, root), have = list.filter(x => x.file), missing = list.filter(x => !x.file);
  return ['## 私有外观（生成画面前看）', '', PRIVATE_RULE, '',
    have.length ? `有参考图的（生成时在 appearance 填编号，代码把参考图一起交）：\n${have.map(x => `- ${x.id}：${x.what}${x.note ? `（${x.note}）` : ''}`).join('\n')}` : '有参考图的：没有。画面里不生成本品实物、包装、App 界面、门店、具体真人。',
    ...(missing.length ? ['', `登记了但参考图文件找不到（不能点名生成）：${missing.map(x => `${x.id} ${x.what}`).join('、')}`] : []), '',
    `没有参考图的私有外观不生成：${NO_REF_ADVICE}。`].join('\n');
}

const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
/** 按编号取参考图。ids 去重后逐个找；返回 {refs:[{id, what, file, sha256}], problems:[文字]}。problems 不空就不能交。 */
export function resolveAppearance(ids, p, root = ROOT) {
  // 只给一个编号、写成字符串的（"A1" 或 "A1,A2"）也认，包成数组（11/26：不为写法报错）
  const list0 = Array.isArray(ids) ? ids : typeof ids === 'string' ? ids.split(/[,，、\s]+/u) : ids == null ? [] : [ids];
  const want = [...new Set(list0.map(x => String(x).trim()).filter(Boolean))];
  if (!want.length) return {refs:[], problems:[]};
  const list = new Map(appearanceList(p, root).map(x => [x.id, x])), refs = [], problems = [];
  if (want.length > MAX_APPEARANCE) problems.push(`一镜最多点名 ${MAX_APPEARANCE} 件外观素材，这次点了 ${want.length} 件`);
  for (const id of want) {
    const x = list.get(id);
    if (!x) problems.push(`产品资料里没有外观素材 ${id}${list.size ? `（有：${[...list.keys()].join('、')}）` : '（本品没有登记外观素材）'}`);
    else if (!x.file) problems.push(`外观素材 ${id}（${x.what}）登记了但参考图文件找不到`);
    else refs.push({id, what:x.what, file:x.file, sha256:sha256(x.file)});
  }
  return {refs, problems};
}
/** 拒绝时给 Agent 的话：哪件没参考图、能换什么画面。 */
export const refusalText = problems => `点名的私有外观没有参考图，没提交、没花钱：${problems.join('；')}。没有参考图的私有外观不能生成，${NO_REF_ADVICE}。`;

/** 3050 生成库 buildSeedanceRequest 的 productReferences（prepareProductReferences 要的字段：absolutePath、sha256、id、fileName）。 */
export function productReferencesOf(refs) {
  if (!refs.length) return {required:false};
  return {required:true, reason:`本镜画面里出现产品资料登记的外观素材：${refs.map(r => `${r.id}（${r.what}）`).join('、')}`,
    images:refs.map(r => ({id:r.id, absolutePath:r.file, sha256:r.sha256, fileName:path.basename(r.file)}))};
}
/** 生成视频、生图的 appearance 参数（两边同一段说明）。 */
export const APPEARANCE_PARAM = {type:'array', items:{type:'string'}, description:'这一镜画面里要出现的私有外观（本品的实物和包装、App 界面、门店、具体真人，长得像本品的替身也算）：填产品资料“外观素材”的编号，代码把那张参考图一起交；没有参考图的不能生成，提交前会被拒。画面里没有这类东西就不给'};
