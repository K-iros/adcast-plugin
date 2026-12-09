#!/bin/bash
# 工具自测（v2.3；临时目录 runs/_selftest-v2、_selftest-v23-pkg，不碰真实项目、不调模型、不花钱）：
# skill 读取留痕；总纲新格式的检查、版本和过期标记；切镜；总纲对照（方向并排、没覆盖到的手法）；
# 分镜结构化映射和关口（缺字段、题材叫法、“同 shot_xxx 的人物”、口播和切镜一致）、题材统计和偏离；
# 真实来源要求在花钱前的提示；案例原子数据和段落表；贴纸预览、按编号指定和次数、相邻限制；包装对照的贴纸数；交付关口；空跑装配；知识检查。
cd "$(dirname "$0")/.."
D=runs/_selftest-v2; rm -rf $D; mkdir -p $D/state
node -e "const fs=require('fs'); fs.writeFileSync('$D/task.json', JSON.stringify({task:{...JSON.parse(fs.readFileSync('tasks/xes-0to1-v2.json','utf8')), targetSeconds:10}}))"
export AGENT_RUN_DIR=$PWD/$D
call() { echo "---- $1 $2"; node scripts/mcp-call.mjs "tools/$1.mjs" "$2" "${3:-{\}}" --save $D/img | cut -c1-400 | head -${4:-25}; echo "[exit ${PIPESTATUS[0]}]"; }
js() { node -e "const t=require('fs').readFileSync(0,'utf8'); const j=JSON.parse(t.slice(0,t.lastIndexOf('}')+1)); $1"; }

echo "== skill"
call skills list_skills '{}' 40
call skills read_skill '{"name":"script","step":1}' 3

echo "== 总纲：段号、案例段、事实编号不对 → 拒绝；新格式存得进去"
call workspace save_outline '{"why":"初稿","outline":{"film":{"creativeStrategy":"a","script":{"structure":"1 钩子 → 2 痛点","persuasionAndEmotion":"先戳痛再给方法","narration":"讲述人对学生说","hookCloseRhythm":"狠话开头、方法收口、前快后稳"},"pictureAndStoryboard":{"strategy":"暗色概念场景开场、漫画代入为主","structure":[{"paragraphs":[1],"pictures":"概念场景"},{"paragraphs":[2],"pictures":"证据段放慢"}],"mix":"概念场景五成、课堂实拍五成","cutRule":"按意群切，平均每个画面约两秒","style":"暗色高反差"},"packaging":"e","truthRules":["d"]},"paragraphs":[{"no":1,"role":"钩子","mainIdea":"x","caseParagraphs":["p01"],"visualMix":[{"genre":"暗色概念与氛围场景","share":0.5},{"genre":"校园课堂与学习实拍","share":0.5}],"compositionDirection":"视频底为主，偶尔换底，表情包和大字照案例的密度","facts":["F1"],"script":"s","visuals":"v","packaging":"k"},{"no":2,"role":"名师","mainIdea":"y","caseParagraphs":["p04","p99"],"visualMix":[{"genre":"暗色概念与氛围场景","share":0.5},{"genre":"校园课堂与学习实拍","share":0.5}],"compositionDirection":"视频底为主，偶尔换底，表情包和大字照案例的密度","facts":["F1","F99"],"script":"s","visuals":"v","packaging":"k"}]}}'
call workspace save_outline '{"why":"初稿","outline":{"film":{"creativeStrategy":"痛点开场、方法收口","script":{"structure":"1 钩子 → 2 痛点和名师","persuasionAndEmotion":"先戳痛再给方法","narration":"讲述人对学生说","hookCloseRhythm":"狠话开头、方法收口、前快后稳"},"pictureAndStoryboard":{"strategy":"暗色概念场景开场、漫画代入为主","structure":[{"paragraphs":[1],"pictures":"概念场景，证据段放慢"},{"paragraphs":[2],"pictures":"证据段放慢"}],"mix":"概念场景五成、课堂实拍五成","cutRule":"按意群切，平均每个画面约两秒","style":"暗色高反差"},"packaging":"痛点段包装重、贴纸放吐槽处","truthRules":["成绩和资历只用资料里的"]},"paragraphs":[{"no":1,"role":"钩子","mainIdea":"考试卡题","caseParagraphs":["p01","p02"],"visualMix":[{"genre":"暗色概念与氛围场景","share":0.5},{"genre":"校园课堂与学习实拍","share":0.5}],"compositionDirection":"视频底为主，偶尔换底，表情包和大字照案例的密度","facts":[],"script":"学案例开头的危机提问","visuals":"暗色概念场景压迫感，节奏快","packaging":"重，拎状态词"},{"no":2,"role":"名师","mainIdea":"老师可信","caseParagraphs":["p04"],"visualMix":[{"genre":"暗色概念与氛围场景","share":0.5},{"genre":"校园课堂与学习实拍","share":0.5}],"compositionDirection":"视频底为主，偶尔换底，表情包和大字照案例的密度","facts":["F1","F2","F3"],"script":"先身份后证据","visuals":"实拍和资料截图","packaging":"数字放大"}]}}'
call shots set_script '{"paragraphs":["考试碰到陌生题，你是不是盯着题目半天下不了笔？公式背了一堆，就是不知道从哪下手。","学而思网校的王子悦老师，高考数学满分，带了十年毕业班。"]}'
call shots cut_shots '{"shots":[{"paragraph":1,"text":"考试碰到陌生题，"},{"paragraph":1,"text":"你是不是盯着题目半天下不了笔？"},{"paragraph":1,"text":"公式背了一堆，就是不知道从哪下手。"},{"paragraph":2,"text":"学而思网校的王子悦老师，"},{"paragraph":2,"text":"高考数学满分，带了十年毕业班。"}]}' 12

