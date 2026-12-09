---
name: adcast-character-library
tools: ["adcast_character_library"]
description: 口播角色库管理：列表/搜索/查看/改基础标签/归档/重复检查。需要了解已有可复用角色、筛选角色或修正标签时用。
---

# adcast 角色库

角色是「基础标签 + 1–3 张参考图 + identity_key/description + fit」的沉淀资产。每个项目独立 workspace。

## 命令

```powershell
$REPO = "D:\Work\bilibili\ad-casting-agent"
$WS   = "<项目 workspace>"

# 列表/搜索
uv run --directory $REPO python -m src.adcast.cli --workspace $WS characters list --query "职场" --limit 20
uv run --directory $REPO python -m src.adcast.cli --workspace $WS characters list --gender 女 --age-band 25-30 --role 职场白领

# 查看
uv run --directory $REPO python -m src.adcast.cli --workspace $WS characters get --id CH0001

# 改基础标签 / 名字（整体替换标签）
uv run --directory $REPO python -m src.adcast.cli --workspace $WS characters update --id CH0001 `
  --tag gender=女 --tag age_band=25-30 --tag role=职场白领 --name "职场女性 A"

# 归档 / 重复检查 / 标签目录
uv run --directory $REPO python -m src.adcast.cli --workspace $WS characters archive --id CH0001
uv run --directory $REPO python -m src.adcast.cli --workspace $WS characters dedup
uv run --directory $REPO python -m src.adcast.cli --workspace $WS characters catalog
```

## 规则

- 角色至少 1 张、最多 3 张参考图；没有参考图的角色不会被选角用于生图。
- 只含基础标签；不写 performance/relationship/styling/camera/personality/marital。
- `rights_confirmed` / `character_confirmed` 是占位，默认 false；不要自行改成 true。
- 删除用归档，不做硬删除。

## 返回

`data.items[]` 含 `character_id/display_name/base_tags/fit/identity/reference_count`；`data.total` 是过滤后的总数。
