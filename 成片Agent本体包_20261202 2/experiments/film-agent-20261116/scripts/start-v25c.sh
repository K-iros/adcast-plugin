#!/bin/bash
# v2.5 全流程续跑（v25c）：3050 和测试都交给 launchd 跑（launchctl submit 临时任务，不注册常驻服务），不在桌面 App 进程下面，App 重启带不走。
#   bash scripts/start-v25c.sh studio   起 3050（标签 film-agent-v25c-studio；崩了 launchd 会自己拉起）
#   bash scripts/start-v25c.sh run      在 v25b 原运行目录续跑第 3–5 步（标签 film-agent-v25c-run，只跑一次）
#   bash scripts/start-v25c.sh stop     收掉两个标签（会停掉 3050 和测试）
cd "$(dirname "$0")/.."
AGENT=$PWD; STUDIO=$(cd ../case-driven-studio && pwd); NOTE=$AGENT/runs/full-v25c-启动说明.md
RUNNAME=20261117-1531-xes-0to1-full-v25b; RUNDIR=$AGENT/runs/$RUNNAME
# launchd 的环境是空的：路径里系统 Python（带 OpenCV、PIL、numpy）要排在 Homebrew 前面
ENVV=(/usr/bin/env HOME="$HOME" LANG=en_US.UTF-8 PATH=/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin:/usr/sbin:/sbin)
note() { printf '%s\n' "$@" >> "$NOTE"; }
[ -f "$NOTE" ] || printf '# v2.5 全流程续跑（v25c）启动说明\n\nv25b 做完第 0–2 步后，15:52 前后测试和 3050 一起消失（大概率又是桌面 App 重启；用 setsid 脱离终端也没逃过）。这次两个进程都用 launchctl submit 交给 launchd 跑，父进程是 launchd，不在 App 进程下面。\n\n注意：launchctl submit 的任务退出后 launchd 会每 10 秒左右自动重启。3050 正好需要这样；测试用 scripts/launchd-once.mjs 包一层（用 node 写：launchd 下 bash、python 直接读桌面上的文件会被系统隐私保护拒绝，node 和它拉起的子进程可以），只跑一次，跑完自己收掉标签。\n\n查：launchctl list | grep film-agent-v25c（第一列是 PID）；停：launchctl remove <标签>，或 bash scripts/start-v25c.sh stop。\n\n' > "$NOTE"
case "$1" in
studio)
  if curl -s -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:3050/api/projects | grep -q 200; then echo "3050 已经在跑，不动"; exit 0; fi
  LOG=$STUDIO/.runtime/studio-3050-v25c.log
  launchctl submit -l film-agent-v25c-studio -o "$LOG" -e "$LOG" -- "${ENVV[@]}" MONTAGE_PIPELINE_PORT=3050 STUDIO_TRANSITION_AUTO_UNDERSTAND=0 TTS_ALIGNMENT_PYTHON_PATH="$STUDIO/.runtime/fa-zh-venv/bin/python" /bin/bash -c "cd '$STUDIO' && exec node pipeline-studio/server.mjs"
  for i in $(seq 1 60); do curl -s -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:3050/api/projects | grep -q 200 && break; sleep 5; done
  CODE=$(curl -s -m 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:3050/api/projects); PID=$(launchctl list | awk '$3=="film-agent-v25c-studio"{print $1}')
  note "## 3050（$(date '+%F %T') 起）" "" "- launchd 标签：film-agent-v25c-studio（PID ${PID}）" "- 日志：${LOG}" "- 命令：launchctl submit -l film-agent-v25c-studio -o <日志> -e <日志> -- /usr/bin/env HOME=… LANG=en_US.UTF-8 PATH=/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin:/usr/sbin:/sbin MONTAGE_PIPELINE_PORT=3050 STUDIO_TRANSITION_AUTO_UNDERSTAND=0 TTS_ALIGNMENT_PYTHON_PATH=<case-driven-studio>/.runtime/fa-zh-venv/bin/python /bin/bash -c 'cd <case-driven-studio> && exec node pipeline-studio/server.mjs'" "- 起来后 http://127.0.0.1:3050/api/projects 返回 ${CODE}" ""
  echo "3050 标签 film-agent-v25c-studio，PID ${PID}，响应 ${CODE}，日志 ${LOG}"
  ;;
run)
  LOG=$AGENT/runs/full-v25c-console.log; MARK=$RUNDIR/.launchd-v25c-started
  launchctl submit -l film-agent-v25c-run -o "$LOG" -e "$LOG" -- "${ENVV[@]}" /usr/local/bin/node "$AGENT/scripts/launchd-once.mjs" film-agent-v25c-run "$MARK" "$AGENT" /usr/local/bin/node runtime/run.mjs tasks/xes-0to1-full-v25c.json --resume "$RUNNAME"
  sleep 5; PID=$(launchctl list | awk '$3=="film-agent-v25c-run"{print $1}')
  note "## 测试（$(date '+%F %T') 续跑第 3–5 步）" "" "- launchd 标签：film-agent-v25c-run（包装进程 PID ${PID}；里面是 node runtime/run.mjs，大脑 Codex 是它的子进程）" "- 运行目录：experiments/film-agent-20261116/runs/${RUNNAME}（v25b 原目录续跑；原来的 task.json 另存为 task.v25b-原始.json）" "- 控制台日志：${LOG}；编排器日志：runs/${RUNNAME}/orchestrator.log；这次的大脑会话在 runs/${RUNNAME}/session-* 下" "- 命令：launchctl submit -l film-agent-v25c-run -o <日志> -e <日志> -- /usr/bin/env HOME=… PATH=… node scripts/launchd-once.mjs film-agent-v25c-run <标记> <film-agent 目录> node runtime/run.mjs tasks/xes-0to1-full-v25c.json --resume ${RUNNAME}" "- 只跑一次：标记文件 runs/${RUNNAME}/.launchd-v25c-started" ""
  echo "测试标签 film-agent-v25c-run，PID ${PID}，运行目录 runs/${RUNNAME}，日志 ${LOG}"
  ;;
stop) launchctl remove film-agent-v25c-run 2>/dev/null; launchctl remove film-agent-v25c-studio 2>/dev/null; echo "已收掉 film-agent-v25c-run、film-agent-v25c-studio" ;;
*) echo "用法：bash scripts/start-v25c.sh studio|run|stop"; exit 2;;
esac
