# 成片 Agent 本体包（探索版）

案例驱动成片 Agent 的本体快照 + **adcast 交互式视频工作台**（Windows 可直接跑的本机 Web 应用）。

一句话：自然语言 brief → 导演解析 → 选参考 → 写 prompt → 生成角色/场景图 → 入库 → 生成带音频的视频，每一步都可人工干预、预览、重生成。

> 截至 2026-12-08：adcast 工作台单测 **112/112 通过**；film-agent 本体放回原位置（旁边有 3050 与案例数据）时 **388 条单测全部通过**。项目以日期迭代，无独立语义化版本号。

---

## 仓库结构

```
.
├─ .gitignore
└─ 成片Agent本体包_20261202 2/
   ├─ 00_先读我.md                  # 本体包打包说明（先读这个）
   ├─ 清单.json                     # 打包清单：文件数、版本快照、包外引用
   ├─ claude工作记录/               # 进度与交接文档
   ├─ local-webui/                  # ★ adcast 交互式工作台（Node 22+，零 npm 依赖）
   │  ├─ server.mjs                 # 启动入口（3040 / 3050 双端口）
   │  ├─ lib/adcast-*.mjs           # 导演、召回、生图、视频、配音、素材库等后端模块
   │  ├─ public/                    # 原生 JS 前端（工作台 / 资源面板）
   │  └─ tests/                     # 112 项单测
   └─ experiments/film-agent-20261116/   # ★ 成片 Agent 本体（v3.3.2 快照 + Windows 降级层）
      ├─ environment.json            # 总装配表（大脑、工具、子 Agent、案例、3050 地址）
      ├─ environment.windows.json    # Windows 降级版装配表
      ├─ brains/ runtime/ tools/     # 大脑适配 / 编排器 / MCP 工具家族
      ├─ skills/ roles/              # 步骤 skill / 导演与子 Agent 角色说明
      ├─ case-library/ data/ tasks/  # 案例参照 / 产品资料 / 任务单样例
      ├─ plugins/adcast/             # adcast 插件 5 份 skill
      └─ scripts/ tests/             # 维护脚本 / 本体单测
```

运行产物 `runs/`、生成素材库 `adcast-library/` 和本机密钥 `local-webui/.data/` **不随仓库分发**（已在 `.gitignore` 中排除）。

---

## 功能概览

### adcast 8 步交互式工作流（3040）

| 步 | 名称 | 说明 |
|---|---|---|
| 1 | 输入需求 | 自然语言 brief + 可选结构化字段（产品名/品类/人群/平台/场景） |
| 2 | 导演解析 | DeepSeek 文本模型读 5 份 plugin skill 与偏好文档，解析 brief、给出预期标签 |
| 3 | 选参考 | 用预期标签在素材库 + 角色库做纯规则打分，合并召回 Top10 |
| 4 | 写 prompt | 双图模式（角色卡 + 真实生活场景图）或单张合成图模式（半身/全身可选） |
| 5 | 生图 | gpt-image-2：角色图 1536×1024（左半身 + 三视图）、场景图 1536×864（16:9） |
| 6 | 预览/重生成 | 角色图与场景图两条独立 attempt，可分别重生成、改 prompt |
| 7 | 入库 | 内容哈希去重，写入全局角色库（`CH####`） |
| 8 | 视频 | 六段式 prompt（画面/背景音/台词/表现力/拍摄风格/负面）、静态/动态场景模式、可选 Seed-Audio 参考配音 |

要点：

- **参考召回是规则打分**，不让模型浏览库存；素材库与角色库统一召回。
- **视频 prompt 固定六段式**，拍摄风格支持自动 / 预设（Vlog、手持跟拍、电影感等）/ 自定义。
- **视频模型可选**：`wan3.0-video`（默认）或 `happywan`，会话级切换，10s / 16:9 / 720P 约 ¥0.6/秒。
- **Seed-Audio 1.5 参考配音为可选**：单人台词先生成配音试听，再由 Wan 以 `reference_audio` 产出带音轨视频；多人对白走 Wan 原生音频。
- **数字人模板**（独立入口 `#/digitalHumans`）：任意历史成功视频截帧存模板 → 输入台词（可加音色描述）→ Seed-Audio 配音 → Wan 生成视频。

### 素材库与角色库

- 图片/视频上传，视频用滑轨自由选帧（松手截取该帧）。
- **qwen3-vl-plus 自动打标**预填基础标签；新标签经确认后写入 ad-cast 受控词表（带备份与回滚）。
- 批量拖拽上传、CSV/链接导入（直链 + yt-dlp）、内容哈希去重。
- 角色库图与标签绑定入库；3050 为只读资源面板。

### film-agent 本体

案例驱动的成片 Agent 执行本体：通用导演 + 可插拔打法 skill（当前 `case-0to1`），Agent 多轮调用 MCP 工具，照一条主案例完成总纲 → 脚本 → 分镜 → 素材 → 生成 → 包装 → 合成交付。确定性检查（花钱前置、审片、预算、时长）做成代码，理解性判断交给模型。

本体**不能单独出成片**：它不含 3050 服务（case-driven-studio）及其数据，也不含案例原片。Windows 上提供降级启动（DeepSeek 导演 + adcast 烟测），只验证链路，不出片。