echo "-- 总纲对照：方向和案例做法并排，没覆盖到的手法标出来"
node scripts/mcp-call.mjs tools/compare.mjs compare_outline '{}' | js "console.log('并排第1段本片', JSON.stringify(j.并排[0].本片).slice(0,160)); console.log('并排第1段案例', JSON.stringify(j.并排[0].案例.map(x=>({段:x.段, 画面题材组成:x.画面题材组成, 贴纸数:x.贴纸数}))).slice(0,300)); console.log('没覆盖到的主要手法', JSON.stringify(j.没覆盖到的主要手法||[]))"
call compare compare_script '{}' 30

echo "== 分镜：结构化映射"
SB1='{"shotId":"shot_001","text":"考试碰到陌生题，","audienceGets":"代入考场","caseShot":"s001","mapping":{"case":{"genre":"暗色概念与氛围场景","scene":"黑暗空间","people":"学生背影","action":"巨大障碍压下来","technique":"比喻"},"ours":{"genre":"暗色概念与氛围场景","scene":"暗色考场","people":"十七岁男生，短发，校服，皱眉","action":"巨大题页压向他","technique":"比喻","mix":"人物居中偏下，仰拍，上方留空"},"why":"同样用压迫的比喻把卡题的感觉画出来"}}'
SB2='{"shotId":"shot_002","text":"你是不是盯着题目半天下不了笔？","audienceGets":"共鸣","caseShot":"s004","mapping":{"case":{"genre":"影视反应与表情梗拼贴","scene":"教室","action":"人物发呆"},"ours":{"genre":"校园课堂与学习实拍","scene":"书桌","people":"同 shot_001 的人物","action":"笔尖悬停","technique":"代入","mix":"手和笔特写"},"why":"把发呆换成笔停住"}}'
SB3='{"shotId":"shot_003","text":"公式背了一堆，就是不知道从哪下手。","audienceGets":"卡住","caseShot":"s016","mapping":{"case":{"genre":"随便写的题材","scene":"桌面","action":"翻书","technique":"反差"},"ours":{"genre":"手绘信息图","scene":"桌面","people":"同 shot_005 的人物","action":"翻满是公式的本子","technique":"反差","mix":"俯拍"},"why":"背得多和用不上的反差"}}'
SB4='{"shotId":"shot_004","text":"学而思网校的王子悦老师，","audienceGets":"认识老师","caseShot":"s043","mapping":{"case":{"genre":"成绩、课程与服务截图证据","scene":"屏幕","action":"截图推近","technique":"证据"},"ours":{"genre":"校园课堂与学习实拍","scene":"讲台","people":"讲述人本人","action":"上课","technique":"证据","mix":"中景，人物在右"},"why":"真实上课画面当身份证据"},"realSource":"不能生成，要用客户真实素材：讲述人上课的画面"}'
SB5='{"shotId":"shot_005","text":"高考数学满分，带了十年毕业班。","audienceGets":"信任","caseShot":"s044","mapping":{"case":{"genre":"成绩、课程与服务截图证据","scene":"屏幕","action":"成绩单推近","technique":"证据"},"ours":{"genre":"成绩、课程与服务截图证据","scene":"桌上的证书","people":"同 shot_004 的人物","action":"手推近证书","technique":"证据","mix":"证书居中特写"},"why":"成绩当实物推近"},"realSource":"画面要有准确的成绩"}'
echo "-- 缺字段（shot_002 案例那一镜没写手法）、题材不是案例叫法（shot_003）、同一个人指到后面的镜头（shot_003）→ 还差；本片新题材不再在存分镜时提示，改在分镜对照统计里单列"
call workspace save_storyboard "{\"shots\":[$SB1,$SB2,$SB3,$SB4,$SB5]}" 40
echo "-- 补齐后还差为空"
SB2b=${SB2/'"action":"人物发呆"}'/'"action":"人物发呆","technique":"代入"}'}
SB3b=${SB3/'随便写的题材'/'影视反应与表情梗拼贴'}; SB3b=${SB3b/'同 shot_005 的人物'/'同 shot_001 的人物'}
node scripts/mcp-call.mjs tools/workspace.mjs save_storyboard "{\"shots\":[$SB2b,$SB3b]}" | js "console.log('这次存的格式问题', JSON.stringify(j.这次存的格式问题||[]), '｜花钱前关口', JSON.stringify(j.花钱前关口).slice(0,160), '｜提示', JSON.stringify(j.提示_不拦||[]).slice(0,200))"
call workspace read_storyboard '{"shot_ids":["shot_003"]}' 30
echo "-- 分镜自查（v2.9.8，只查不存）：只报交的这几镜，问题列全；查完分镜版本不变"
V0=$(node -e "console.log(require('./$D/state/docs/storyboard.json').version)")
node scripts/mcp-call.mjs tools/workspace.mjs check_storyboard "{\"shots\":[$SB2b,{\"shotId\":\"shot_004\",\"text\":\"x\",\"audienceGets\":\"\",\"caseShot\":\"\",\"plan\":{}}]}" | js "const r=typeof j==='string'?j:j; console.log(typeof r==='string'?r:('还差 '+r.共+' 条：'+JSON.stringify(r.还差.map(x=>x.split('：')[0]))))"
node -e "console.log('自查后分镜版本', require('./$D/state/docs/storyboard.json').version === $V0 ? '没变（没存）' : '变了')"
echo "-- 分镜对照：分镜和案例截图并排 + 题材统计（shot_003 的“手绘信息图”是案例没有的题材 → 单列本片新题材）；不再有示意图"
node scripts/mcp-call.mjs tools/compare.mjs compare_storyboard '{"paragraph":1}' --save $D/img-sb | js "console.log('本片', JSON.stringify(j.统计.本片)); console.log('案例', JSON.stringify(j.统计.案例).slice(0,400)); console.log('明显偏离', JSON.stringify(j.明显偏离||[])); console.log('第1镜', JSON.stringify(j.本片分镜[0]).slice(0,200)); console.log(j.拼图)"
ls $D/img-sb
echo "-- 花钱前：算钱时列出写了真实来源要求的镜头（不提交、不花钱）"
node scripts/mcp-call.mjs tools/generate.mjs estimate_generation '{"shot_ids":["shot_001","shot_004","shot_005"]}' | js "console.log(JSON.stringify(j.提示_不拦))"
echo "-- 生成工具：通用要求按打法自动加、同一个人自动带参考（只看配置，不提交）"
node -e "const e=require('./environment.json'); console.log('generationRules', JSON.stringify(e.playbooks['case-0to1'].generationRules))"
node --input-type=module -e "import {samePersonAs} from './tools/lib/storyboard.mjs'; console.log('samePersonAs', samePersonAs({mapping:{ours:{people:'同 shot_001 的人物'}}}), samePersonAs({mapping:{ours:{people:'十七岁男生'}}}))"

