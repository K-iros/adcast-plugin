# 案例驱动成片 Agent（2026-11-16）

按设计稿 `docs/01-strategy/案例驱动成片Agent_步骤与质量_v0.2.md`、`案例驱动成片Agent_信息放置与长期运行_v0.1.md` 和本目录 `重整规格_v0.2.md` 重整（11/16 晚，改了什么见 `迁移表.md`）。11/16 晚又按指挥会话的核对意见改成 v2.1（见 `v2.1前后对照.md`），11/17 按定稿改成 v2.2（见 `v2.2前后对照.md`：分镜每镜写画面素材、合成、包装三块，先发散再挑，加落地审查和拼版示意图，第 4 步改名“包装与合成”，交付前查对照自评）；11/17 按定稿改成 v2.3（见 `v2.3前后对照.md`：总纲改成给后面每步的方向性计划，分镜改成结构化映射、只定画面要什么，第 3 步先召回素材再生成，撤掉拼版示意图和备选方案，贴纸可预览、按编号指定，案例原子数据用 `case.case_facts` 查），随后追加案例参照数统一出数和自拆记录，并改成 v2.4（见 `v2.4前后对照.md`：本片题材按画面实际写、统计单列本片新题材，客户素材判断原则和“画面讲这句话说的事”，贴纸预览标抠图 / 带底方图，全流程任务单 `tasks/xes-0to1-full-v24.json`）；11/17 下午改成 v2.5（见 `v2.5前后对照.md`：音效默认出声、大字出现时间用 asr_phrase + sync_char 锚点、Seedance 参考图去字和人脸模糊、被拒自动补救、提交和收结果分开、字幕显示和念法分开、叠层合成进去）：skill 里不写任何具体案例、产品和行业的内容，具体值由工具从当前案例取；质量表分核心 / 次要；数字只当参照。Agent 自己多轮调用工具，照一条主案例做片子。推理交给 Agent（本机 Codex），确定的事做成工具（代码）。

两层：系统说明是通用导演（不绑定打法）；打法 skill 是一个文件夹 `skills/<打法>/`，入口 SKILL.md 开工即装上（案例驱动 0→1：第 0 步写总纲、第 5 步合成交付），同文件夹四份步骤做法（脚本、分镜策略、分镜画面、包装）走到那一步再读。每一步都是“做 → 工具检查 → 用对照工具和案例对应段并排 → 核心项有差距必须改、次要项只改明显的，最多 3 轮 → 留痕”。每份 skill 的质量要求分 A（工具会查的）和 B（自己查的，核心项和次要项）。总纲带版本，代码把依据旧版的产物标成过期。

## 组成

