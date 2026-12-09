#!/bin/bash
# v2.5 全流程重跑（v25b）：3050 和测试都用 scripts/detach.py 脱离终端在后台跑（App 重启、终端标签关掉都不受影响），
# 命令、PID、日志都记进 runs/full-v25b-启动说明.md。
#   bash scripts/start-v25b.sh studio   起 3050（已经在跑就不动），等它能响应
#   bash scripts/start-v25b.sh run      用 v25 任务单开新 run（目录名带 v25b）
cd "$(dirname "$0")/.."
AGENT=$PWD; STUDIO=$(cd ../case-driven-studio && pwd); NOTE=runs/full-v25b-启动说明.md
note() { printf '%s\n' "$@" >> "$NOTE"; }
[ -f "$NOTE" ] || printf '# v2.5 全流程重跑（v25b）启动说明\n\n上一次（runs/20261117-1518-xes-0to1-full-v25）只做完第 0 步就停了：桌面 App 重启把终端标签连同 3050 和测试一起关了。这次两个进程都用 scripts/detach.py 开新会话、脱离终端在后台跑。\n\n收（停）的时候：kill <PID>；测试的大脑（Codex）是测试进程的子进程，停测试前先确认要停。\n\n' > "$NOTE"
case "$1" in
studio)
  if curl -s -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:3050/api/projects | grep -q 200; then echo "3050 已经在跑，不动"; exit 0; fi
  LOG=$STUDIO/.runtime/studio-3050-v25b.log; mkdir -p "$(dirname "$LOG")"
  PID=$(cd "$STUDIO" && python3 "$AGENT/scripts/detach.py" "$LOG" env MONTAGE_PIPELINE_PORT=3050 STUDIO_TRANSITION_AUTO_UNDERSTAND=0 TTS_ALIGNMENT_PYTHON_PATH="$STUDIO/.runtime/fa-zh-venv/bin/python" node pipeline-studio/server.mjs)
  for i in $(seq 1 60); do curl -s -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:3050/api/projects | grep -q 200 && break; sleep 5; done
  CODE=$(curl -s -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:3050/api/projects)
  note "## 3050（$(date '+%F %T') 起）" "" "- PID：$PID" "- 日志：$LOG" "- 命令（在 experiments/case-driven-studio 下）：\`python3 ../film-agent-20261116/scripts/detach.py <日志> env MONTAGE_PIPELINE_PORT=3050 STUDIO_TRANSITION_AUTO_UNDERSTAND=0 TTS_ALIGNMENT_PYTHON_PATH=<本目录>/.runtime/fa-zh-venv/bin/python node pipeline-studio/server.mjs\`" "- 起来后 http://127.0.0.1:3050/api/projects 返回 $CODE" ""
  echo "3050 PID ${PID}，响应 ${CODE}，日志 ${LOG}"
  ;;
run)
  RUN=runs/$(date '+%Y%m%d-%H%M')-xes-0to1-full-v25b; LOG=$AGENT/runs/full-v25b-console.log
  PID=$(python3 scripts/detach.py "$LOG" node runtime/run.mjs tasks/xes-0to1-full-v25.json --run-dir "$RUN")
  sleep 3
  note "## 测试（$(date '+%F %T') 开跑）" "" "- PID：${PID}（runtime/run.mjs；大脑 Codex 是它的子进程）" "- 运行目录：experiments/film-agent-20261116/$RUN" "- 控制台日志：${LOG}；编排器日志：${RUN}/orchestrator.log" "- 命令（在 experiments/film-agent-20261116 下）：\`python3 scripts/detach.py runs/full-v25b-console.log node runtime/run.mjs tasks/xes-0to1-full-v25.json --run-dir $RUN\`" "- 任务单同 v25（tasks/xes-0to1-full-v25.json），规则同 v2.5" ""
  echo "测试 PID ${PID}，运行目录 ${RUN}，日志 ${LOG}"
  ;;
*) echo "用法：bash scripts/start-v25b.sh studio|run"; exit 2;;
esac