echo "== 总纲改版 → 过期标记"
call workspace record_review '{"step":2,"round":1,"gaps":[{"shot":"shot_002","caseShot":"s004","gap":"题材换了"}],"changed":[]}' 3
call workspace record_review '{"step":2,"round":1,"outline_check":"和分镜与画面总纲对得上","gaps":[{"shot":"shot_002","caseShot":"s004","gap":"题材换了"}],"changed":[]}'
call workspace save_outline '{"why":"第 1 段改成只对应 p01","outline":{"film":{"creativeStrategy":"痛点开场、方法收口","script":{"structure":"1 钩子 → 2 名师","persuasionAndEmotion":"先戳痛再给方法","narration":"讲述人对学生说","hookCloseRhythm":"狠话开头、方法收口、前快后稳"},"pictureAndStoryboard":{"strategy":"暗色概念场景开场、漫画代入为主","structure":[{"paragraphs":[1],"pictures":"概念场景开场"},{"paragraphs":[2],"pictures":"证据段放慢"}],"mix":"概念场景五成、课堂实拍五成","cutRule":"按意群切，平均每个画面约两秒","style":"暗色高反差"},"packaging":"痛点段包装重","truthRules":["成绩只用资料里的"]},"paragraphs":[{"no":1,"role":"钩子","mainIdea":"考试卡题","caseParagraphs":["p01"],"visualMix":[{"genre":"暗色概念与氛围场景","share":0.5},{"genre":"校园课堂与学习实拍","share":0.5}],"compositionDirection":"视频底为主，偶尔换底，表情包和大字照案例的密度","facts":[],"script":"危机提问","visuals":"暗色概念场景","packaging":"重"},{"no":2,"role":"名师","mainIdea":"老师可信","caseParagraphs":["p04"],"visualMix":[{"genre":"暗色概念与氛围场景","share":0.5},{"genre":"校园课堂与学习实拍","share":0.5}],"compositionDirection":"视频底为主，偶尔换底，表情包和大字照案例的密度","facts":["F1","F2","F3"],"script":"先身份后证据","visuals":"实拍和截图","packaging":"数字放大"}]}}'
call workspace read_outline '{"paragraphs":[1]}' 40

