# 成片 Agent 本地 Web UI（3040 / 3050）

给 `experiments/film-agent-20261116`（成片 Agent 探索版）用的本机页面，零依赖，Node 22+。

| 端口 | 页面 | 做什么 |
| --- | --- | --- |
| 3040 | 任务台 | 启动/停止普通任务单、实时日志、运行历史；**adcast 交互式工作台**（输入→导演读插件→选参考→双 prompt→生图→预览→入库→视频）；素材库支持 **VLM 自动打标、动态标签、批量/拖拽、CSV 链接导入** |
| 3050 | 资源面板 | 概览、案例库、产品资料、任务单、装配表、知识库、运行记录；**adcast 全局素材库/角色库/偏好（只读）** |

3050 只是**资源面板**，不是真正的 `case-driven-studio`：它不提供建项目、配音、生成画面、合并和渲染。对 `/api/projects` 等原 3050 接口会返回 501 并说明原因。

## 启动

双击 `start.cmd`，或：

```powershell
cd "D:\Work\bilibili\成片Agent本体包（探索版）\成片Agent本体包_20261202 2\local-webui"
node server.mjs
```

打开：

- 任务台：<http://127.0.0.1:3040>
- 资源面板：<http://127.0.0.1:3050>

`Ctrl+C` 退出。若端口被占：

```powershell
$env:WEBUI_CONSOLE_PORT = "3140"
$env:WEBUI_STUDIO_PORT = "3150"
node server.mjs
```

如果 film-agent 不在默认位置（`../experiments/film-agent-20261116`），用 `FILM_AGENT_ROOT` 指定绝对路径。

## adcast 交互式工作台（3040）

旧的一键自动跑已移除；现在由你逐步确认：

1. **输入需求**：自然语言写商品 brief、人群、平台、卖点、场景，也可以补结构化字段。
2. **导演读插件**：DeepSeek 读取 `plugins/adcast` 下 5 份 skill（素材库、角色库、角色生产、选角、生图）和 `data/adcast-preferences.md`，解析 brief、建议标签。
3. **选参考**：直接复用导演在第二步生成的预期标签（base / fit / 关键词），在**素材库 + 角色库**里做纯规则打分，合并召回 **Top10**（卡片标“素材/角色”、匹配分和命中项）；不再把库里的候选交给导演浏览。也可以去素材库或角色库手动点「用作本次参考」。角色参考使用整张角色卡（左半身 + 三视图），图与标签不可分开。入库后参考会锁定；如需换参考请新建会话。
4. **写 prompt**：第 4 步顶部可选**图片生成模式**：默认「独立角色卡 + 场景图」，也可切换「单张合成图（人物已在场景中）」。双图模式下导演先让 VLM 描述参考图背景并判断 `background_type`（实景室内/外景/摄影棚/纯色背景纸/影楼/样板间等），再写**角色 prompt**（必须包含**主视半身正面像 + 同一角色正面/侧面/背面三视图**；允许五官/发型/妆容/体型做适当调整、与参考图有细微差异，表情默认平常，不照搬原图表情）和**场景 prompt**（真实生活场景、无人物/文字/水印）。单图模式只写一条**合成图 prompt**：单人、半身或全身构图可选，人物已经在真实场景中；不允许三视图/角色设定图。角色库参考默认用 VLM 提取卡面背景作为场景参考，可在第 4 步关闭；关闭后按产品语境生成。素材参考若是摄影棚/纯色/影楼布景，会改写为真实生活场景；拒绝背景纸、无缝/渐变/纯色背景、样板间、摆拍感。
5. **生图**：默认 `gpt-image-2`（角色图/合成图走参考图编辑，场景图走文生图），`mock` 免费占位，`wan` 为旧链路（单图模式不支持 wan）。双图角色默认 **1536×1024（横屏 3:2）**、场景默认 **1536×864（16:9）**；单图模式固定使用**场景尺寸**（默认 1536×864 / 16:9），只提交 1 张图。
6. **预览 / 重生成**：双图模式下角色图和场景图各有独立 attempt 条；单图模式只有一条合成图 attempt。可重生成，也可修改 prompt 后再生成。双图角色图决定入库，场景图只用于视频；单图模式的合成图既入库也作为视频唯一参考图。
7. **入库**：确认后把（双图）角色图或（单图）合成图 + 最终标签写入**全局角色库**；同一张图重复入库会去重。内部自动素材会归档，素材库保持干净。
8. **视频**：双图模式确认角色图 + 场景图；单图模式确认唯一的合成参考图 → 选择**视频模型**（wan3.0-video / happywan）、**视频场景模式**（静态 / 动态）和**拍摄风格**（默认自动，也可选 Vlog / 手持跟拍 / 固定机位 / 电影感等预设或自定义）→ 导演写六段式视频 prompt（画面内容 / 背景音和bgm / 角色台词 / 表现力 / 拍摄风格 / 负面提示词），同时写配音四段描述（画面角色属性 / 语气 / 节奏 / 风格）→ **可选**勾选「使用 Seed-Audio 参考配音」：勾选后先「生成配音」试听，再「生成视频」，单人台词会把 Seed-Audio 配音作为 Wan 的 `reference_audio`，生成带音轨视频；不勾选时走 Wan 原生流程（六段式 prompt + 双图或单图，不提交 `reference_audio`）。单图模式视频只提交 1 张参考图，视频 prompt 不会出现“图片2”。多人/说话人不确定/无台词始终使用 Wan 原生音频。开关默认不勾选，并记住上次选择（影响新会话）；支持修改 prompt、重新生成、继续查询和本地预览。

