#!/bin/bash
# v2.5 小预检（产物留在 runs/_preflight-v25，不删）：百炼配一小段（几分钱）、不调 Seedance（借 v3b 的现成片段）、本地 3050 导出。
# 查四件事：音效默认出声（导出的片子里大字和贴纸入场处有音效）、字幕显示 f(x) 不显示读音、代码渲染的叠层合成进去、参考图处理（另见 style-ref/）。
#   bash scripts/preflight-v25.sh prep    配音 + 切镜 + 画面 + 包装
#   bash scripts/preflight-v25.sh film    build_film + 检查
cd "$(dirname "$0")/.."
D=runs/_preflight-v25; mkdir -p $D/state
export AGENT_RUN_DIR=$PWD/$D AGENT_FILM_DIR=$PWD/$D AGENT_NAME=preflight
[ -f $D/task.json ] || node -e "const fs=require('fs'); const t=JSON.parse(fs.readFileSync('tasks/xes-0to1-full-v25.json','utf8')); fs.writeFileSync('$D/task.json', JSON.stringify({task:{...t, name:'预检v25', targetSeconds:5, note:'v2.5 小预检'}}, null, 1))"
call() { echo "---- $1.$2"; node scripts/mcp-call.mjs "tools/$1.mjs" "$2" "${3:-{\}}" --save $D/img; echo "[exit $?]"; }
case "$1" in
prep)
  call voice synthesize_voiceover '{"paragraphs":["考试碰到陌生题，你是不是盯着题目半天下不了笔？","别急着套步骤，先看艾弗艾克斯在考什么，再找突破口，一步一步往下做。"],"display":[{"spoken":"先看艾弗艾克斯在考什么，","display":"先看f(x)在考什么，"}]}' | head -c 900; echo
  node -e "const fs=require('fs'); const f='$D/task.json'; const j=JSON.parse(fs.readFileSync(f,'utf8')); j.task.targetSeconds=Math.round(require('./$D/state/voice.json').durationSeconds); fs.writeFileSync(f, JSON.stringify(j, null, 1)); console.log('预检目标时长改成', j.task.targetSeconds, '秒；显示 / 念法', JSON.stringify(require('./$D/state/voice.json').displayPairs))"
  call shots cut_shots '{"shots":[{"paragraph":1,"text":"考试碰到陌生题，"},{"paragraph":1,"text":"你是不是盯着题目半天下不了笔？"},{"paragraph":2,"text":"别急着套步骤，先看艾弗艾克斯在考什么，"},{"paragraph":2,"text":"再找突破口，一步一步往下做。"}]}' | head -c 600; echo
  node --input-type=module -e "
import fs from 'node:fs'; import path from 'node:path';
const src = path.resolve('../case-driven-studio/runs/video-xes-0to1-spine__shot_001/assets/generated-images/shot_001-base-001-310688a4ba16.mp4');
const job = JSON.parse(fs.readFileSync('../case-driven-studio/runs/video-xes-0to1-spine__shot_001/assets/seedance-jobs/image_001.json', 'utf8'));
const file = path.resolve('$D/state/media/generated/shot_001-preflight.mp4'); fs.mkdirSync(path.dirname(file), {recursive:true}); fs.copyFileSync(src, file);
const at = new Date().toISOString(), prompt = '（借 v3b 第 1 镜真实生成的片段，不调 Seedance）';
fs.mkdirSync('$D/state/visuals', {recursive:true}); fs.writeFileSync('$D/state/visuals/shot_001.json', JSON.stringify({shotId:'shot_001', kind:'generated', file, prompt, duration:4, why:'预检', remoteTaskId:job.remoteTaskId, tokens:job.response?.usage?.total_tokens ?? null, at, generationHistory:[{file, prompt, at, remoteTaskId:job.remoteTaskId}], previous:null}, null, 1)); console.log('登记生成素材');"
  for S in shot_002 shot_003 shot_004; do call card render_card "{\"name\":\"预检底板$S\",\"shot_id\":\"$S\",\"html\":\"<div style=\\\"width:100%;height:100%;background:#f4efe3\\\"></div>\",\"why\":\"预检：整屏底板\"}" | head -c 160; echo; done
  call card render_card '{"name":"预检叠层","shot_id":"shot_003","box":{"x":120,"y":200,"w":520,"h":260},"html":"<div style=\"font-size:64px;color:#222;font-family:PingFang SC;padding:24px\">x + a/x ≥ 2</div>","why":"预检：叠在主画面上的证据层"}' | head -c 300; echo
  call packaging set_packaging '{"shot_id":"shot_001","intensity":"strong","texts":[{"text":"陌生题","asr_phrase":"陌生题","sync_char":"陌","role":"main","beat":"peak","box":{"x":300,"y":200,"w":400,"h":220}}],"sticker":{"sticker_id":"sticker.capybara.awkward.v1","box":{"x":700,"y":150,"w":220,"h":300}}}' | head -c 400; echo
  call packaging set_packaging '{"shot_id":"shot_003","intensity":"accent","texts":[{"text":"f(x)","asr_phrase":"艾弗艾克斯","sync_char":"艾","role":"main","beat":"peak","box":{"x":650,"y":220,"w":280,"h":200}}]}' | head -c 400; echo
  call compose check_ready '{}'
  ;;
film)
  curl -s -m 5 -o /dev/null -w "3050 http %{http_code}\n" http://127.0.0.1:3050/api/projects
  call compose build_film '{"name":"预检v25"}' | head -c 1500; echo
  F=$(node -e "console.log(require('./$D/state/film.json').versions.at(-1).file)"); P=$(node -e "console.log(require('./$D/state/film.json').versions.at(-1).projectId)")
  M=../case-driven-studio/multi-shot-projects/$P/runtime/authoring.multi-shot.v1.json
  node -e "const m=require('./$M'); console.log('字幕用的字（fullAsr）:', JSON.stringify(m.fullAsr)); for (const c of m.contentShots) console.log(c.shotId, c.authoring.elements.map(e=>e.type+':'+(e.text||e.stickerId||e.assetId)+':'+(e.soundEffectId ?? '静音')+'@'+e.startFrame).join(' | '))"
  mkdir -p $D/check; ffmpeg -v error -y -i "$F" -ac 1 -ar 44100 $D/check/film.wav
  python3 tools/lib/sfx_onsets.py $D/check/film.wav | node -e "const j=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log('成片音轨里的突变（秒）:', j.onsets.join(' '))"
  for t in 0.9 5.6; do ffmpeg -v error -y -ss $t -i "$F" -frames:v 1 -vf scale=640:-2 $D/check/f-$t.jpg; done
  ffmpeg -v error -y -i $D/check/f-0.9.jpg -i $D/check/f-5.6.jpg -filter_complex hstack $D/check/sheet.jpg && echo "抽帧 $D/check/sheet.jpg"
  ;;
*) echo "用法：bash scripts/preflight-v25.sh prep|film"; exit 2;;
esac
