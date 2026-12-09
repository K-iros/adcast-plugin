---
name: adcast-win
title: 打法：Windows 降级口播角色资产
when: 任务打法为 adcast-win 时，开工即装上（编排器注入）
reads: []
---

# Windows 降级：口播角色资产

这不是完整成片流程。没有 3050、案例数据、Codex/agy；只验证导演能启动并调用 adcast 的 5 类能力。

## 工具

- `adcast_material_library`：`list/get/add/archive/catalog`。add 需要 `file` 或客户素材库 `clip_id`，以及基础标签。
- `adcast_character_library`：`list/get/update/archive/dedup/catalog`。
- `adcast_character_production`：`produce`，从 1–3 个素材/图片生产角色。
- `adcast_casting`：`run/show/select/result`，brief/product → 候选/选中角色 + prompt + 参考图。
- `adcast_image_generation`：`generate/poll/list/get`；**paid=false 时只能 dry_run 或 mock**。
- `workspace`：读/记本片状态；`skills`：`list_skills`/`read_skill` 读步骤 skill。

## 基础标签

`gender`、`age_band`、`role` 必填；可选 `body`、`hair`、`face_vibe`、`makeup`、`marks`。不写 performance/relationship/styling/camera/personality/marital。

## 推荐烟测顺序

1. list 素材库、角色库（空也要明确说空）。
2. 有内部烟测参考图时：`adcast_material_library add` → 记 `material_id`。
3. `adcast_character_production produce` → 记 `character_id`。
4. `adcast_casting run` → 看 `status`；`needs_*` 就按 `next_actions`。
5. 选角成功才 `adcast_image_generation generate dry_run=true`；**默认不要真实提交**。
6. `workspace.record` 记一轮，最后按 schema 输出 JSON。

## 全流程任务（任务单 paid=true）

如果任务单 paid=true 且 brief 明确要求真实生图：按任务单给的 provider 和 wait_seconds 调 `adcast_image_generation generate`，不要传 dry_run；返回 submitted 后用 `poll` 取结果，最多 poll 3 次，不要重复提交。任务单的要求优先于上面的烟测建议。

## 规则

- 不编角色/参考图/分数；空库返回空库。
- 不碰 3050/案例/成片；不声称出了片子。
- 参考图至少 1 张、最多 3 张；每镜最多 4 张图。
- 生成图只作示意/参考，不冒充具体真人。
- 图对 DeepSeek 不可见，以文字字段和路径为准。