#### 第 4 步：角色库参考的背景提取（可选）

- 当参考来自**角色库**时，第 4 步显示 `#adUseCharacterBackgroundVlm`「用 VLM 提取角色卡背景，作为生图 prompt 的参考」，**默认勾选**。
- 勾选后，导演写 prompt 前会先调 VLM 识别角色卡背景；如果判定为实景，会把空间布局、陈设、材质、光线和色调作为场景/合成场景参考；如果判定为摄影棚/纯色/影楼，只保留色调和光线并改写为真实生活场景。
- 关闭后不调用 VLM 识别角色卡背景，场景只按标签和产品语境生成；切换会把已有背景描述清空，并把 prompt/场景 prompt 标为需要重写。
- 该选项只对角色库参考生效；素材库参考始终走背景识别。关闭可避免角色卡这张图的 VLM 识别费用。
- 已生成预览或已入库后选项锁定；需要调整请重新选参考或新建会话。

#### 第 4-7 步：单张合成图模式（可选）

- `#adImageMode` 默认「独立角色卡 + 场景图」；切到「单张合成图（人物已在场景中）」后，原双图流程保留不受影响。
- `#adCompositeFraming` 可选**半身构图**或**全身构图**；单图固定使用场景尺寸（默认 16:9），由 gpt-image 参考图编辑生成 1 张图。
- 单图 prompt 要求单人、真实场景、无其他人/文字/水印/logo，并明确排除三视图、角色设定图、正面/侧面/背面拼图；人物与场景同一光线、景深和接触阴影，不要抠图/贴图感。
- 单图模式第 6 步只有一条 attempt，第 7 步入库为角色；第 8 步只提交这张图作为唯一参考图。
- 单图模式只支持 gpt-image / mock；旧 Wan 生图不可用。切换模式或半身/全身会清空当前 prompt、生成结果和第 8 步视频设置（保留参考图），已入库会话锁定模式，需新建会话。
- 全身构图人脸较小，若使用 Seed-Audio 参考配音，半身构图通常更稳；系统不会额外裁脸或生成第二张图。

#### 第 8 步：视频场景模式（静态 / 动态）

