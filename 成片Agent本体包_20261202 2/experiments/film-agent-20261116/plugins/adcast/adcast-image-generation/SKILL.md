---
name: adcast-image-generation
tools: ["adcast_image_generation"]
description: 用选中角色的 1–3 张参考图，调 Wan 2.5 i2i 或 mock 生成竖屏角色图；支持 dry_run、submit、poll，图片落 artifacts。需要在选角后生成角色参考图时用。
---

# adcast 参考图生图

真实 provider 是 `wan2.5-i2i-preview`（异步任务 + 轮询）；`mock` 用于离线验证。没有参考图直接拒绝。

## 环境变量

```powershell
$env:DASHSCOPE_BASE_URL="https://<workspace-id>.cn-beijing.maas.aliyuncs.com/api/v1"
$env:DASHSCOPE_API_KEY="<只放环境变量，绝不提交>"
$env:DASHSCOPE_IMAGE_MODEL="wan2.5-i2i-preview"
```

## 命令

```powershell
$REPO = "D:\Work\bilibili\ad-casting-agent"
$WS   = "<项目 workspace>"
$ART  = "<artifacts 目录>"

# 先看请求：不花钱、不需要 key
uv run --directory $REPO python -m src.adcast.cli --workspace $WS --artifacts-dir $ART `
  images generate --run RUN0001 --provider wan --dry-run

# 提交（默认不等待）；返回 submitted 后用 poll
uv run --directory $REPO python -m src.adcast.cli --workspace $WS --artifacts-dir $ART `
  images generate --run RUN0001 --provider wan --wait-seconds 0

# 收结果（最多等 120 秒；不要重复提交）
uv run --directory $REPO python -m src.adcast.cli --workspace $WS --artifacts-dir $ART `
  images poll --run RUN0001 --job-id JOB0001 --wait-seconds 120

# 查看任务
uv run --directory $REPO python -m src.adcast.cli --workspace $WS images list --run RUN0001
uv run --directory $REPO python -m src.adcast.cli --workspace $WS images get --run RUN0001 --job-id JOB0001
```

## 规则

- 参考图 1–3 张；没有参考图直接拒绝。
- 9:16 用 `960*1696`；`1080*1920` 不是 Wan 2.5 合法尺寸。
- `n=1`、`prompt_extend=false`；一次只提交一张。
- `status=submitted` 时用 `poll`，不要重复提交付费任务。
- 成片 Agent 里给 `shot_id` 会把生成图存成这一镜的主画面（写 `state/images/<id>.json` + `state/visuals/<shot>.json`）；`as_layer=true` 只存成图片，给 `footage.place(kind=layers)` 叠层用。
- 成功 URL 24 小时过期；CLI 会立即下载到 CAS/artifacts，不要只保存 URL。
- `paid=false` 的任务单禁止真实生图；只用 `dry_run` 或 `provider=mock`。
- 生成图只作示意/参考，不冒充具体真人。

## 返回

`data.status`（`dry_run/submitted/generated/failed`）、`data.job_id`、`data.task_id`、`data.asset`（`asset_id/local_path/url/sha256/width/height/provider/model`）。
