// 单测共用：五个行业的假产品（教育、美妆、日化、App、门店），同一批断言每个行业都要过（v3.2 跨行业）。
// 都是编的中性数据：品牌名、人名、数字都是假的，不对应任何真实客户和案例。
import fs from 'node:fs';
import path from 'node:path';
import {neutralCase} from './neutral-case.mjs';

export const INDUSTRIES = {
  教育: {product:'甲乙学堂的一门初中物理网课', audience:'初二、初三学生（推的）',
    facts:['主讲的赵明老师教了 12 年', '一共 30 节课，每周六晚上 8:00 直播', '报名送 2 本练习册'], rules:['事实只能用上面这些'],
    numbers:['30节', '8:00', '2本'], title:'赵明老师', sample:'赵明老师讲了30节课，周六8:00开讲，再送2本练习册。'},
  美妆: {product:'丙丁家的一支保湿面霜', audience:'换季皮肤干的人（推的）',
    facts:['一支 50g', '含神经酰胺，无香精', '孙丽顾问做了 8 周测试'], rules:['事实只能用上面这些', '不说“治疗”“修复”这类医疗词'],
    numbers:['50g', '8周'], title:'孙丽顾问', sample:'一支50g，孙丽顾问做了8周测试，涂上2次就不干。'},
  日化: {product:'戊己牌的一瓶洗衣液', audience:'家里常洗衣服的人（推的）',
    facts:['一瓶 2L', '除菌率 99.9%', '周强店长推荐 3 瓶装'], rules:['事实只能用上面这些'],
    numbers:['2L', '99.9%', '3瓶'], title:'周强店长', sample:'一瓶2L，除菌率99.9%，周强店长说3瓶装更划算。'},
  App: {product:'庚辛记账 App', audience:'想管住花钱的上班族（推的）',
    facts:['免费下载', '支持 3 种账本', '吴凡设计师做了每天 9:30 的记账提醒'], rules:['事实只能用上面这些'],
    numbers:['3种', '9:30'], title:'吴凡设计师', sample:'免费下载，3种账本，每天9:30提醒，吴凡设计师说2分钟就能上手。'},
  门店: {product:'壬癸社区烘焙店', audience:'附近住户（推的）',
    facts:['每天 7:30 开门', '一共 2 家店', '郑红店长说会员每周三 9 折'], rules:['事实只能用上面这些'],
    numbers:['7:30', '2家', '9折'], title:'郑红店长', sample:'每天7:30开门，2家店都有，郑红店长说会员周三9折。'},
};

/** 搭一个这个行业的中性假案例 + 假产品（产品文件按行业写），返回 neutralCase 的结果。 */
export function industryCase(name, opts = {}) {
  const ind = INDUSTRIES[name];
  if (!ind) throw new Error(`没有这个行业：${name}`);
  const c = neutralCase({tag:`ind-${encodeURIComponent(name).replace(/%/gu, '').slice(0, 12)}`, ...opts});
  fs.writeFileSync(path.join(c.dir, 'product.json'), JSON.stringify({name:ind.product, product:ind.product, audience:ind.audience,
    facts:ind.facts.map((text, i) => ({id:`F${i + 1}`, text})), rules:ind.rules}));
  return {...c, industry:name, ind};
}