echo "== 案例原子数据：段落表加题材组成和贴纸数；case_facts 按段按项查"
node scripts/mcp-call.mjs tools/case.mjs case_overview '{}' | js "const p=j.段落.find(x=>x.id==='p02')||j.段落[1]; console.log('段落表 p02', JSON.stringify({画面题材组成:p.画面题材组成, 贴纸数:p.贴纸数}))" 2>/dev/null || node scripts/mcp-call.mjs tools/case.mjs case_overview '{}' | grep -m3 "贴纸数\|画面题材组成" | cut -c1-160
node scripts/mcp-call.mjs tools/case.mjs case_facts '{"paragraph_ids":["p02","p06"],"items":["贴纸数","每10秒几处大字","画面题材组成"]}' | js "console.log(JSON.stringify(j.段))"
node scripts/mcp-call.mjs tools/case.mjs case_facts '{"items":["每分钟大字","每分钟贴纸"]}' | js "console.log('全片', JSON.stringify(j.全片))"
ls -la case-library/40247430291/case-facts.json | awk '{print "存好的原子数据", $5, "字节"}'

echo "-- 同一个数各工具一致（p02）：case_facts / case_numbers / case_packaging 这段的数 / compare_outline 案例列"
node scripts/mcp-call.mjs tools/case.mjs case_facts '{"paragraph_ids":["p02"],"items":["每10秒几处大字","贴纸数","平均每画面秒","亮度色调","画面题材顺序","配乐响度"]}' | js "console.log('case_facts', JSON.stringify(j.段[0]))"
node scripts/mcp-call.mjs tools/planner.mjs case_numbers '{}' | js "const r=j.段.find(x=>x.段==='p02'); console.log('case_numbers', JSON.stringify({每10秒几处大字:r.每10秒几处大字, 贴纸数:r.贴纸数, 平均每画面秒:r.平均每画面秒}))"
node scripts/mcp-call.mjs tools/case.mjs case_packaging '{"paragraph_id":"p02","samples":1}' | js "const r=j.这段的数; console.log('case_packaging', JSON.stringify({每10秒几处大字:r.每10秒几处大字, 贴纸数:r.贴纸数}))"
node scripts/mcp-call.mjs tools/case.mjs case_packaging '{}' | js "console.log('case_packaging 全片参照', JSON.stringify({每分钟几处大字:j.参照.每分钟几处大字, 每分钟几张贴纸:j.参照.每分钟几张贴纸, 字号:j.参照.按字数的字号.按字数}))"
node scripts/mcp-call.mjs tools/case.mjs case_facts '{"items":["每分钟大字","每分钟贴纸","配乐"]}' | js "console.log('case_facts 全片', JSON.stringify(j.全片).slice(0,300))"

