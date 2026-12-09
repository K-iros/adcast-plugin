#!/bin/bash
# 全流程开跑前的链路预检（v2.4）：把“新建项目”这条链真实走一遍，花钱越少越好；产物留在 runs/_preflight-v24，不删。
#   bash scripts/preflight-v24.sh voice     1 配音（百炼一小段）+ 2 按配音切镜
#   bash scripts/preflight-v24.sh visuals   3 画面：一镜登记现成的 Seedance 片段（生成工具的真实格式）、一镜客户素材、一镜代码渲染；包装
#   bash scripts/preflight-v24.sh generate  5 生成工具：算钱、拼出 Seedance 请求、找到提交入口（不提交）
#   bash scripts/preflight-v24.sh film      4 build_film：3050 建项目、对齐、合并、原生逐帧导出（要 3050 在跑）
cd "$(dirname "$0")/.."
D=runs/_preflight-v24; mkdir -p $D/state
export AGENT_RUN_DIR=$PWD/$D AGENT_FILM_DIR=$PWD/$D AGENT_NAME=preflight
[ -f $D/task.json ] || node -e "const fs=require('fs'); const t=JSON.parse(fs.readFileSync('tasks/xes-0to1-full-v24.json','utf8')); fs.writeFileSync('$D/task.json', JSON.stringify({task:{...t, name:'预检v24', targetSeconds:11, note:'链路预检：只用来走通新建项目这条链'}}, null, 1))"
call() { echo "---- $1.$2"; node scripts/mcp-call.mjs "tools/$1.mjs" "$2" "${3:-{\}}" --save $D/img; echo "[exit $?]"; }
P1='考试碰到陌生题，你是不是盯着题目半天下不了笔？'
P2='王子悦老师带了十年毕业班，先教你看懂题目在考什么。'
case "$1" in
voice)
  call voice voice_options '{"model":"cosyvoice-v2","gender":"男"}' | head -c 1500; echo
  call voice synthesize_voiceover "{\"paragraphs\":[\"$P1\",\"$P2\"]}"
  node -e "const v=require('./$D/state/voice.json'); console.log('配音文件', v.file, v.model, v.voice, '倍速', v.speed, '时长', v.durationSeconds, '每秒字数', v.charsPerSecond)"
  F=$(node -e "console.log(require('./$D/state/voice.json').file)")
  # 预检的目标时长按这段配音实测改（只为过切镜的时长关口，正式任务是 120 秒）
  node -e "const fs=require('fs'); const f='$D/task.json'; const j=JSON.parse(fs.readFileSync(f,'utf8')); j.task.targetSeconds=Math.round(require('./$D/state/voice.json').durationSeconds); fs.writeFileSync(f, JSON.stringify(j, null, 1)); console.log('预检目标时长改成', j.task.targetSeconds, '秒')"
  ffmpeg -hide_banner -nostats -i "$F" -af ebur128=peak=true -f null - 2>&1 | grep -E "I:|True peak:|Peak:" | tail -3
  call shots cut_shots "{\"shots\":[{\"paragraph\":1,\"text\":\"考试碰到陌生题，\"},{\"paragraph\":1,\"text\":\"你是不是盯着题目半天下不了笔？\"},{\"paragraph\":2,\"text\":\"王子悦老师带了十年毕业班，\"},{\"paragraph\":2,\"text\":\"先教你看懂题目在考什么。\"}]}"
  node -e "const s=require('./$D/state/shots.json').shots; const a=require('./$D/state/alignment-global.json'); for (const x of s) console.log(x.id, x.startFrame, x.endFrame, x.seconds+'s', x.text); console.log('对齐总帧', a.totalFrames, '最后一镜止帧', s.at(-1).endFrame)"
  ;;
visuals)
  # shot_001：登记 11/16 v3b 第 1 镜真实的 Seedance 片段，格式照 tools/generate.mjs generateOne 写的 visuals/<镜>.json（不调 Seedance）
  node --input-type=module -e "
import fs from 'node:fs'; import path from 'node:path';
const src = path.resolve('../case-driven-studio/runs/video-xes-0to1-spine__shot_001/assets/generated-images/shot_001-base-001-310688a4ba16.mp4');
const job = JSON.parse(fs.readFileSync('../case-driven-studio/runs/video-xes-0to1-spine__shot_001/assets/seedance-jobs/image_001.json', 'utf8'));
const file = path.resolve('$D/state/media/generated/shot_001-preflight.mp4'); fs.mkdirSync(path.dirname(file), {recursive:true}); fs.copyFileSync(src, file);
const prompt = job.request?.body?.content?.[0]?.text || '（v3b 第 1 镜的提示词）', at = new Date().toISOString();
const value = {shotId:'shot_001', kind:'generated', file, prompt, duration:job.timing?.duration ?? 4, caseShotId:null, characterFrom:null, why:'预检：借 v3b 第 1 镜真实生成的片段，不调 Seedance', remoteTaskId:job.remoteTaskId, tokens:job.response?.usage?.total_tokens ?? null,
  yuan:+(((job.response?.usage?.total_tokens || 0) / 1e6) * 39).toFixed(2), at, generationHistory:[{file, prompt, at, remoteTaskId:job.remoteTaskId}], previous:null};
