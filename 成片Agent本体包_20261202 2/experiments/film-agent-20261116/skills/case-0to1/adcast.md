---
name: adcast
title: 步骤：口播角色素材、角色库与选角
when: 第 0/2/3 步需要口播角色参考、角色一致性或角色参考图时；没有需要就不读
reads: ["recurring","truthRules","每段 visuals","deviation"]
---

# 口播角色：素材库 / 角色库 / 选角 / 生图

adcast 是主 Agent 的口播角色资产工具。它不是客户素材库（`footage`），也不是本机 Codex 生图（`images`）；它管的是“口播角色”这一层：素材入库、角色沉淀、按 brief 选角、用角色参考图生成角色图。

**边界**：adcast 里的角色来自用户/大盘素材，是真实人物参考；生成图只作示意/参考，不冒充具体真人，也不自动启用 digital_human。真实人物商用前必须补权利确认。v1 的 `rights_confirmed` / `character_confirmed` 只是占位，永远是 false。

## 什么时候用

- 第 0 步：总纲要写“反复出现的人物”时，需要知道有没有可复用的口播角色、长什么样、适合什么品类。
- 第 2 步：分镜要写“同 shot_xxx 的人物”或跨段人物一致时，需要角色 identity/参考图。
- 第 3 步：需要一张角色参考图（竖屏人物肖像），或要确认生成的人物和参考图一致时。
- 没有口播角色需求（纯产品、纯素材、纯包装）就不要用，不要为了用工具而用。

## 工具（5 个）

1. `adcast_material_library`
   - `action=list`：看素材库已有什么；可按 gender/age_band/role 过滤。
   - `action=add`：入库。图片给 `file`；视频给 `file` + `timestamp`（秒，抽一帧）。也可以给客户素材库的 `clip_id`（`footage.find` 返回的 clipId/文件名），视频仍需 `timestamp`。必须给基础标签：
     `tags={gender, age_band, role}`，可选 `body/hair/face_vibe/makeup/marks`。
   - `action=get/archive/catalog`：查询/归档/看标签目录。
   - 去重按文件/参考图哈希；重复会返回已有素材并标 `deduped:true`。

2. `adcast_character_library`
   - `action=list/get/update/archive/dedup/catalog`：浏览、查看、改基础标签/名字、归档、看重复。
   - 角色记录含 `base_tags`、1–3 张参考图、`identity.identity_key/description`、`fit`。

3. `adcast_character_production`
   - `action=produce`：从 1–3 个 `materials`（或 `images` + tags）生产角色；不给 tags 就继承第一个素材。
   - 返回 `character_id`（CH0001…）和参考图；按参考图集合去重。

4. `adcast_casting`
   - `action=run`：给 `brief_file`/`brief_text` + `product`（name/category/audience/selling_points/platform/content_form/scene）+ 可选 `tags` 约束。
   - 返回 AdCastingResult v1：`status` 可能是 `needs_character`（空库/没候选）、`needs_tags`（缺 gender/age_band/role）、`needs_reference`、`ready`、`low_confidence`、`generated`。
   - `characters[].prompts` 里有 `identity/scene/image/negative`；`reference_images` 是角色参考图。
   - `show/select/result`：看候选、换选中角色、导出结果。

5. `adcast_image_generation`
   - `action=generate`：用选中角色的 1–3 张参考图，Wan 2.5 i2i 生成竖屏角色图；先 `dry_run=true` 看请求，再真实提交。
   - `status=submitted` 时用 `action=poll` 收，不要重复提交；`job_id` 来自 generate。
   - 给 `shot_id` 会把生成图直接存成这一镜的主画面（带 image_id，可被 look/footage 用）；`as_layer=true` 只存成图片，给 `footage.place（kind=layers）` 叠层用。
   - `provider=mock` 可离线验证；`paid=false` 的任务单禁止真实生图。
   - 图片会写进本片 `state/adcast-artifacts`，工具会把图直接交回给你看。

## 推荐顺序

1. `adcast_material_library(action=list)` 看有没有合适素材；没有就 `add`（一次一张/一条视频 + 时间点）。
2. `adcast_character_production(action=produce)` 把素材变成角色；1–3 张参考图。
3. `adcast_casting(action=run)` 用 brief + product 选角；status 不是 ready 就按 `next_actions` 补，不要硬选。
4. 需要角色图时 `adcast_image_generation(action=generate, dry_run=true)` → 真实 generate → submitted 后 poll。
5. 把结果写进总纲/分镜：第 0 步写 `recurring` 的人物描述；第 2 步在需要同一人物的镜头写“同 shot_xxx 的人物”；第 3 步把生成图当参考/首帧用。

## 规则

- **只写基础属性**：`gender/age_band/role/body/hair/face_vibe/makeup/marks`；不写 performance（语速/手势/笑容/眨眼/停顿）、relationship、styling、camera、personality、marital。
- **参考图必须**：角色至少 1 张、最多 3 张；生图没有参考图直接拒绝。
- **不伪造**：没有角色就返回 `needs_character`，不要编 CH id、不要编参考图、不要拿案例人物顶替。
- **不冒充真人**：adcast 生成图只作角色示意/参考；具体真人（讲述人、讲师、代言人、店员、真实用户）仍按打法规矩走客户素材和确认。
- **每镜最多 4 张图**：3 张角色参考 + 1 张生成首帧正好到上限。
- **失败先读错误**：`ok:false` 看 `error.code/hint`；`needs_*` 看 `next_actions`，不要重复提交付费任务。
