---
name: adcast-character-production
tools: ["adcast_character_production"]
description: 从 1–3 个素材或图片生产可复用口播角色：继承/覆盖基础标签、聚合 fit、按参考图集合去重。素材入库后需要沉淀成角色时用。
---

# adcast 角色生产

把一个或多个素材变成角色记录。参考图 1–3 张；按参考图 sha256 集合去重。

## 命令

```powershell
$REPO = "D:\Work\bilibili\ad-casting-agent"
$WS   = "<项目 workspace>"

# 从已有素材生产（不传 --tag 就继承第一个素材的基础标签）
uv run --directory $REPO python -m src.adcast.cli --workspace $WS characters produce `
  --material M0001 --name "职场女性 A"

# 多个素材 / 覆盖标签
uv run --directory $REPO python -m src.adcast.cli --workspace $WS characters produce `
  --material M0001 --material M0002 --name "职场女性 A" `
  --tag gender=女 --tag age_band=25-30 --tag role=职场白领 `
  --tag hair=黑长直 --tag face_vibe=清秀 --tag makeup=淡妆

# 直接给图片：会先自动入库，必须同时给标签
uv run --directory $REPO python -m src.adcast.cli --workspace $WS characters produce `
  --image "<图片绝对路径>" `
  --tag gender=女 --tag age_band=25-30 --tag role=职场白领
```

## 规则

- 参考图 1–3 张；超过 3 张直接拒绝。
- 不给 `--tag` 时继承第一个素材；多个素材标签冲突时保留第一个已存在的字段。
- 重复参考图集合返回已有角色并标 `deduped:true`；`--merge-tags` 只补空字段。
- 只写基础标签；fit 作为独立匹配元数据。
- 权利字段只占位，不自动确认。

## 返回

`data.character_id`（CH0001…）、`data.reference_images[]`、`data.identity`、`data.deduped`。
