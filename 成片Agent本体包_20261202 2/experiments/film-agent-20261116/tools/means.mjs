// 手段清单（v2.8 起讲底层逻辑）：一镜画面是一次合成——画面原子和包装原子按口播的时间叠在一张画布上。
// 列两类元素各能做什么、不能做什么、多长、花多少钱；合成能做的处理；常见搭法只当例子；案例里的搭法例子由代码从案例合成拆解里挑（不写死）。
// 写分镜（发散画面方案、落地审查）时用。不写死在 skill 里：接入情况变了，改这里。
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {serve} from './lib/mcp.mjs';
import {env, task, ROOT} from './lib/env.mjs';
import {ledger, estimateYuan} from './lib/ledger.mjs';
import {catalog, hasLibrary} from './lib/footage-lib.mjs';
import {videoModel, secondsRange, videoName, isWan} from './lib/video-model.mjs';

/** 案例里的搭法例子：从案例合成拆解里挑几镜搭法不一样的（tools/lib/case-composition.mjs 的 compositionExamples）；还没拆就空着。 */
async function caseExamples() {
  try {
    const lib = await import(pathToFileURL(path.join(ROOT, 'tools', 'lib', 'case-composition.mjs')).href);
    const id = task().caseId || Object.keys(env().cases || {})[0];
    return lib.compositionExamples ? lib.compositionExamples(id) : [];
  } catch { return []; }
}