---

## 快速开始

### 前置依赖

- **Node.js 22+**（实测 v24.14.0；`local-webui` 零 npm 依赖，无需 `npm install`）
- **ffmpeg / ffprobe**（截帧、缩图、音频截断与合轨）
- **Python ad-cast 仓库及 venv**（素材/角色/生图 CLI），路径可用环境变量覆盖
- **yt-dlp**（仅链接导入需要，装在 ad-cast 的 venv 里）
- 外部服务凭据（在 3040 设置页填写，仅存本机）：
  - DeepSeek（导演文本模型）
  - DashScope（qwen3-vl-plus 视觉打标 + Wan 3.0 / happywan 视频）
  - gpt-image-2 网关（生图）
  - Seed-Audio 1.5（配音，数字人与第 8 步可选）

### 启动

```powershell
cd "成片Agent本体包_20261202 2\local-webui"
node server.mjs
```

（Windows 也可双击 `start.cmd`，会先检查 Node 版本。）

- 任务台 / adcast 工作台（可写）：<http://127.0.0.1:3040>
- 资源面板（只读）：<http://127.0.0.1:3050>

### 常用环境变量

| 变量 | 说明 |
|---|---|
| `WEBUI_CONSOLE_PORT` / `WEBUI_STUDIO_PORT` | 覆盖 3040 / 3050 端口 |
| `WEBUI_HOST` | 监听地址（默认 127.0.0.1） |
| `FILM_AGENT_ROOT` | film-agent 不在默认位置时指定绝对路径 |
| `ADCAST_REPO` / `ADCAST_PYTHON` | ad-cast 仓库与 venv Python 路径 |
| `DEEPSEEK_API_KEY` | 导演模型 Key（也支持 `~/.deepseek_key`） |
| `ADCAST_MAX_GPT_IMAGE_JOBS` 等 | 各类生成任务并发（默认均为 1） |

### film-agent 本体自检（可选）

```bash
cd "成片Agent本体包_20261202 2/experiments/film-agent-20261116"
node --test tests/*.test.mjs
```

放回原仓库位置（旁边有 3050 与案例数据）时 388 条全过；单独解开时 345 过 / 43 失败——失败项都依赖包外的 3050 代码或案例数据，不代表包损坏。

Windows 降级启动：`scripts/win-doctor.ps1`（环境检查）→ `scripts/win-start.ps1 -Dry`（只装配）→ `scripts/win-start.ps1`（adcast 烟测）。

---

## 测试

```bash
cd "成片Agent本体包_20261202 2/local-webui"
node --test tests/*.test.mjs
```

当前 **112/112 通过**（PowerShell：`node --test (Get-ChildItem tests\*.test.mjs).FullName`）。

---

## 配置与安全

- 所有 Key 只保存在本机 `local-webui/.data/adcast.json`，接口只返回掩码，不写入会话、日志或 SSE；该目录已在 `.gitignore` 中。
- 服务仅监听 `127.0.0.1` 且无鉴权，**不要暴露到局域网或公网**。
- 3050 一切写接口返回 403；配置与 Key 只在 3040 修改。
- 远程链接导入有 SSRF 防护（仅 http/https、80/443，拒绝本机/私网/元数据地址），仍建议只导入可信链接。
- **费用**：gpt-image-2 按张计费、Wan 视频约 ¥0.6/秒、Seed-Audio 按 token、VLM 打标按次；`mock` provider 免费占位。提交前 UI 会确认。

## 已知限制

- `mock` 只裁切参考图，不是真三视图；构图验收请用真实模型。
- Seed-Audio 配音超过 15 秒截断到 14.9 秒；Wan 参考音频单段 1–15 秒、≤15MB，超限自动回退原生音频。
- 数字人成片按配音时长做节奏对齐，**不是逐帧口型同步**。
- 单图模式仅支持 gpt-image / mock；切换图片模式是破坏性操作（清空当前 prompt 与生成结果）。
- 参考入库后锁定，换参考需新建会话；素材标签不能直接改，只能归档后重新入库。
- 服务重启不会自动重提付费任务；中断会话标为 `interrupted`，可继续查询已有任务。
- `environment.json` 含 3 处写死的原机器 macOS 路径（brain、agy、chrome），换机器需修改；装配表有 25 处引用指向包外目录。
- film-agent 完整成片依赖包外的 3050（case-driven-studio）、案例原片与三个兄弟目录；本仓库只有本体。
- 上传默认上限：单会话 50 文件 / 5GB，单图 20MB，单视频 500MB。

## 文档索引

| 文档 | 内容 |
|---|---|
| `成片Agent本体包_20261202 2/00_先读我.md` | 本体包打包说明、目录清单、包外依赖 |
| `成片Agent本体包_20261202 2/local-webui/README.md` | 工作台详细用法、8 步流程、API、目录与数据 |
| `成片Agent本体包_20261202 2/experiments/film-agent-20261116/README.md` | 成片 Agent 设计、模块、运行方式 |
| `.../film-agent-20261116/ADCAST.md` | adcast 插件接入说明 |
| `.../film-agent-20261116/WINDOWS.md` | Windows 降级启动 |
| `成片Agent本体包_20261202 2/claude工作记录/` | 进度、决策与交接记录 |