- **只影响视频 prompt**：`#adVideoSceneMode` 在「导演写视频 prompt」前选择；导演据此写【画面内容】和【背景音和bgm】，**不会重新生成或替换第 4 步图片**。双图模式场景地点/室内外由图片2决定；单图模式由那张唯一合成参考图决定。
- **静态场景**：固定机位/稳定构图，沿用参考场景布局与光线，不主动增加行人、车流、天气变化等动态；环境音以参考场景的固定底噪为主，可加低音量柔和 BGM。
- **动态场景**：在参考场景内增加真实环境运动（行人、车辆、树叶/旗帜、光影变化等，按参考图实际场景取用），并写 3–5 种分层环境声（鸟鸣、人群交谈、脚步、车流/鸣笛、咖啡店杯碟等，室内/室外按参考场景选择），BGM 低于人声。
- 模式保存在会话 `video.settings.sceneMode`，切换后会防抖 PATCH `/video/settings`；已有 prompt 与当前模式不一致时会提示重新点「导演写视频 prompt」，但不阻止生成。

#### 第 8 步：视频模型（本次生成）

- 第 8 步新增 `#adVideoModel` 下拉框，候选来自 `/api/adcast/config` 的 `videoModelCandidates`（当前为 `wan3.0-video`、`happywan`）；也可以手输其他模型名。
- 选择会保存到当前会话的 `video.settings.videoModel` 并防抖 PATCH `/video/settings`；空值表示跟随全局设置，页面会显示全局默认模型。
- 生成视频时，该模型会写进本次视频请求和 attempt 的 `model` 字段；不影响第 4 步图片、视频 prompt 内容或 Seed-Audio 配音。
- 示例：切到 `happywan` 后，第 8 步标题、提交确认和生成的视频 attempt 都会显示 `happywan`；全局默认仍可在「生图 / 视频设置」里改。

#### 第 8 步：拍摄风格（可选）

- 第 8 步新增 `#adVideoShootStyle`，默认「自动（按参考图与内容决定）」；可选 **Vlog 日常自拍、手持摄影机跟拍、固定机位三脚架、纪实跟拍、第一人称 POV、电影感运镜、广告大片、复古胶片、航拍无人机、慢动作特写、桌面产品特写**，最后一项「自定义…」可输入 120 字以内的风格描述（`#adVideoShootStyleCustom`）。
- 拍摄风格**只写进视频 prompt 的【拍摄风格】段**，不重新生成/替换第 4 步图片，也不改变场景地点、室内外、背景运动强度和环境音；场景模式（静态/动态）始终优先。
- 风格保存在 `video.settings.shootStyle`（预设 key，`auto`/`custom`）与 `video.settings.shootStyleCustom`；导演写 prompt 时存入 `video.prompt.shootStyle` 用于切换提醒。切换后已有 prompt 会被提示重新点「导演写视频 prompt」，但不阻止生成。
- 旧会话的五段式视频 prompt 会显示缺少【拍摄风格】，需要重新点「导演写视频 prompt」或在编辑框手动补一段；数字人模板重建 prompt 时会自动补默认【拍摄风格】，旧模板仍可使用。
- Seed-Audio 配音 prompt 和指纹只包含台词与配音四段描述，拍摄风格变化不会让已生成配音过期。

#### 第 8 步：Seed-Audio 参考配音（可选）