echo "== 自拆记录：段不存在、不一致没写库里怎么说 → 拒绝；格式对 → 记下（没回原片看过只提示）；汇总"
call workspace record_case_study '{"paragraph":"p99","dimension":"抓人手法","conclusion":"x","basis":"y","relation":"补充"}' 6
call workspace record_case_study '{"paragraph":"p02","dimension":"包装轻重和贴纸","conclusion":"贴纸集中在反讽句后","basis":"s008–s017 截图","relation":"不一致"}' 6
call workspace record_case_study '{"paragraph":"p02","dimension":"包装轻重和贴纸","conclusion":"六张贴纸里五张跟在点名和反讽句后面，表情是无奈和抱头","basis":"case_frames s008–s017 拼图","relation":"补充","step":0}' 6
node scripts/mcp-call.mjs tools/case.mjs case_frames '{"why":"自测","shot_ids":["s009"]}' > /dev/null
call workspace record_case_study '{"paragraph":"全片","dimension":"节奏","conclusion":"讲题段换画面明显慢于前面","basis":"case_clip 120–140 秒","relation":"库里没有"}' 6
node --input-type=module -e "import {readCaseStudies, summarizeCaseStudies} from './tools/lib/case-studies.mjs'; console.log(JSON.stringify(summarizeCaseStudies(readCaseStudies('$D/state')), null, 1))"

echo "-- 手段清单、决策留痕"
node scripts/mcp-call.mjs tools/means.mjs list_means '{}' | js "console.log(j.画面原子.map(x=>x.名字+'：'+x.现状.slice(0,20)).join(' | ') + '｜案例搭法例子 ' + (Array.isArray(j.案例里的搭法例子) ? j.案例里的搭法例子.length + ' 个' : j.案例里的搭法例子))"
node scripts/mcp-call.mjs tools/workspace.mjs log_decision '{"step":2,"what":"第 2 段主画面","chosen":"讲述人上课实拍","considered":["资料卡","生成教室"],"why":"真实身份要用真实素材","constraint":"真实"}' | head -c 120; echo
echo "-- 交付关口：对照过但没记差距清单的步要报；记了就过"
node scripts/mcp-call.mjs tools/workspace.mjs delivery_check '{}' | head -c 400; echo
node scripts/mcp-call.mjs tools/compare.mjs compare_outline '{}' > /dev/null
node scripts/mcp-call.mjs tools/workspace.mjs record_review '{"step":0,"round":1,"gaps":[]}' > /dev/null
node scripts/mcp-call.mjs tools/compare.mjs compare_script '{}' > /dev/null
node scripts/mcp-call.mjs tools/workspace.mjs record_review '{"step":1,"round":1,"outline_check":"对得上","gaps":[]}' > /dev/null
node scripts/mcp-call.mjs tools/compare.mjs compare_storyboard '{"paragraph":2}' > /dev/null
node scripts/mcp-call.mjs tools/workspace.mjs record_review '{"step":2,"round":1,"outline_check":"对得上","gaps":[]}' > /dev/null
node scripts/mcp-call.mjs tools/workspace.mjs delivery_check '{}' | head -c 300; echo
node -e "const l=require('fs').readFileSync('$D/state/skill-reads.jsonl','utf8').trim().split('\n').map(JSON.parse); console.log('读 skill 留痕', l.map(e=>e.name+'@第'+e.step+'步').join('、'))"

