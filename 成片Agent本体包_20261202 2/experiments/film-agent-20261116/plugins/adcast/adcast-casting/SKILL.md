---
name: adcast-casting
tools: ["adcast_casting"]
description: 口播选角：brief/商品信息 → 规则打分 → 候选/选中角色 → 身份/场景/image prompt + 参考图，产出 AdCastingResult v1。需要从角色库按 brief 选人时用。
---

# adcast 选角 + prompt

输入 brief、商品信息（可选脚本、约束），从角色库按基础标签和 fit 打分，返回候选、选中角色、identity/scene/image/negative prompt 和参考图。

## 命令

```powershell
$REPO = "D:\Work\bilibili\ad-casting-agent"
$WS   = "<项目 workspace>"

uv run --directory $REPO python -m src.adcast.cli --workspace $WS --artifacts-dir "<artifacts 目录>" `
  casting run --brief-file "<brief.md>" --product-file "<product.json>" `
  --tag gender=女 --tag age_band=25-30 --tag role=职场白领

# 查看 / 换选中角色 / 导出
uv run --directory $REPO python -m src.adcast.cli --workspace $WS casting show --run RUN0001
uv run --directory $REPO python -m src.adcast.cli --workspace $WS casting select --run RUN0001 --character CH0001
uv run --directory $REPO python -m src.adcast.cli --workspace $WS casting result --run RUN0001 --export "<out.json>"
```

`product.json` 可写：`name/category/audience/selling_points/platform/content_form/scene/shot/light`。

## 状态

- `needs_character`：角色库空或约束没有候选；看 `suggested_spec.next_commands`，先入库/生产角色。
- `needs_tags`：缺 `gender/age_band/role`。
- `needs_reference`：角色没有参考图。
- `ready` / `low_confidence`：有候选；低置信时补标签或换角色。
- `generated`：已生图。

## 规则

- 不伪造角色 id、参考图或分数；空库就返回 `needs_character`。
- 只使用基础标签；prompt 里不出现 performance/styling/camera 短语。
- 参考图必须存在；生图前至少 1 张。
- 权利字段只占位，不自动确认。

## 返回

`data.status`、`data.selected_character_id`、`data.characters[]`（含 `prompts`、`reference_images`、`score`）、`data.next_actions`。