- **开关**：`#adVideoSpeechRef`「使用 Seed-Audio 参考配音」首次默认不勾选；第 8 步或设置页保存过选择后，新会话继承最近一次选择（当前本机已保存为开启）。不勾选时，视频走 Wan 原生流程：六段式 prompt + 双图（角色图+场景图）或单图合成参考图，不提交 `reference_audio`，时长/音频按当前设置；勾选后才进入配音流程。第 8 步的切换会记住为全局默认，只影响后续新会话，旧会话保持自己的设置。
- **配音 prompt**：`参考图中人物的性别、年龄与气质匹配音色：【画面角色属性描述】…【语气】…【节奏】…【风格】…【台词】…`。前四段由导演写，【台词】从六段式视频 prompt 的【角色台词】截取。
- **两步流程（仅勾选时）**：先点「生成配音」，可试听、可重新生成；配音 `succeeded` 且未过期后，「生成视频」才可用。台词、角色图或四段描述变化会把配音标为过期。
- **Wan 参考**：Wan 3.0 以 `reference_audio` 参考本次配音，`audio=true`；视频时长由配音时长决定（向上取整，2–15 秒），页面只读展示。比例/分辨率仍用当前设置。
- **15 秒截断**：Seed-Audio 配音只作为 Wan 参考；超过 15 秒的部分用 ffmpeg 截断到 14.9 秒丢弃，不进入参考音频。原配音保留在页面可试听。**不做静音 + mux 合入**。
- **多人/不确定/无台词**：检测到多个说话角色、说话人格式不确定或没有台词时，跳过 Seed-Audio，按现有方式让 Wan 自己生成台词/BGM，页面会提示原因。
- **参考音频只含人声**：adcast 的配音 prompt 不写 BGM/表现力，避免和 Wan 自己生成的音轨叠加；数字人模板的配音仍保留 BGM。
- **失败保留上一版**：重新生成失败时保留上一版可用配音并显示错误；不会自动重复付费。Wan 拒绝 `reference_audio` 时自动回退一次 Wan 原生音频（note/UI 标注）；参考模式返回无音轨视频按失败处理，不 mux。
- **老会话**：没有导演四段描述的旧 prompt 会逐字段回退（标签 / 表现力 / 默认节奏 / 默认风格）；重新点「导演写视频 prompt」可生成导演版本。
- **费用**：Seed-Audio 按 token 计费；Wan 约 ¥0.6/秒。两个按钮提交前都会确认。

### 素材库与角色库

- 全局 workspace：`experiments/film-agent-20261116/data/adcast-library/`（素材、角色、CAS 图片）。
- 素材库支持**批量上传 / 拖拽**：图片或视频多选；视频不再自动抽帧，上传后也不会自动选帧。页面用视频 + 滑轨自由选时间点，松手后服务端只截取该帧并自动 VLM 识别、预填标签；**必须先选帧才能入库**，入库时 Python 按同一 `--timestamp` 重新截取正式库帧。CSV/链接导入只有在勾选“下载后自动入库”时才会立即截取默认中点帧。
- **VLM 自动识别**：上传图片或视频选中帧后，自动调 `qwen3-vl-plus`（可换）识别画面并预填基础标签，可人工修改；识别只发送选中的关键帧，失败不阻塞手动填标签。
- **动态标签**：标签字段是**输入下拉框**（input + datalist），可下拉选已有标签，也可直接输入新标签（如身份“老板”）。**素材入库时**自动把新 label 写入 ad-cast 的 `config/tags.yaml`（自动备份、CLI 校验、失败回滚，并镜像 `adcast-plugin/config/tags.yaml`），下次可直接下拉选择。支持 8 个基础字段和 4 个 fit 字段新增 label，不支持新增字段/删除标签。
- **CSV / 链接导入**：CSV 可含 `url`/`链接`/`视频url` 表头或直接放链接；直链媒体直接下载，B站/抖音等页面链接用 yt-dlp。可勾选“下载后自动入库”（缺必填标签会标为待检查）。
- 去重：素材按内容哈希（视频按 视频+时间点），角色按参考图集合；重复入库会返回已有 ID。
- 会话上限：默认 50 个上传 / 5GB，可用 `ADCAST_UPLOAD_MAX_FILES` / `ADCAST_UPLOAD_MAX_BYTES` 覆盖；单图 20MB、单视频 500MB。
- 旧 run 的 workspace 可在素材库页“从历史运行导入”，只导入 active 素材。

