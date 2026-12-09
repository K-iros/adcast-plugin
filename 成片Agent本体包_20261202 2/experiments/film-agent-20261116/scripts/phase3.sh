#!/bin/zsh
# 阶段 3：在终端面板（沙箱外）启动导演出片，输出同时写到 runs/phase3-console.log
cd "$(dirname "$0")/.." && node runtime/run.mjs tasks/xes-0to1-01.json 2>&1 | tee runs/phase3-console.log
