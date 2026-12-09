# Windows 降级启动说明

探索版本体包不含 3050（`case-driven-studio`）和案例 full-cases，也没有 Codex/agy。为在 Windows 本机启动导演并验证 adcast 能力，新增了 **降级启动模式**。

## 能做什么

- 导演进程能在 Windows 上启动，大脑用本机 `~/.deepseek_key` 的 DeepSeek（`deepseek-flash`）。
- 导演能调用：
  - `adcast_material_library`
  - `adcast_character_library`
  - `adcast_character_production`
  - `adcast_casting`
  - `adcast_image_generation`（`paid=false` 时只能 `dry_run` / mock）
  - `workspace` 和 `skills` 工具
- 已实测一条烟测：空库 → 入库 M0001 → 生产 CH0001 → 选角 RUN0001（ready，score 1.0）→ 生图 dry_run；25 秒完成，未花钱、未出图。

## 不能做什么

- 没有 3050，不能用 `case`、`compare`、`voice`、`generate`、`compose` 等完整成片工具；**不出成片、不配音、不生成视频**。
- 没有案例数据，不能做案例对照、总纲分段块校验。
- DeepSeek `deepseek-flash` 是文本模型，**读不到工具返回的图片**；adcast 生成图会落盘并给路径，但模型看不到图本身。

## 启动

```powershell
cd "D:\Work\bilibili\成片Agent本体包（探索版）\成片Agent本体包_20261202 2\experiments\film-agent-20261116"

# 1) 检查关键项（Node/ffmpeg/Chrome/DeepSeek key/ad-cast Python）
powershell -ExecutionPolicy Bypass -File scripts\win-doctor.ps1

# 2) 只装配，不调大脑
powershell -ExecutionPolicy Bypass -File scripts\win-start.ps1 -Dry

# 3) 跑 adcast 烟测（会调用 DeepSeek，费用很小）
powershell -ExecutionPolicy Bypass -File scripts\win-start.ps1
```

等价手写命令：

```powershell
$env:AGENT_ENV_FILE = "$PWD\environment.windows.json"
node runtime/run.mjs tasks/adcast-win-smoke.json
```

运行结果在 `runs\<时间>-adcast-win-smoke\`：

- `result.json`：导演交付 JSON；
- `events.jsonl` / `timeline.jsonl`：DeepSeek 工具调用过程；
- `calls.jsonl`：MCP 工具调用；
- `adcast-workspace/`：本片的素材库、角色库、run 结果。

## 配置

`environment.windows.json` 由 `scripts/create-windows-env.mjs` 从 `environment.json` 生成：

- `defaultBrain = deepseek`，适配器 `brains/deepseek.mjs`；
- `chrome` 指向系统 Chrome；
- 新打法 `adcast-win`：只挂 `workspace` + `adcast` + `skills`，不挂 case/compare/3050；
- `tasks/adcast-win-smoke.json`：Windows 降级烟测任务单。

重新生成：

```powershell
node scripts/create-windows-env.mjs
```

## 读取 ad-cast 插件的真实 skill（本地副本）

`plugins/adcast/` 是 ad-cast 插件 skill 的本地副本；`environment.json` / `environment.windows.json` 的 `plugins` 段指向它：

```json
"plugins": {
  "adcast": {
    "enabled": true,
    "root": "plugins/adcast",
    "skills": ".",
    "source": "D:/Work/bilibili/ad-casting-agent"
  }
}
```

同步源仓库更新：

```powershell
node scripts/sync-adcast-plugin.mjs
```

探索版的 `skills` 工具扫描 `plugins/adcast/*/SKILL.md`，列出/读取 5 份真实插件 skill：

- `adcast-material-library`
- `adcast-character-library`
- `adcast-character-production`
- `adcast-casting`
- `adcast-image-generation`

每份 SKILL.md 的 frontmatter `tools` 映射到对应 MCP 工具；`read_skill` 会在正文后附上“可调用的 MCP 工具”，导演按 `action` 调工具，不执行 skill 里的 CLI 命令。

已验证：
- `skills.list_skills` 的 `文件` 字段指向 `...\film-agent-20261116\plugins\adcast\...\SKILL.md`；
- `runs/win-adcast-plugin-local-smoke/` 中导演读取了这 5 份本地插件 skill，并完成入库/角色/选角/dry-run 生图。

## DeepSeek key

- 优先读环境变量 `DEEPSEEK_API_KEY`；
- 否则读 `~/.deepseek_key`（一行 key）。
- 当前可用模型：`deepseek-flash`、`deepseek-v4-pro`；默认 `deepseek-flash`。
- key 只在本机使用，不写进仓库/日志。

## 后续接完整流程

需要把 `case-driven-studio`（3050）和 `full-cases`/蓝图/asr 数据放回：

- `environment.json` 的 `studio.root` 指向它；
- `cases.<id>.dir/blueprint/asr/frames10fps` 指向真实数据；
- 补 HyperFrames、Chrome、Codex/agy（或继续用 DeepSeek + 3050 工具）后，再跑 `tasks/xes-0to1-*.json`。

当前 Windows 降级模式只保证「导演 + adcast」能启动和调用，不冒充完整成片。
