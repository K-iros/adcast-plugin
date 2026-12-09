---
name: adcast-material-library
tools: ["adcast_material_library"]
description: 口播角色素材库：图片或「视频+时间点」入库、手填基础标签、哈希去重、列表/查询/归档。需要把参考图/视频沉淀成可复用素材时用。
---

# adcast 素材库

用于把口播角色的参考素材入库。每个项目一个独立 workspace；先初始化再用。

## 命令

```powershell
$REPO = "D:\Work\bilibili\ad-casting-agent"
$WS   = "<项目 workspace 绝对路径>"

# 初始化（只一次）
uv run --directory $REPO python -m src.adcast.cli --workspace $WS workspace init --name "<项目名>"

# 看基础标签可选值
uv run --directory $REPO python -m src.adcast.cli --workspace $WS tags catalog

# 图片入库
uv run --directory $REPO python -m src.adcast.cli --workspace $WS materials add `
  --file "<图片绝对路径>" `
  --tag gender=女 --tag age_band=25-30 --tag role=职场白领 `
  --tag body=匀称 --tag hair=黑长直 --tag face_vibe=清秀 --tag makeup=淡妆

# 视频入库：必须给时间点（秒），抽一帧当参考图
uv run --directory $REPO python -m src.adcast.cli --workspace $WS materials add `
  --file "<视频绝对路径>" --timestamp 12.5 `
  --tag gender=女 --tag age_band=25-30 --tag role=职场白领

# 查询 / 归档
uv run --directory $REPO python -m src.adcast.cli --workspace $WS materials list --query "职场" --limit 20
uv run --directory $REPO python -m src.adcast.cli --workspace $WS materials get --id M0001
uv run --directory $REPO python -m src.adcast.cli --workspace $WS materials archive --id M0001
```

## 规则

- 只写基础属性：`gender/age_band/role` 必填，`body/hair/face_vibe/makeup/marks` 可选。
- 不写 performance（语速/手势/笑容/眨眼/停顿）、relationship、styling、camera、personality、marital。
- 视频必须 `--timestamp`；图片不能给 `--timestamp`。
- 重复入库（同一文件/同一视频同一时间点）返回已有 `material_id` 并标 `deduped:true`。
- 不做人脸检测/清洗；用户负责选一帧清晰的参考图。

## 返回

stdout 是一个 JSON：`ok`、`data.material_id`、`data.deduped`、`data.base_tags`、`data.source`、`data.frame`。失败看 `error.code/hint`。