async function means() {
  const t = task(), e = env(), [a, b] = Array.isArray(t.steps) ? t.steps : [0, 5], paid = t.paid !== false, reaches3 = a <= 3 && b >= 3;
  const vm = videoModel(), range = await secondsRange(), vname = videoName(vm.model);
  const perSecond = +estimateYuan(1, vm.model).toFixed(2), l = ledger(), clips = (() => { try { return catalog().length; } catch { return 0; } })();
  const writeOnly = reaches3 && paid ? '' : '（这次任务不出画面，分镜里写到能直接做的程度，不实际生成或渲染）';
  const examples = await caseExamples();
  return {
    一镜画面是一次合成:'在一张画布上把几样元素叠起来，按口播的时间出现。元素分两类：画面原子、包装原子。不分成几种做法，元素怎么配、配几样，按这一镜要达成的效果自己定。',
    画面原子:[
      {名字:`${vname} 生成视频`, 出什么:'视频', 现状:`已接${writeOnly}`,
        擅长:['人物动作和表情', '场景氛围', '比喻画面', '镜头运动', '附同题材的案例截图学画风（代码按本镜题材选）', '同一人物能跨镜一致（参考另一镜的人物）'],
        不能做:['画不出可读的文字和精确数字', '不像也不冒充具体真人', '人物开不开口照打法规矩', '有被审核拒的风险'],
        时长:`单段 ${range.min}–${range.max} 秒（镜头不到 ${range.min} 秒按 ${range.min} 秒生成再截）`, 花钱:`约 ${perSecond} 元/秒${isWan(vm.model) ? '（按生成秒数计费）' : ''}；每镜最多生成 ${e.limits?.generationsPerShot ?? 3} 次`},
      {名字:'图片生成', 出什么:'图片', 现状:`已接（generate.generate（kind=image），本机 Codex 自带生图，约 1 分钟一张，同时 ${e.limits?.imageConcurrency ?? 3} 张）${writeOnly}`,
        擅长:['画面上要有准确的字和数（公开知识：题目和算式、成分名和公开数据这类），写在这一镜里的实物上，生成后代码逐字核对', '需要定格看清的画面', '画风统一的单张', '附同题材的案例截图学画风'],
        不能做:['不能冒充具体真人', '不能冒充品牌私有的证明（本品的数据报告、证书、获奖、聊天或好评截图、前后对比照这类）', '画面不会动（合成时整镜匀速缓推）'], 时长:'一张图，铺满整镜或叠在上面', 花钱:'走 Codex 额度，不另算钱'},
      {名字:'素材库', 出什么:'视频、图片', 现状:`${(() => { try { return hasLibrary(); } catch { return false; } })() ? `客户素材库已接（${clips} 个文件，footage 工具里搜、看）` : '这次没有客户素材库（产品资料里没挂）'}；历史生成素材库没接入`,
        擅长:['真人、真实场景', '品牌私有的证明（真实截图、证书、报告、实拍对比）'], 不能做:['只能用库里有的，要先看过', '历史生成素材库未接入，只有客户上传的'], 时长:'按素材本身；可以裁切、放大、慢放（最慢 0.5 倍）', 花钱:'不花钱'},
      {名字:'纯色底', 出什么:'纯色画面', 现状:'已接（footage.place（kind=color），颜色照案例那一镜）', 擅长:['意思全靠包装撑的镜头：表情包、大字放在纯色底上'], 不能做:['自己不表达意思，包装一定要跟上'], 时长:'整镜', 花钱:'不花钱'},
    ],
    包装原子:['大字：关键词、提问、判断；短的准确数字也可以用大字', '表情包：放大情绪', '音效：大字、表情包入场时出声（同一个音效全片最多 2 次、相邻不同，代码排）'],
    合成能做的处理:{
      摆法:['铺满', '完整放进（比例对不上的用同一素材模糊铺底）', '画中画', '左右或上下并排', '叠在实物上', '一镜里换底：念到某几个字时整屏换成另一个画面（footage.place（kind=layers） 摆法写“换底”）'],
      动起来:['裁切放大', '慢放', '静态图轻推拉（整镜匀速，不抖）'],
      出现时间:'锚到口播里的某几个字出现',
      叠层:'footage.place（kind=layers）：内容来自素材库、生成图片（as_layer）、生成视频（as_layer）；层数不设上限，叠在上面的超过 3 层会提示',
    },
    怎么搭:'先从所引案例那一镜的骨架出发（case.read（what=skeleton）：元素种类和层、几个底、谁是主体），内容换成本片的，再按需要增删改，改了骨架写原因',
    搭法例子_并列不分常用:['视频加几行大字', '视频加大字再加表情包', '纹理或纯色底上表情包当主体配一行大字', '一张图片加大字', '几张图片拼在一起', '一镜里先后换几个底'],
    案例里的搭法例子:examples.length ? examples : '案例还没有合成拆解，看 case.read（what=paragraphs） 的截图',
    预算:{上限元:l.capYuan, 已花元:l.spentYuan, 剩元:l.remainingYuan},
    硬约束:['预算上限（生成工具按预算拦）', `${vname} 单段不超过 ${range.max} 秒`, '不编本品的事实（只用产品资料；公开知识照本片文档「公开知识」）', '不冒充具体真人', '不生成像证明的载体冒充品牌私有的证明'],
    提示:'硬约束由工具卡；其余（表达、美感、元素多密像不像案例那一镜、做不做得出来、花钱、风险、前后一致、有没有素材）自己权衡，分镜里写清这样合成的原因。',
  };
}

export const TOOLS = [
  {name:'list_means', description:'手段清单（底层逻辑）：一镜画面是一次合成，用两类元素——画面原子（Seedance 生成视频、图片生成、素材库、纯色底）各出什么、擅长什么、不能做什么、多长、花多少钱；包装原子（大字、表情包、音效）；合成能做的处理（摆法、动起来、锚到口播出现、叠层、一镜里换底）；先从案例那一镜的骨架出发（case.read（what=skeleton）），搭法例子并列不分常用；案例里搭法不一样的几镜（去 case.read（what=shot） 看）；预算和硬约束。写分镜、发散画面方案、做落地审查时先看这个。',
    inputSchema:{type:'object', properties:{}},
    run: () => means()},
];
serve({name:'means', tools:TOOLS});