| 部件 | 是什么 | 在哪 |
|---|---|---|
| 总装配表 | 大脑、3050 位置、预算和上限、案例、产品资料、工具、子 Agent、打法（每一步挂哪些工具） | `environment.json` |
| 大脑 | v2.9 起默认 Antigravity（`agy acp`，`gemini-4-neon-high`），导演和所有子 Agent 都用它；本机 Codex（`gpt-6.2-sol`）留在登记表，装配表 `defaultBrain` 改成 codex 就切回。工具内部的生图、逐条小判断、版权补救改写仍用本机 Codex | `brains/antigravity.mjs`、`brains/codex.mjs`、装配表 `defaultBrain`、`brains` |
| Antigravity 怎么接 | MCP 工具只在 ACP 会话里给（不写全局配置）；自带的终端、读写文件、浏览器、网页由关口拦下，权限请求只批我们的工具；工具返回的图由 agy 转存后读；单次工具调用超过两分半先回“还在跑”再用 wait_job 取；agy 一个会话直接给模型的工具定义有总量上限（实测约 1.8 万估算 token，超了会整个丢掉一部分工具），代理给工具表瘦身（大工具只留一句话说明和参数结构，完整说明用 tool_help 取），开工前代码算总量、会话开头让模型列一遍看得见的工具，对不上就当环境错误停下；交付按 schema 回 JSON，不合格同一会话再要（最多两次）；20 分钟没动静、额度、登录、模型不可用都报错交回，编排器遇到这类错误直接停 | `brains/antigravity.mjs`、`brains/agy-gate.mjs`、`brains/agy-mcp-proxy.mjs`、`brains/agy-tools.mjs` |
| 脚本写手 | 第 1 步默认交给 script-writer 写整条：开工带案例原口播全文、产品事实、字数目标和全片方向，先拆解、再对照着写、最后自查；导演只审不改（存脚本、配音工具拒绝改过的稿），脚本定了按它的分段改总纲段落表；字母念法配音前由代码转换。任务单 `scriptWriter: false` 关回导演自己写 | `roles/subagents/script-writer.md`、skill `script` 第 0 节、`tools/lib/spoken.mjs` |
| 系统说明 | 环境怎么用（base）+ 通用导演（原则、每一步的循环、总纲规矩、资源地图），共 1553 字 | `roles/base.md`、`roles/director.md` |
| skill | 打法 `case-0to1` 一个文件夹：入口 SKILL.md（开工注入），步骤 `script`、`storyboard`、`visuals`、`packaging`（按需读，读时记一笔） | `skills/case-0to1/` |
| 子 Agent | 分镜画师（每段一个，开工自动带总纲、storyboard skill、相邻段摘要）、审片（任务单 review 打开才有） | `roles/subagents/`，登记在 `subagents` |
| 案例库 | 3050 的整片案例（11/12 拆解）+ 11/16 案例蓝图 + 原片、原分镜、原片识别口播（没校对，有错字）+ 代码量的原片画面切点 + 每镜合成拆解（v2.8，`case-library/<案例>/composition.json`，`scripts/case-composition.mjs` 生成） | `cases` 一节、`case-library/` |
| 经验库 | 这一轮不启用，原样封存；18 条的内容已并进 skill 和系统说明（见迁移表） | `memory/经验库/` |
| 产品资料 | 学而思数学_01 的事实（和 11/16 正式成片同一份） | `data/products/xes-math-01.json` |

映射逻辑不进案例库：Agent 看案例截图自己想明白“这句为什么配这个画面”，写进本片分镜（文案 → 要观众得到什么 → 参考的案例镜头号 + 映射逻辑 → 画面层 → 包装想法）。11/16 试过的映射逻辑卡已停用，封存在 `runs/20261116-2028-research/sample-cards/`。

## 工具（MCP 服务，`tools/`）

| 工具 | 做什么 | 包的 3050 能力 |
|---|---|---|
| case | 拆解成果（先读）：全片策略、段落表（含代码量的节奏数字和画面切点）、每镜意思和合成拆解（底、叠层、大字、表情包、作用、效果）、包装策略和样张、按元素筛镜头；原始材料（截图、片段、逐字口播） | 3050 案例数据 |
| product | 读事实；核对文案里的数字和人名在不在资料里 | — |
| planner | 案例每段量出的数；本片每段秒数、字数、镜头数、大字覆盖上限、贴纸数 | `measureKeyText` |
| voice | 整条配音（MiniMax，不行自动换百炼预置音色）+ 逐字对齐 | `minimax-tts`、`cosyvoice-preset-voiceover.mjs`、`alignTtsWavAcoustically` |
| shots | 存脚本（不配音的任务）、按意思切镜：有配音按逐字时间算帧，没配音按字数估（标明估算） | `splitAlignedPcmWav` |
| footage | 客户素材库按内容找、看截图、用到镜头上（比例对不上的模糊铺底）；纯色底 use_color；叠层和换底 set_layers；人名不在资料里的只提示 | 素材库自动理解结果 |
| generate | Seedance 生成，附按本镜题材选的案例参考截图，可附本片另一镜当人物参考；as_layer 生成叠层用的视频 | `buildSeedanceRequest`、`seedanceRequest`、`downloadVideo` |
| images | 本机 Codex 生图，准确文字读字核对、对不上重生一次；存成主画面或叠层用的图（card 代码渲染 v2.7 起下线，工具不挂） | — |
| look | 镜头画面（可叠叠层和包装预览）、只看画面检查、成片截图、一镜实际搭了什么和合成方案比（assembly_of） | — |
| packaging | 标签 + 0–1000 的框进，代码选样式、入场、音效、贴纸，算字号和时间；贴纸、大字标了 sound 才出声；全片覆盖率统计 | `pickStyle`、`pickEffect`、`elementIntensities`、`adjustCaseBoxes`、规则表 |
| compose | 3050 建项目、上传整条配音、写每镜 authoring、不加转场、配乐照主案例、合并、原生逐帧导出 | `/api/projects`、`/tts-audio`、`mergeProjectAuthorings`、`renderMultiShotProject` 等 |
| repack | 重做包装：片子信息（上一版包装统计），按新包装本地渲染 | 同上（`tools/lib/studio-film.mjs`） |
| skills | 列出、读这次任务适用的步骤 skill，每次读记进 `state/skill-reads.jsonl` | — |
| means | 手段清单（底层逻辑）：两类元素（画面原子、包装原子）各能做什么、多少钱，合成能做的处理，常见搭法只当例子，案例里搭法不一样的几镜 | — |
| compare | 本片和案例对应段并排：总纲（方向 ↔ 案例做法，标出没覆盖的手法）、脚本（字数、语速、句长）、分镜（案例段拼图 + 题材统计）、单镜画面、包装（成片截图 ↔ 样张 + 统计）、全片 | `measureKeyText` |
| workspace | 总纲（版本、过期清单、每段画面题材组合）、分镜（镜头合成方案，唯一事实来源）、自评差距清单、每一轮、文档、交付自查 | — |
| ledger / subagents | 预算账本；子 Agent（要写理由，这次开放哪几个由任务单定） | — |