#### 自动识别与 yt-dlp 配置

- 3040「生图 / 视频设置」→「自动识别」：开关、视觉模型（默认 `qwen3-vl-plus`）、可选视觉 Base；留空会自动把 DashScope `.../api/v1` 推导成 `.../compatible-mode/v1`，复用现有 MaaS Key。
- 页面链接下载需要 yt-dlp。一次性安装：
  ```powershell
  uv pip install --python "D:\Work\bilibili\ad-casting-agent\.venv\Scripts\python.exe" yt-dlp
  # 或：D:\Work\bilibili\ad-casting-agent\.venv\Scripts\python.exe -m pip install -U yt-dlp
  ```
  设置页徽章变为绿色即可；B站高清晰度/部分内容可能需要 Cookie，可在设置里选 `chrome`/`edge`/`firefox`。
- 自动识别每张图/帧会产生少量模型费用；关闭开关后不自动调用，仍可手动点“识别当前帧”。

### 偏好文档

`data/adcast-preferences.md`，在 3040「偏好设置」里编辑。导演解析 brief 和写 prompt 时会读；例如“AI 工具类口播偏好 25-30 岁女性职场人、清秀淡妆”。第三步的规则召回只使用 brief 里的预期标签，不再额外让导演看库存。

### 数字人模板

- **独立入口**：3040 左侧导航「数字人模板」（`#/digitalHumans`），不绑定 adcast 会话或角色；adcast 顶部也有快捷链接。数字人生成任务存放在 `runs/digital-human-sessions/`，与 adcast 会话互不影响。
- **新建模板**：数字人页「＋ 新建模板」会列出**任意历史 adcast 成功视频**，拖动滑轨选帧 → 确认名称/标签/fit → 保存到独立的**数字人库**；模板记录标签、参考帧和该视频使用的六段式 prompt。adcast 第 8 步「存为模板」仍保留，复用同一个弹窗。
- **生成数字人视频**：选模板 → 修改角色台词 → 可选填写「配音音色」（如“声音沉稳、浑厚，带一点烟嗓”）→ 「生成配音」（Doubao Seed-Audio 1.5，参考图 + 台词，生成配音/音效/配乐）→ 选择**生成视频模型**（`wan3.0-video` / `happywan`，默认跟随全局设置）→ 「生成视频」。配音 ≤15 秒且 ≤15MB 时，Wan 3.0 直接把这份配音作为 `reference_audio`，参考角色图生成**带音轨的视频**（口型随配音），不再走 ffmpeg 合入；时长按配音向上取整，最多 30 秒。
- 数字人会话的模型选择保存在 `session.videoModel`（空值跟随全局）；切换只影响视频提交，不改 Seed-Audio 配音，也不改模板本身。
- **回退路径**：配音超过 15 秒/15MB、Wan 端点拒绝参考音频、或返回的视频没有音轨时，自动回退为“静音视频 + ffmpeg 合入”，并用 `atempo`/`apad` 按实际视频时长校准节奏。页面会显示本次使用的音轨来源和回退原因。
- **音色说明**：Seed-Audio 1.5 没有独立的音色参数，音色描述会写进文本 prompt，作为“听感特征”影响共鸣、语气、语速和表演；使用参考图时，图片仍是基础音色锚点，文字描述不保证完全覆盖图片推断的性别/年龄/音高。台词或音色修改后，已生成配音会标 stale，需要重新生成才能出视频。
- 每次生成只临时替换模板 prompt 的【角色台词】，并追加“参考音频 Audio 1 同步口型”的提示，**不改数字人库里的模板**；台词改了需要重新生成配音。
- 存储：模板在 `data/adcast-library/library/digital-humans/`（`DH####.json` + `index.json`，参考帧进共享 CAS）；生成会话在 `runs/digital-human-sessions/<id>/`。
- 费用：Seed-Audio 按 token 计费；Wan 约 ¥0.6/秒。提交前 UI 会确认。
- 限制：Wan 的 `reference_audio` 单段限制为 1–15 秒、≤15MB；参考模式下 Wan 会根据参考音频的音色和节奏生成最终音轨，不保证与 Seed-Audio WAV 逐字节相同。超过 15 秒的配音只能走回退合入。配音超过 30 秒仍会被拒绝。旧的成功视频不会自动重做，需要重新生成视频才会应用新流程。

