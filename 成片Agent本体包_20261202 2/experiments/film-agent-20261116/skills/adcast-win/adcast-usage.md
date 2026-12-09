---
name: adcast-usage
title: 步骤：口播角色资产操作
when: 第 0 步，需要素材库/角色库/选角/生图时
reads: []
---

# 口播角色资产操作

## 素材入库

`adcast_material_library`（action=add）：
- `file`：本地图片或视频绝对路径；或 `clip_id`：客户素材库 clipId。
- 视频必须 `timestamp`（秒，抽帧）。
- `tags`：`{gender, age_band, role, body?, hair?, face_vibe?, makeup?, marks?}`。
- 返回 `data.material_id`、`data.deduped`、`data.ref_image/frame`。

## 角色生产

`adcast_character_production`（action=produce）：
- `materials`：1–3 个素材 id；或 `images` + `tags`。
- 不给 `tags` 就继承第一个素材。
- 返回 `data.character_id`、`data.reference_images`。

## 选角

`adcast_casting`（action=run）：
- 给 `brief_file` 或 `brief_text`；`product` 可写 `name/category/audience/selling_points/platform/content_form/scene`。
- `tags` 是约束（gender/age_band/role）。
- 返回 `data.status`：`needs_character/needs_tags/needs_reference/ready/low_confidence/generated`。
- `ready` 时看 `data.characters[0].prompts` 和 `data.reference_images`。

## 生图

`adcast_image_generation`（action=generate）：
- 先 `dry_run=true`；`paid=false` 时不要真实提交。
- 真实提交返回 `submitted` 时用 `poll`，不要重复提交。
- 图片路径在 `data.asset.local_path`；DeepSeek 看不到图本身。

## 空库

`needs_character` 是正常状态：说明库空，给出 `next_actions`，不要编角色。