## 代码固定的关口和上限

代码检查只留三类：后面会出错或白花钱的（格式结构、文件、花钱前分镜链、预算、重做次数、时长上限）；观众物理上看不清读不完的（一行字、字幕带、读速、卡片字号、贴纸尺寸）；能机械查出的红线（数字和人名对不上产品资料，只标不拦）。要靠理解的只给提示。清点见 `v2.1前后对照.md` 第三节。

| 关口 / 上限 | 在哪卡 |
|---|---|
| 花钱前分镜完整：每一镜链完整、至少一层画面（叠加层带框）、口播和切镜一致；缺了拒绝，写清哪一镜哪一栏。必须真实的内容落没落到镜头上只提示、不拦 | 生成工具（`tools/lib/storyboard.mjs`） |
| 总纲：段号连续、案例段存在、事实编号在产品资料里 | `workspace.save_outline` |
| 包装：一个元素一行（有换行拒绝）、贴纸框高不小于案例下限、读速、字幕带 | `packaging.set_packaging` |
| 交付前独立审片（任务单 review 打开时）：最后一版之后没有审片记录，编排器调审片，再把意见交回 Agent | 编排器 `runtime/run.mjs` |
| 预算：Seedance 提交前预估 + 已花超过 200 元就拒绝 | `tools/lib/ledger.mjs` |
| 每镜最多生成 3 次；总时长在目标 ±15%（配音或估算超了切镜拒绝） | 生成工具、切镜工具 |

人物开口、明星字眼只写在角色说明和提示词里，不做代码拦截。子 Agent 每次调用的理由、读原始材料的 why 都进运行记录和报告。

## 任务单

任务单写：playbook、product、caseId、targetSeconds、steps（跑哪几步，如 [0, 2]、[4, 4]）、existingProject（只跑后面几步时的已有项目，编排器先复制，原项目和原成片不动）、review（交付前审片，默认开）、paid（花钱的工具，默认开）。编排器按步骤范围挂工具（`environment.json` 的 `playbooks.case-0to1.steps`），schema 也按范围出。每次运行记 `environment.snapshot.json`（说明、skill、案例、产品资料、工具代码的文件哈希）。

| 任务单 | 做什么 |
|---|---|
| `tasks/xes-0to1-v2.json` | 第 0–2 步：总纲、脚本、分镜策略，不花钱、不审片 |
| `tasks/pkg-v3b-v2.json` | 第 4 步：v3b 复制成新项目只重做包装，本地渲染 |

旧的按任务类型的任务单在 `tasks/archive-v1/`，新编排器不再认。报告：`node runtime/report-steps.mjs <运行目录名>`（按跑的步骤出）；计时：`node scripts/timing.mjs <运行目录名> [口径]`。

## 怎么用