### 生图 / 视频设置

3040「生图 / 视频设置」分四组：

- **生图 · gpt-image-2**：Base URL（默认 `http://llmapi.bilibili.co/v1`）、独立 Key、模型、角色尺寸、场景尺寸、默认 provider。
- **DashScope**：视觉识别（qwen3-vl-plus）、Wan 3.0 视频、旧 Wan 2.5 生图共用同一 Base URL / Key。
- **视频模型**：全局默认 `wan3.0-video`；设置页输入框带候选列表，另有 `happywan`（2026-12-08 通过 `/api/v1/models` 探测确认，走同一个 `video-synthesis` 接口，支持全模态参考，官方最长 45 秒，720P 输出约 ¥0.6/秒；本应用时长仍限制 2–30 秒）。可手输其他模型名。第 8 步还有会话级模型下拉，可单次覆盖全局默认；会话值为空时跟随全局设置。默认时长/比例/分辨率/音频；视频提示词固定六段式（含【表现力】神态/表情/眼神/手势/笑容和【拍摄风格】机位/运镜/光线/色调）。可勾选「新会话默认使用 Seed-Audio 参考配音」；工厂默认关闭（当前本机已保存为开启），第 8 步切换会记住最近一次选择。
- **场景图**：gpt-image-2 文生图，prompt 要求真实生活场景，拒绝摄影棚/影楼/背景纸/无缝/渐变/纯色/样板间/摆拍感；VLM 的 `background_type` 会用于判断是否需要把棚拍参考改写为实景。
- **数字人 · Seed-Audio 1.5**：Base URL（默认 `https://volces.bilibili.co/api/v3`）、模型/Endpoint、超时、独立 Key、是否请求字幕 SRT。
- 所有 Key 都只写本机 `local-webui/.data/adcast.json`，接口只回掩码，不写进会话、日志或 SSE。
- 视频费用约 ¥0.6/秒（10 秒约 ¥6）；gpt-image 每张也计费，提交前 UI 会确认。

可选环境变量：

- `ADCAST_REPO` / `ADCAST_PYTHON`：覆盖 `environment.windows.json` 里的 ad-cast 仓库和 Python。
- `ADCAST_MAX_WAN_JOBS`：旧 Wan 生图并发，默认 1；`ADCAST_MAX_GPT_IMAGE_JOBS`：gpt-image 并发，默认 1；`ADCAST_MAX_VIDEO_JOBS`：Wan 3.0 视频并发，默认 1；`ADCAST_DH_MAX_VIDEO_JOBS`：数字人视频并发，默认 1。
- `ADCAST_VIDEO_POLL_SECONDS`（默认 6）/ `ADCAST_VIDEO_TIMEOUT_SECONDS`（默认 1500）：视频轮询间隔/最长等待。
- `ADCAST_UPLOAD_MAX_FILES` / `ADCAST_UPLOAD_MAX_BYTES`：单会话上传数量/字节上限，默认 50 / 5GB。
- `ADCAST_VISION_MODEL`：视觉模型默认值（设置页保存后以设置页为准）。
- `WEBUI_CONSOLE_PORT` / `WEBUI_STUDIO_PORT` / `WEBUI_HOST` / `FILM_AGENT_ROOT`。

### 费用与恢复

