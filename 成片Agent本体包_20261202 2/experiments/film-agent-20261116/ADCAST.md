# adcast 接入说明（探索版）

本包已接入 ad-cast 插件，导演可以在第 0/2/3 步调用/搜索口播角色能力。

## 接入点

- `tools/adcast.mjs`：MCP stdio 服务，5 个工具：
  - `adcast_material_library`
  - `adcast_character_library`
  - `adcast_character_production`
  - `adcast_casting`
  - `adcast_image_generation`
- `environment.json`：
  - `tools.adcast` 注册服务；
  - `adcast.repo` / `adcast.python` 指向 ad-casting 仓库；
  - `playbooks.case-0to1.steps` 第 0/2/3 步挂 `adcast`；
  - `narrow.adcast`：第 0/2 步只给素材/角色/选角，第 3 步才给生图。
- `skills/case-0to1/adcast.md`：步骤 skill，导演需要口播角色时读。
- `roles/director.md`：资料和子 Agent 一节提示用 `adcast`。
- `runtime/assemble.mjs`：只把 `DASHSCOPE_*` / `ADCAST_*` 环境变量传给 `adcast` 工具进程。

## 数据位置

每部片独立：

- workspace：`runs/<run>/adcast-workspace/`
- 图片：`runs/<run>/state/adcast-artifacts/adcast/<RUN>/`

工具第一次调用会自动 `workspace init`。

## 环境变量

```powershell
$env:DASHSCOPE_BASE_URL="https://<workspace-id>.cn-beijing.maas.aliyuncs.com/api/v1"
$env:DASHSCOPE_API_KEY="<set in shell; never commit>"
$env:DASHSCOPE_IMAGE_MODEL="wan2.5-i2i-preview"
```

不配 key 时只能用 `provider=mock` 或 `dry_run=true`。

## 导演怎么用

1. `adcast_material_library`（action=list/add）：看/存口播角色素材；视频要 `timestamp`。
2. `adcast_character_production`（action=produce）：从素材生成角色。
3. `adcast_casting`（action=run）：按 brief + product 选角，拿 identity/scene/image prompt 和参考图。
4. `adcast_image_generation`（action=generate）：先 `dry_run=true`，再真实提交；`submitted` 后 `poll`。给 `shot_id` 会把生成图存成这一镜主画面；`as_layer=true` 只存成图片给 `footage.place(kind=layers)`。

边界：生成图只作示意/参考，不冒充具体真人，不自动启用 digital_human。v1 权利字段只占位。

## 读取 ad-cast 插件的真实 skill（本地副本）

`plugins/adcast/` 是 ad-cast 插件 skill 的本地副本；`environment.json` 的 `plugins.adcast.root` 指向 `plugins/adcast`，`skills` 为 `.`。

- `node scripts/sync-adcast-plugin.mjs` 从 `D:/Work/bilibili/ad-casting-agent/skills` 重新同步；
- `skills.list_skills` 会显示 5 份“外部插件 skill”：material-library / character-library / character-production / casting / image-generation，`文件` 字段指向本目录；
- `skills.read_skill` 返回插件原文，并附上对应 MCP 工具（`adcast_*`）和 `action` 用法；
- 导演没有 shell，不执行 SKILL.md 里的 CLI 命令，而是调对应 MCP 工具；
- 已验证运行：`runs/win-adcast-plugin-local-smoke/`（导演读了 5 份本地插件 skill，完成入库→角色→选角→dry-run 生图）。

## Windows 降级启动

见 `WINDOWS.md`。当前已可启动「DeepSeek 导演 + adcast」：

```powershell
powershell -ExecutionPolicy Bypass -File scripts\win-doctor.ps1
powershell -ExecutionPolicy Bypass -File scripts\win-start.ps1 -Dry
powershell -ExecutionPolicy Bypass -File scripts\win-start.ps1
```

烟测任务：`tasks/adcast-win-smoke.json`；成功样例在 `runs/win-adcast-smoke/`。它不依赖 3050/案例数据，不出成片；完整成片仍需 `case-driven-studio` 和 full-cases。

## 自测

```bash
# 列工具
AGENT_RUN_DIR=runtime/adcast-smoke node scripts/mcp-call.mjs tools/adcast.mjs --list

# 目录
AGENT_RUN_DIR=runtime/adcast-smoke node scripts/mcp-call.mjs tools/adcast.mjs adcast_material_library '{"action":"catalog"}'
```

ad-cast 仓库自身的测试：

```bash
cd D:/Work/bilibili/ad-casting-agent
uv run pytest tests/adcast -q
```