fs.mkdirSync('$D/state/visuals', {recursive:true}); fs.writeFileSync('$D/state/visuals/shot_001.json', JSON.stringify(value, null, 1)); console.log('登记生成素材', value.remoteTaskId, value.tokens, 'token');"
  # shot_002：客户素材；shot_003、shot_004：一镜客户素材、一镜代码渲染（整屏）
  CLIP=$(node scripts/mcp-call.mjs tools/footage.mjs search_footage '{"query":"学生 做题 书桌","limit":3}' | node -e "const t=require('fs').readFileSync(0,'utf8'); const m=t.match(/\"(?:clipId|id)\"\s*:\s*\"([^\"]+)\"/); console.log(m?m[1]:'')")
  echo "客户素材 clip: $CLIP"
  call footage use_footage "{\"shot_id\":\"shot_002\",\"clip_id\":\"$CLIP\",\"why\":\"预检：客户素材\"}" | head -c 800; echo
  CLIP2=$(node scripts/mcp-call.mjs tools/footage.mjs search_footage '{"query":"老师 讲课","limit":3}' | node -e "const t=require('fs').readFileSync(0,'utf8'); const m=t.match(/\"(?:clipId|id)\"\s*:\s*\"([^\"]+)\"/); console.log(m?m[1]:'')")
  echo "客户素材 clip2: $CLIP2"
  call footage use_footage "{\"shot_id\":\"shot_003\",\"clip_id\":\"$CLIP2\",\"why\":\"预检：客户素材\"}" | head -c 800; echo
  call card render_card '{"name":"预检-题目","shot_id":"shot_004","html":"<div style=\"font-size:72px;color:#222;background:#f4efe3;padding:80px;height:100%;box-sizing:border-box;font-family:PingFang SC\">已知 x &gt; 0，<br>x + a/x ≥ 2 恒成立，求 a 的范围</div>","why":"预检：代码渲染整屏"}' | head -c 800; echo
  # 包装：每镜一处大字，shot_002 加一张贴纸
  call packaging set_packaging '{"shot_id":"shot_001","intensity":"strong","texts":[{"text":"陌生题","asr_phrase":"陌生题","sync_char":"陌","role":"main","beat":"peak","box":{"x":300,"y":200,"w":400,"h":220}}]}' | head -c 600; echo
  call packaging set_packaging '{"shot_id":"shot_002","intensity":"accent","texts":[{"text":"下不了笔","asr_phrase":"下不了笔","sync_char":"下","role":"main","beat":"peak","box":{"x":80,"y":150,"w":420,"h":200}}],"sticker":{"sticker_id":"sticker.capybara.awkward.v1","box":{"x":650,"y":150,"w":250,"h":300}}}' | head -c 600; echo
  call packaging set_packaging '{"shot_id":"shot_003","intensity":"accent","texts":[{"text":"十年毕业班","asr_phrase":"十年毕业班","sync_char":"十","role":"main","beat":"support","box":{"x":80,"y":120,"w":500,"h":200}}]}' | head -c 600; echo
  call packaging set_packaging '{"shot_id":"shot_004","intensity":"quiet","texts":[]}' | head -c 400; echo
  call compose check_ready '{}'
  ;;
generate)
  call generate estimate_generation '{"shot_ids":["shot_001","shot_002","shot_003","shot_004"]}'
  # 拼出 Seedance 请求、确认提交入口和 Key，不提交（和 generateOne 用同一套 3050 函数）
  node --input-type=module -e "
const {studioImport, caseValue} = await import('./tools/lib/env.mjs');
const lib = await studioImport('pipeline-studio/lib/seedance-video.mjs');
const {resolveSeedanceApiKey} = await studioImport('pipeline-studio/lib/seedance-credentials.mjs');
const fs = await import('node:fs');
const src = fs.readFileSync(new URL('../case-driven-studio/pipeline-studio/lib/seedance-video.mjs', 'file://' + process.cwd() + '/'), 'utf8');
const base = src.match(/https:\/\/[a-z0-9.\-]+\/api\/v3/u)?.[0] || '(没在源码里找到地址常量)';
const built = lib.buildSeedanceRequest({generationKind:'video', generationPrompt:'预检：一个学生在书桌前看着试卷皱眉', aspectRatio:'16:9', visualContent:''}, {timeline:{fps:30, totalFrames:33}}, {durationSeconds:4, resolution:'720p', productReferences:{required:false}, styleReference:null});
console.log('提交入口', base + '/contents/generations/tasks', '| 方法 POST | 模型', built.body.model, '| 时长', built.body.duration ?? built.body.content?.find(x=>x.type==='text')?.text?.match(/--(?:dur|duration) \d+/u)?.[0] ?? '见请求', '| content 段数', built.body.content.length);
console.log('Key 在钥匙串里:', Boolean(resolveSeedanceApiKey().apiKey), '| seedanceRequest 是函数:', typeof lib.seedanceRequest === 'function', '| downloadVideo 是函数:', typeof lib.downloadVideo === 'function');
console.log('请求文字（前 200 字）:', JSON.stringify(built.body.content.find(x=>x.type==='text')?.text || '').slice(0, 200));"
  ;;
film)
  curl -s -m 5 -o /dev/null -w "3050 http %{http_code}\n" http://127.0.0.1:3050/api/projects
  call compose build_film '{"name":"预检v24"}'
  node -e "const f=require('./$D/state/film.json'); const v=f.versions.at(-1); console.log(JSON.stringify(v, null, 1).slice(0, 1500))"
  ;;
*) echo "用法：bash scripts/preflight-v24.sh voice|visuals|generate|film"; exit 2;;
esac