- `gpt-image-2` 每次角色/场景生成都会真实提交并产生费用；`wan` 同理；`mock` 不花钱。首次提交前页面会确认。
- Wan 3.0 视频按秒计费（约 ¥0.6/秒），10 秒约 ¥6；提交前会确认。数字人流程还会产生 Seed-Audio 的 token 费用。
- 生成/入库中重启服务：会话标为 `interrupted`，attempt 保留 `jobId`/`taskId`，可以继续查询，不会自动重复提交。
- 第 8 步配音生成中重启：有上一版可用配音且指纹匹配时恢复为可用，否则标为失败；需要重新生成配音才会提交 Wan。
- 真实生成失败会保留错误和提示；不会自动重试付费提交。视频结果 URL 会过期，成功后会自动下载到会话 `attempts/<V...>/clip.mp4`。

## 普通任务台

- 启动页直接调用 `node runtime/run.mjs <task> --run-dir runs/webui-<时间戳>`，`AGENT_ENV_FILE` 用所选装配表；不走 `win-start.ps1`。
- 启动时会检查 DeepSeek Key：读 `DEEPSEEK_API_KEY` 或 `~/.deepseek_key`。
- 默认选中 `adcast-win-smoke.json`。完整成片（`case-0to1`）需要 3050 和案例数据，本机运行会失败，页面会提示。
- 运行产物仍在 `runs/`；服务只新增 `webui.log`。

## 安全

- 服务只监听 `127.0.0.1`，无鉴权，不要暴露到局域网/公网。
- 3050 的 adcast 写操作返回 403；配置/Key 只在 3040 修改。
- 两套 Key 分开保存：gpt-image-2 用 `gptImageApiKey`，视觉/Wan 3.0 用 DashScope `apiKey`；接口只回掩码，不写进会话/日志/SSE。
- 远程下载做了 SSRF 防护：只允许 http/https、80/443、无 credentials；DNS 解析到 loopback/私网/link-local/metadata 的链接会被拒绝，重定向逐跳复检。yt-dlp 内部重定向仍有残余风险，只导入可信链接。
- 动态标签会写 ad-cast 的 `config/tags.yaml`；每次写前备份到 `local-webui/.data/adcast-tag-backups/`，写后 CLI 校验失败会自动回滚。外部编辑器同时改这个文件仍可能冲突。
- 自动识别会把关键帧发往 MaaS 网关（DashScope），只对可信素材使用。
- `D:\Work\bilibili\ali_wan_api.md` 和 `ad-casting-agent\ali_wan_api.md` 仍含明文 Key，建议轮换并移出仓库，不要提交。

## 目录速查

- adcast 全局库：`data/adcast-library/`
- 会话：`runs/adcast-sessions/<id>/`（`session.json`、`workspace/`、`artifacts/`、`attempts/`、`director/`、`uploads/`、`frames/`）
- 偏好：`data/adcast-preferences.md`
- 生图/视觉/视频配置：`local-webui/.data/adcast.json`（gitignore；gpt-image 与 DashScope 两套 Key）
- 场景/视频 attempt：`runs/adcast-sessions/<id>/attempts/<S|V...>/`（scene.png / clip.mp4）
- 上传选帧：`runs/adcast-sessions/<id>/frames/<uploadId>-selected.jpg`（滑轨当前帧；旧会话的 8 帧文件保留）
- 第 8 步配音：`runs/adcast-sessions/<id>/attempts/<SP...>/speech.wav`（完整试听）与 `reference.wav`（>15 秒截断 / <1 秒补静音后的 Wan 参考）
- 配音逻辑：`lib/adcast-speech.mjs`（说话人判定、四段描述回退、指纹、15 秒规划）
- 自定义标签审计：`local-webui/.data/adcast-custom-tags.json`
- 标签文件备份：`local-webui/.data/adcast-tag-backups/`
- 插件 skill：`plugins/adcast/*/SKILL.md`
- ad-cast 受控词表：`D:\Work\bilibili\ad-casting-agent\config\tags.yaml`（动态标签会追加，自动备份）