```bash
node runtime/run.mjs tasks/xes-0to1-v2.json                           # 一条任务（在终端面板跑，沙箱外）
node runtime/run.mjs tasks/<任务>.json --resume <运行目录名>            # 中途停了，接着跑
node runtime/run.mjs tasks/<任务>.json --dry --run-dir runs/_dry       # 只装配，看开工说明和挂了哪些工具
node scripts/measure-visual-cuts.mjs                                  # 代码量案例原片实际画面切点
node scripts/film-regression-check.mjs <运行目录名> [--version v3] [--compare v2]  # 测试片回归检查（只读）
```

**测试片回归检查**：每版测试片出来跑一遍，查三类：切镜后又大变一次（参考图残留、上一镜卡片多留一帧）、单帧闪、换底后卡片还压在新底上。命中的配截图，出 `<运行目录>/tmp/regression/回归检查_<版本>.md`；`--compare` 给上一版，每条标“上一版也有 / 新出现”，回归主要看新出现的。黑底上画中画淡入的第一帧、大字入场弹跳也会被扫到，按截图判断。不进出片流程、不改东西、不花钱。

每次运行在 `runs/<时间>-<任务>/`：`state/`（本片状态、文档、分镜、每一轮、子 Agent 调用和理由、账本）、`calls.jsonl`（所有工具调用）、`events.jsonl` / `timeline.jsonl`（Agent 的完整过程，图片换成占位）、`subagents/`、`orchestrator.log`。

## 版本库（每次改版前先存一版）

改架构、skill、工具、装配表之前，先把现在这套存一版；改完测过、开跑前存成新版本号。版本库在 `../backup-maintenance/film-agent-versions/`，从 v2.7（改 v2.8 之前那一版）开始存：每版一份 `<版本>/version.json`（版本号、代码时间、改了什么、跑过哪些运行、大小、整套文件的路径和哈希）和恢复说明；文件内容放在 `objects/`，按哈希只存一份，和以前哪一版相同的不重复存。存的是整套代码（brains、roles、runtime、skills、tools、scripts、tests、environment.json、README.md）、案例库顶层 JSON、相关的 3050 文件；图片、媒体、runs 不存。

```bash
node scripts/film-agent-version.mjs list                                 # 有哪些版本、每版多大，现在线上是哪一版
node scripts/film-agent-version.mjs snapshot v2.8.1 --note "改了什么"      # 存一版
node scripts/film-agent-version.mjs add-run v2.8.1 <运行目录名>            # 记上用这版跑过的运行
node scripts/film-agent-version.mjs diff v2.7                            # 和现在比哪些文件不同
node scripts/film-agent-version.mjs restore v2.7                         # 只列要换、要加、要删的文件
node scripts/film-agent-version.mjs restore v2.7 --apply                 # 真还原
node scripts/film-agent-version.mjs restore v2.7 --to ../film-agent-restore-v2.7 --with-inputs --apply  # 还原到别的目录试跑
```

- 还原线上目录：有运行在跑（runs 里 run-status 是 running）或 3040 的 busy-check 不过就拒绝；先自动存一份 `<现版本>-还原前-<时间>`；不碰 runs/、data/、memory/、tasks/；成片 Agent 和 3040 都不用重启。
- 3050 的文件只打印怎么拷、要不要重启，不自动改。这一版要改 3050 的某个文件，改之前存当前版时加 `--3050 相对路径`（相对 case-driven-studio），以后每版都会跟着存它。
- 试跑目录要放在 experiments/ 下，装配表里的相对路径才找得到；用完删掉。
- 删掉某一版的目录后跑 `gc`（`--apply` 才删）清掉没有哪一版用到的文件内容。

## 自测（不花钱）

`scripts/mcp-call.mjs` 起一个工具服务、调一个工具；`scripts/selftest-v2.sh` 自测工具（总纲检查和过期、分镜结构化映射和关口、对照、贴纸预览和按编号指定、案例原子数据、制卡字号下限、空跑装配），最后自动跑 `scripts/check-knowledge.mjs`（给 Agent 看的文字里不能有具体案例的编号、镜头号、数字、产品名人名、行业例子、历史版本字眼）；`scripts/selftest-align.mjs` 用 11/16 正式成片的整条配音走同一个对齐函数。自测留在 3050 的项目：`film-agent-selftest-v1`、`-r2`、`-r3`、`video-xes-0to1-spine-a-pkg`。