echo "== 贴纸：预览、按编号指定、次数和相邻限制（已有项目的副本，用完删）"
P=runs/_selftest-v23-pkg; rm -rf $P; mkdir -p $P
export AGENT_JUDGE_MOCK=$PWD/tests/fixtures/judge-mock.mjs  # 大字意思和关键性检查用假判定，不调 Codex
cp -R runs/_selftest-v2-pkg/state runs/_selftest-v2-pkg/task.json $P/; rm -f $P/state/packaging/*.json
export AGENT_RUN_DIR=$PWD/$P
node scripts/mcp-call.mjs tools/packaging.mjs preview_stickers '{"emotion":"吐槽","limit":6}' --save $P/img | js "console.log(j.候选.map(x=>x.编号+'.'+x.名称+'｜'+x.样子+'｜'+x.标签+'｜已用'+x.全片已用).join('\n')); console.log(j.说明)"
ls $P/img | head -3
node scripts/mcp-call.mjs tools/packaging.mjs preview_stickers '{"keyword":"破防 无语","limit":4}' | js "console.log('关键词', j.候选.map(x=>x.名称).join('、'))"
S=$(node scripts/mcp-call.mjs tools/packaging.mjs preview_stickers '{"emotion":"吐槽","limit":1}' | js "console.log(j.候选[0].id)")
pk() { node scripts/mcp-call.mjs tools/packaging.mjs set_packaging "{\"shot_id\":\"$1\",\"intensity\":\"accent\",\"mapping\":{\"visual_role\":\"shared\",\"mode\":\"character\",\"case_shot\":\"s011\",\"learned\":\"人物反应旁边两侧放短痛点词，字大不挡表情\"},\"texts\":[],\"sticker\":{$2\"box\":{\"x\":650,\"y\":150,\"w\":250,\"h\":250}}}" 2>&1 | grep -o '贴纸[ 高][^"]*' | head -2; }
echo "-- 不存在的编号 → 拒绝"; pk shot_001 '"sticker_id":"sticker.none.v1",'
echo "== 包装逐镜参考：按配合方式召回案例同类镜头（映射要引用这里看过的）"
node scripts/mcp-call.mjs tools/case.mjs case_packaging_refs '{"mode":"character","case_paragraphs":["p02"],"limit":2}' --save $P/img-refs | js "console.log(j.同类镜头.map(x=>x.镜+' '+x.配合方式+' '+x.做法.位置区+' '+x.做法.字号档).join('；'))"
echo "-- 指定 $S 用在 shot_001 → 落地"; pk shot_001 "\"sticker_id\":\"$S\","
echo "-- 相邻的 shot_002 再用同一张 → 拒绝"; pk shot_002 "\"sticker_id\":\"$S\","
echo "-- shot_004 再用 → 第 2 次，落地"; pk shot_004 "\"sticker_id\":\"$S\","
echo "-- shot_006 第 3 次 → 拒绝"; pk shot_006 "\"sticker_id\":\"$S\","
echo "-- 只给情绪 → 代码兜底挑一张没用过、不相邻的"; pk shot_002 '"emotion":"吐槽",'
node -e "const fs=require('fs'); for (const f of fs.readdirSync('$P/state/packaging').filter(x=>x.endsWith('.json'))) { const v=JSON.parse(fs.readFileSync('$P/state/packaging/'+f,'utf8')); console.log(f, (v.resolved?.elements||[]).filter(e=>e.type==='sticker').map(e=>e.stickerId+'/'+(v.resolved.emotions?.[e.id]?.emotion)).join(',')); }"
echo "-- 包装对照：两边的贴纸数，偏少偏多标出来"
node scripts/mcp-call.mjs tools/compare.mjs compare_packaging '{"paragraph":1}' --save $P/img-cmp | js "const s=j.统计||{}; console.log('贴纸数 本片', s.本片?.贴纸数, '案例', s.案例?.贴纸数); console.log('明显偏离', JSON.stringify(j.明显偏离||[]))" 2>&1 | head -4
echo "== 大字出现时间：asr_phrase + sync_char（原文、改写、锚在句首被拒）；音效默认不出声（v2.9.3）"
tx() { node scripts/mcp-call.mjs tools/packaging.mjs set_packaging "{\"shot_id\":\"$1\",\"intensity\":\"accent\",\"mapping\":{\"visual_role\":\"shared\",\"mode\":\"character\",\"case_shot\":\"s011\",\"learned\":\"人物反应旁边两侧放短痛点词，字大不挡表情\"},\"texts\":[$2]}" 2>&1 | node -e "const t=require('fs').readFileSync(0,'utf8'); if (/^出错/m.test(t)) console.log(t.split('\n').find(l=>/出错/.test(l)).slice(0,160)); else { const j=JSON.parse(t.slice(0,t.lastIndexOf('}')+1)); console.log(JSON.stringify(j.元素.map(e=>({内容:e.内容, 帧:e.帧, 音效:e.音效})))); }"; }
B='"role":"main","beat":"peak","box":{"x":300,"y":200,"w":400,"h":220}'
echo "-- 原文大字，从第一个字出现 → 落地，帧在“陌”"; tx shot_001 "{\"text\":\"陌生题\",\"asr_phrase\":\"陌生题\",\"sync_char\":\"陌\",$B}"
echo "-- 原文大字锚在句首 → 拒"; tx shot_001 "{\"text\":\"陌生题\",\"asr_phrase\":\"考场上\",\"sync_char\":\"考\",$B}"
echo "-- 改写大字，从这件事的第一个字出现 → 落地"; tx shot_005 "{\"text\":\"换问法就卡\",\"asr_phrase\":\"一换问法\",\"sync_char\":\"换\",$B}"
echo "-- 改写大字锚在前导字 → 拒"; tx shot_005 "{\"text\":\"换问法就卡\",\"asr_phrase\":\"一换问法\",\"sync_char\":\"一\",$B}"
echo "-- 同一句两处大字、一处给 sound:true 才响，另一处不给"; tx shot_005 "{\"text\":\"换问法\",\"asr_phrase\":\"换问法\",\"sync_char\":\"换\",\"sound\":true,$B},{\"text\":\"不知道\",\"asr_phrase\":\"不知道\",\"sync_char\":\"不\",\"role\":\"aux\",\"beat\":\"support\",\"box\":{\"x\":300,\"y\":500,\"w\":400,\"h\":150}}"
node -e "const p=require('./$P/state/packaging/shot_002.json'); console.log('贴纸默认不带音效（要了声音的贴纸）', JSON.stringify(p.resolved.stickerSound))" 2>/dev/null
echo "-- 同一镜两处大字字面重合 → 存下，返回里提示可能意思重复（只提示）；全片有音效、有贴纸的镜头数"
node scripts/mcp-call.mjs tools/packaging.mjs set_packaging "{\"shot_id\":\"shot_005\",\"intensity\":\"accent\",\"mapping\":{\"visual_role\":\"shared\",\"mode\":\"character\",\"case_shot\":\"s011\",\"learned\":\"人物反应旁边两侧放短痛点词，字大不挡表情\"},\"texts\":[{\"text\":\"换问法就卡\",\"asr_phrase\":\"一换问法\",\"sync_char\":\"换\",$B},{\"text\":\"换问法\",\"asr_phrase\":\"换问法\",\"sync_char\":\"换\",\"role\":\"aux\",\"beat\":\"support\",\"box\":{\"x\":300,\"y\":500,\"w\":400,\"h\":150}}]}" 2>&1 | js "console.log(JSON.stringify(j.可能意思重复||'没有提示').slice(0,120)); console.log(j.全片音效和贴纸)"
node scripts/mcp-call.mjs tools/packaging.mjs packaging_stats '{}' | js "const d=j.全片音效和贴纸, v=j.音效和贴纸对照案例; console.log(d.有音效的镜头, d.有贴纸的镜头, JSON.stringify(d.连着有贴纸)); console.log('对照案例', JSON.stringify(v.全片), '段数', v.每段?.length, JSON.stringify(v.每段?.[0]?.每10秒音效))"
echo "== 存包装、叠叠加层时用 3050 编译时同一套检查（会被 3050 拒的当场打回、不存）"
echo "-- 大字框压到底部字幕带 → 包装代码先把框挪进安全区（不用拒）"; tx shot_001 "{\"text\":\"陌生题\",\"asr_phrase\":\"陌生题\",\"sync_char\":\"陌\",\"role\":\"main\",\"beat\":\"peak\",\"box\":{\"x\":300,\"y\":800,\"w\":400,\"h\":200}}"
node -e "const p=require('./$P/state/packaging/shot_001.json'); console.log('shot_001 落地的框', JSON.stringify(p.resolved.elements.find(e=>e.type==='text')?.box))"
rm -f $P/state/layers/shot_001.json; mkdir -p $P/state/images; ffmpeg -v error -y -f lavfi -i color=c=white:s=600x400 -frames:v 1 $P/state/images/sel-paper.png; echo '{"id":"sel-paper","file":"'$PWD/$P'/state/images/sel-paper.png"}' > $P/state/images/sel-paper.json; echo "-- 叠层画面压在大字上 → 拒，不存"; node scripts/mcp-call.mjs tools/footage.mjs set_layers '{"shot_id":"shot_001","layers":[{"name":"挡字测试","element":"右边的题","image_id":"sel-paper","placement":"画中画","box":{"x":300,"y":600,"w":400,"h":220}}]}' 2>&1 | grep -m2 "没存\|重叠"
node -e "const fs=require('fs'), f='./$P/state/layers/shot_001.json'; console.log('shot_001 叠层画面', fs.existsSync(f) ? JSON.parse(fs.readFileSync(f,'utf8')).layers.map(l=>l.name).join('、') : '没有')"
echo "== 整段一起交（v2.9.7）：包装一次交几镜，没过的写原因、其他照存；叠层一次交几镜"
node scripts/mcp-call.mjs tools/packaging.mjs set_packaging_batch "{\"shots\":[{\"shot_id\":\"shot_001\",\"intensity\":\"accent\",\"mapping\":{\"visual_role\":\"shared\",\"mode\":\"character\",\"case_shot\":\"s011\",\"learned\":\"人物反应旁边两侧放短痛点词，字大不挡表情\"},\"texts\":[{\"text\":\"陌生题\",\"asr_phrase\":\"陌生题\",\"sync_char\":\"陌\",$B}]},{\"shot_id\":\"shot_005\",\"intensity\":\"accent\",\"mapping\":{\"visual_role\":\"shared\",\"mode\":\"character\",\"case_shot\":\"s011\",\"learned\":\"人物反应旁边两侧放短痛点词，字大不挡表情\"},\"texts\":[{\"text\":\"换问法\",\"asr_phrase\":\"这句口播里没有的话\",\"sync_char\":\"换\",$B}]}]}" 2>&1 | js "console.log('存了', j.存了, '没存', JSON.stringify(j.没存), '｜', (j.每镜.find(x=>x.没存)||{}).没存?.slice(0,60))"
node scripts/mcp-call.mjs tools/footage.mjs set_layers_batch "{\"items\":[{\"shot_id\":\"shot_002\",\"layers\":[]},{\"shot_id\":\"shot_003\",\"layers\":[{\"name\":\"缺来源\",\"element\":\"右边的题\",\"placement\":\"画中画\",\"box\":{\"x\":600,\"y\":100,\"w\":300,\"h\":200}}]}]}" 2>&1 | js "console.log('叠层 存了', j.存了, '没存', JSON.stringify(j.没存))"
echo "== 包装映射、停留下限、大字意思和关键性（v2.7）"
echo "-- 不带映射 → 拒"; node scripts/mcp-call.mjs tools/packaging.mjs set_packaging '{"shot_id":"shot_001","intensity":"accent","texts":[]}' 2>&1 | grep -m1 -o "mapping[^,]*\|包装映射[^：]*" | head -1
echo "-- 映射引用没在 case_packaging_refs 看过的镜头 → 拒"; node scripts/mcp-call.mjs tools/packaging.mjs set_packaging '{"shot_id":"shot_001","intensity":"accent","mapping":{"visual_role":"shared","mode":"character","case_shot":"s090","learned":"学它的位置和字号"},"texts":[{"text":"陌生题","asr_phrase":"陌生题","sync_char":"陌","role":"main","beat":"peak","box":{"x":300,"y":200,"w":400,"h":220}}]}' 2>&1 | grep -m1 -o "s090 这次还没看过[^：]*"
echo "-- 只拎半截“陌生” → 判不是关键，拒"; tx shot_001 "{\"text\":\"陌生\",\"asr_phrase\":\"陌生题\",\"sync_char\":\"陌\",$B}"
echo "-- 停得太短（下一处字马上顶掉）→ 拒"; tx shot_005 "{\"text\":\"换问法\",\"asr_phrase\":\"换问法\",\"sync_char\":\"换\",\"until\":\"next\",$B},{\"text\":\"问法\",\"asr_phrase\":\"问法\",\"sync_char\":\"问\",\"role\":\"aux\",\"beat\":\"support\",\"box\":{\"x\":300,\"y\":500,\"w\":400,\"h\":150}}"
echo "-- 合成前检查（check_ready）用同一套"; AGENT_RUN_DIR=$PWD/$P node scripts/mcp-call.mjs tools/compose.mjs check_ready '{}' 2>&1 | head -4
export AGENT_RUN_DIR=$PWD/$D
rm -rf $P

echo "== 空跑装配（不调大脑）"
for t in xes-0to1-v2 pkg-v3b-v2; do node runtime/run.mjs tasks/$t.json --dry --run-dir runs/_dry-$t | head -1; done
rm -rf runs/_dry-xes-0to1-v2 runs/_dry-pkg-v3b-v2

echo "== 知识检查"
node scripts/check-knowledge.mjs | tail -3
