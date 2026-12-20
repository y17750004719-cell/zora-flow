# Agent 上下文管理

上下文预算、摘要、超限恢复由服务端的一个中间件统一处理。前端圆环只消费服务端快照，不用累计消耗推算窗口占用。

环境变量和默认值集中在 `config/context-config.ts`，预算计算、摘要中间件分别依赖它；历史投影模块不负责配置解析。供应商溢出错误识别位于 `agent/provider-errors.ts`，本地预算错误仍归预算模块。模型容量解析只接收 SDK profile 的输入/输出上限数据，不依赖 SDK 模型类型。

## 容量与连接

容量绑定实际 `provider/connection:model` 路由。优先采用连接的 `modelContexts[精确模型 ID]`，其次采用官方端点的精确模型目录、官方 SDK profile。兼容网关同名模型不会自动继承官方容量，也不按名称前缀匹配。

可以通过 `PUT /api/provider-settings` 更新连接，或在停服后编辑数据根目录中的 `provider_connections.json`：

```json
{
  "providers": [{
    "connectionId": "deepseek",
    "baseUrl": "https://your-provider.example/v1",
    "modelContexts": {
      "your-exact-model-id": {
        "contextWindow": 256000,
        "maxOutputTokens": 8192,
        "imageTokenCalculation": "fixed"
      }
    }
  }]
}
```

以上是 API 更新体；磁盘文件是连接数组，`modelContexts` 放在对应连接对象内。数字是配置示例，应按所用供应商的实际限制填写。`contextWindow` 表示输入与输出共享窗口，`maxInputTokens` 表示独立输入上限，可以同时配置。`maxOutputTokens` 是输出硬上限；实际每次生成最多预留 8192 tokens，且不超过窗口的 1/8。字段必须是正安全整数。空的 `modelContexts: {}` 清除该连接的覆盖。

本地用户窗口默认 `ZORA_USER_CONTEXT_LIMIT=256000`，触发比例默认 `ZORA_COMPACT_THRESHOLD=0.8`（大于 0 且不超过 1）。有效窗口取用户上限与已知模型容量的较小值；模型容量未知时使用用户上限作为本地窗口。默认大容量及未知容量模型在 **204,800 tokens** 触发整理，不会放任百万窗口累积到 800K。这个本地限制控制每次请求规模，不是会话累计消耗或计费额度。

最终输入触发点取以下限制的最小值，并向下取整：

1. 有效窗口 × 配置比例。
2. 已知模型的可用输入上限减安全余量。输入上限同时考虑 `maxInputTokens` 和共享窗口扣除输出预留；安全余量为 `min(fallbackBuffer, 有效窗口 × 10%)`。独立输入窗口不扣输出预留。
3. 显式配置的旧 `ZORA_AUTO_COMPACT_LIMIT - ZORA_FALLBACK_BUFFER`。
4. 仅容量未知时，显式配置的 `ZORA_UNKNOWN_CONTEXT_LIMIT`。

输出预留最多 8192 tokens，受模型输出上限及有效窗口的 1/8 约束，小窗口不会固定预留 8K。预算不足则拒绝请求；配置比例设为 1 也不会取消已知模型的输入/输出安全检查。`fallbackBuffer` 必须小于用户上限，存在旧全局上限时还必须小于该上限。

| 模型容量/配置 | 本地有效窗口 | 默认输入压缩触发点 |
| --- | ---: | ---: |
| 独立输入上限 1,048,576 | 256,000 | 204,800 |
| 共享窗口 128,000 | 128,000 | 102,400 |
| 共享窗口 8,192 | 8,192 | 6,349（含 1,024 输出预留和 819 安全余量） |
| 容量未知 | 256,000 | 204,800（仅本地策略，不代表模型可接受） |
| 百万模型，用户上限 128,000 | 128,000 | 102,400 |

128K 模型不会等到 205K 才压缩。容量未知的网关如果实际窗口更小，仍可能先收到供应商溢出错误；应在连接中填写真实容量，已有的一次紧急整理重试继续生效。`ZORA_UNKNOWN_CONTEXT_LIMIT` 留空默认无额外限制；需要保守策略时可显式填写 120000。旧环境变量仅在显式非空配置时生效，空值不会激活旧的 180K/120K 默认值。迁移与兼容行为见 [上下文限制配置迁移](../migration/context-limit-migration.md)。

`context.capacity.resolved` 记录路由预算；用户上限大于已知模型容量时记录 `context.user_limit_exceeds_model`。首次成功整理受用户上限限制的大容量模型时记录 `context.user_limit_applied`。使用旧全局变量时记录 `context.deprecated_config`。这些提示随中间件创建或首次整理输出，不在每次 token 估算时重复输出。

## 计数和 usage 的含义

- 请求估算覆盖最终 system prompt、实际工具 schema、有效历史、旧摘要和本轮临时图片。历史图片保留引用，当前附件及 `view_images` 结果只在请求中临时注入，像素不会写入图状态。
- 文本采用 UTF-8 启发式，图片支持 `fixed`、`openai-tiles`、`gemini-tiles`。只有匹配的模型族或显式配置才启用尺寸算法；其他模型采用固定估算。只解析内联图片尺寸，计数不会下载远程 URL；相同消息图片块在进程内复用尺寸结果，图片数据变化时重新解析。这些算法用于预算，不能作为计费依据。
- 供应商 usage 支持 LangChain、OpenAI Responses/兼容接口与 Gemini 原生字段。缓存命中/写入是输入的子集，reasoning 是输出的子集，不重复相加。Gemini 原生 candidates 与 thoughts 分开时先合并。缺失、负数和无效值保持未知，合法的零值保留。
- 每个模型调用按 `run_id` 聚合流式 usage 增量，结束时以完整 usage 替换；摘要显式记录一次。`run.completed`、`run.failed`、`run.canceled` 的可选 `usage` 汇总此次运行内已观测到的主 Agent、子 Agent 和摘要调用。失败或取消后的数据可能不完整，供应商未报告的用量无法推算。
- `_contextUsage` / 快照内 `cumulativeUsage` 是该图已成功提交的主模型与摘要用量累计；子图分别保存。它不是完整会话账单，也不作圆环的分子。
- 最近一次真实输入量可作下次估算的锚点，再加减本地测得的内容变化。路由、system 或工具 schema 改变时丢弃锚点。安全判断采用本地估算与锚点估算的较大值；每次实测记录 `context.estimation.deviation`，不根据单次偏差自动修改全局系数。

## 整理与恢复

每次模型请求前检查完整请求预算；切换小窗口模型自然走同一检查。DeepAgents 的文件系统、子 Agent 和工具调用修复中间件保留，内置摘要中间件由 Zora 的单一实现取代，避免双重压缩。

主 Agent 按 `preSubAgent`、子 Agent 中间件、`postSubAgent` 显式装配，子 Agent 复用前后两组，不依赖数组下标插入。图片注入后再检查预算；子 Agent 不发布主窗口事件。DeepAgents 升级时仍需核对其默认中间件变化，显式装配不会自动继承上游新增项；两处类型断言仅用于当前依赖版本间的 LangChain 类型兼容。

整理保留最新用户回合及完整并行工具调用组，将较早内容整理成摘要。摘要提示要求保留目标、约束、决策、未完成任务、文件路径、图片与任务引用，并区分用户要求和文档/工具中的内容。引用 ID 另行提取保留。摘要输入分块并按需合并，支持中文和 emoji 的 UTF-8 边界；最多调用 32 次，整次整理默认等待上限 60 秒。SDK 不响应取消时也会停止等待。

整理后重新计算完整预算，必须既减少内容，又低于触发阈值。过大的本次输入、无法整理的当前工具回合、空摘要、超时或整理失败会返回可操作提示；原始历史和既有摘要游标不被失败结果覆盖。

供应商明确报告 context overflow 时，最多执行一次紧急整理并重试一次。再次超限会终止；其他认证、网络或配额错误不会误判成上下文溢出。摘要自身超限作为整理失败结束，不递归重试。

图 checkpoint 保存原始消息和 `_summarizationEvent` 游标，只替换实际模型输入的投影。重启和多次整理后继续复用摘要；原始历史和图片仍可查看。成功摘要需随模型节点成功提交；若随后模型失败，下次请求可能再次整理原始历史，不会使用半提交结果。

## 事件、持久化和 UI

`context.updated` 事件携带 `runId`、`timestamp` 和 `status`：

```json
{
  "route": "provider/connection:model",
  "tokens": 90000,
  "source": "provider-based",
  "capacity": 256000,
  "capacitySource": "configuration",
  "userLimit": 256000,
  "modelCapacity": 1048576,
  "thresholdRatio": 0.8,
  "limitedByUser": true,
  "inputBudget": 204800,
  "outputReserve": 8192,
  "updatedAt": "2026-11-03T12:00:00Z"
}
```

`tokens` 是当前快照下预计下次上下文占用（不含尚未发送的草稿）。`provider-based` 仍是估算，不宣称下一次请求已实测。运行结束后移除临时图片的估算量。子 Agent 不覆盖主 Agent 的窗口快照。

新快照的 `capacity` 是本地有效窗口，`userLimit` 是用户配置上限，`modelCapacity` 是供应商模型容量（未知时不发送），`capacitySource` 仍描述模型容量的来源。`thresholdRatio` 是配置比例；`inputBudget` 是扣除安全约束及显式旧上限后的实际触发点，可能更低。`limitedByUser` 表示模型容量未知或用户上限小于模型容量。新字段可选，旧快照无需迁移；旧 `capacity` 继续按原来的模型容量解释。

服务端和前端都将最新快照写入助手消息的隐藏 `context_status` block，复用消息存储及 WebSocket replay，无需新增数据库字段。刷新后可恢复；旧会话没有快照时不显示虚构数据。状态更新不打断文本 delta 合并。模型切换时分子、分母一起失效，等对应路由的新快照；自动选择时从 `/api/models` 的 `defaultModel` 确认路由。

发送按钮旁的圆环始终可见，暂无统计时是空环。新快照以本地有效窗口为分母，即便模型容量未知也能显示本地占比，同时明确提示“本地窗口不代表供应商实际容量”。旧的无容量快照保持灰色且不虚构百分比。颜色根据实际输入触发点变化：低于触发点的 75% 为绿、接近触发点为黄、达到触发点为红（默认对应窗口的 60%/80%）。点击或键盘展开可查看 token 数、本地窗口、用户上限、模型容量、实际压缩触发点、配置比例及估算来源；用户上限超过模型容量时显示已按模型容量限制的提示。上次供应商请求的输入/输出独立展示，不混入窗口占用。弹层支持外部点击、Escape 和关闭按钮；窄屏内滚动。`context.compacted` 转为持久化的 `system_notice`，可展开查看整理前后 tokens 与保留消息数。

## 验证与边界

### 上下文计量与会话统计（2026-11-04）

`agent/context-breakdown.ts` 在最终请求入口计算 `ContextStatus.breakdown`：`system`（含技能的系统提示词）、`tools`（工具 schema）、`messages`（有效对话、工具结果与历史图片引用）、`temporary`（本轮注入的图片）、`summary`（替代旧历史的摘要）。五项相加严格等于 `breakdown.total`，摘要不再计入 `messages`。临时图片退出时同时扣除总量与分类。分类来自启发式估算，固定标记 `source: estimated`；它与锚点校准后的保守窗口压力 `status.tokens` 不必相等，UI 分开展示，不按比例虚构校准分类。容量配置变更也会使锚点指纹失效，日志区分 `route_changed` 与 `request_profile_changed`。

累计用量以 **chat sessionId** 为边界；项目里的 `conversationId` 是画布标识，不能混用。`agent/stream-adapter.ts` 以模型请求 ID 去重，结束时用完整 usage 替换流式增量，只累计成功结束的主 Agent、子 Agent 与摘要请求。失败重试的残留流式 usage 不进入成功总量；失败/取消运行可以保留已知用量事件，但不进入成功会话统计。输入包含缓存读写，输出包含 Reasoning，子集不重复相加。缺失的缓存/Reasoning 明细保持未知，任何一笔缺失时不把聚合值伪装成完整统计。

持久化复用 `agent_runs.usage` 与 `agent_runs.performance`，每个 runId 在完成时覆盖写入一次，重复完成通知不会重复累加。`features/agent-runs/session-stats.ts` 从成功运行汇总 lifetime usage；压缩、历史分页、模型切换不减少该值。旧运行缺字段时显示暂无统计或部分统计。当前运行后端是本地文件数据库，已验证并发写入和重开文件后的恢复；附带的 Supabase JSONB 迁移已在隔离的本机 PostgreSQL 18.3 最小 `agent_runs` 表上执行两次，验证幂等、旧记录保留、可空 JSONB、索引及 JSON 往返。未连接或修改用户数据库，未验证云端 Supabase 的既有完整 schema 与 RLS。没有新增计划草案中的两张累计表，以避免同一份 usage 在多处重复持久化及并发累加冲突。

查询入口为 `GET /api/sessions/:sessionId/stats`，返回共享 Zod 契约 `SessionStats`，先验证会话可见性，再读取统计。运行完成先持久化，再把服务端完整快照附到 `run.completed.sessionStats`，复用现有事件/replay，不另外维护三组统计事件。统计读取失败不把已完成运行改为失败。统计只在运行完成边界写入/读取，文本流不逐 token 写统计；终态通知会等待持久化，不能声称所有数据库工作都不增加完成延迟。

`agent/performance-metrics.ts` 使用单调时钟。TTFT 是模型请求开始到首个可见文本增量，不把 Reasoning、`thought: true` 或工具参数当作可见文本。平均模型耗时包含完整开始/结束的成功请求；摘要单独记录耗时，不提供 TTFT。子 Agent 通过父工具 ID 或 LangGraph checkpoint scope 识别，真实委派集成测试覆盖无 `parent_ids` 的事件形态。

TPS 以有 usage 且至少两个有效输出增量的对应样本计算：`sum(outputTokens) / sum(outputStreamMs / 1000)`，时间从首个有效输出增量到请求结束，包含 Reasoning 与工具参数生成。单块/非流式响应不推算速度。该值是**服务端观察速度**，网络、SDK 和网关缓冲仍会影响它，不能称为纯模型生成速度。模型性能取最近 20 个成功请求，工具指标取最近 20 次成功运行；累计 usage 不截断。工具既记录各次耗时之和，也记录执行区间并集形成的等待时间，嵌套父子调用不误标为并行。缓存命中率仅在所有相关请求都报告缓存字段时计算 `cachedInputTokens / inputTokens`。

前端圆环保留原入口及阈值颜色，详情在同一窗口纵向展示上下文占用、构成、累计、性能四个区块，无需切换 Tab。顶部已用 token 数下方增加进度条，使用本地有效窗口作为分母，并沿用圆环的预算阈值颜色；容量未知时保留空轨道，不虚构百分比，超限时条形封顶但文字保留实际占比。构成堆叠条可展开说明；桌面用 Popover，移动端用底部 Dialog 抽屉，内容内部滚动、标题和关闭按钮保持可见。刷新和重连从 HTTP 恢复，完成事件替换服务端快照，前端不自行累加。会话 ID、请求版本与时间戳共同隔离旧 HTTP、旧 replay 和切换会话后的迟到事件，重连刷新保留已有统计。费用不在本次范围。

### 真实采样验收记录

2026-11-04 对当前三个可用连接各执行 20 次合成中文累积请求；另执行 15 次基线、512/1024 图片、工具和较长输出的场景请求。只保存路由、估算、usage、性能，不保存凭据、接口地址或回复文本。

历史报告使用当时的旧品牌文件名，写入 `/tmp/loomic-context-metering-probe.json` 和 `/tmp/loomic-context-metering-scenarios.json`。三连接均使用项目当前的 Responses 适配链路，这不是对所有供应商原生协议的覆盖。

首次采样（修正流式碎片投影前）：

| 连接 / 模型 | 中文成功 / 尝试 | 成功请求 usage 提取率 | 有锚点时的请求前压力平均绝对误差 |
| --- | --- | --- | --- |
| change2pro/chat-responses:gpt-6-sol | 19 / 20 | 100% | 0.24% |
| change2pro/change-deepseek:deepseek-v4.1-flash | 20 / 20 | 100% | 195.36%（高估） |
| DeepSeek/deepseek:deepseek-flash | 20 / 20 | 100% | 72.25%（高估） |

首轮中文样本的本地估算为 1,517 tokens，Responses 连接报告 5,669，两个 DeepSeek 连接报告 947；本地中文估算未达到 15% 的目标。Responses 路由还包含本地无法观察的供应商/网关开销，后续锚点能跟踪该增量。本地压力仍取 `max(本地估算, 锚点预测)`，因此对 DeepSeek 的高估不会自动下调；本次没有用有限样本调低安全下限或为某个网关硬编码系数。**整体 10% 精度目标未通过**，不能把该结果写成计划全量验收通过。

诊断发现，SDK 在非 v1 Responses 助手消息中回放 `response_metadata.output`，而流式 `content` 可能保留大量带索引的推理碎片。估算器现在按原生回放内容计量，避免重复计算碎片外壳和 `tool_calls`；普通文本块先合并后估算，结果不随分块数量变化。v1 消息保持标准内容路径，畸形/空原生输出回退内容，未知类型保守估算，原生回放和旧 content 的图片不交叉扣减。

修正后再次对每个连接采样 20 轮，报告为 `/tmp/loomic-context-metering-replay-probe.json`：

| 连接 / 模型 | 中文成功 / 尝试 | 成功请求 usage 提取率 | 有锚点时的请求前压力平均绝对误差 |
| --- | --- | --- | --- |
| change2pro/chat-responses:gpt-6-sol | 20 / 20 | 100% | 0.09% |
| change2pro/change-deepseek:deepseek-v4.1-flash | 20 / 20 | 100% | 72.21%（高估） |
| DeepSeek/deepseek:deepseek-flash | 20 / 20 | 100% | 81.45%（高估） |

新一轮首个请求本地估算 1,492，实际分别为 5,671 / 950 / 950。碎片计量修正降低了其中一个网关的高估，但启发式中文估算、推理回放与供应商隐藏开销仍不能满足全路由精度目标；两个 DeepSeek 的 10% 目标仍未通过。样本内容相同而模型输出不同，不能把两轮误差差值视作严格对照实验，也不能据此拟合统一供应商系数。

补充场景中，Responses 和 DeepSeek/deepseek 连接均完成工具调用，并记录两次模型请求与一次工具执行。另一 DeepSeek 网关在三个补充场景中超时。512/1024 图片通用估算增量均约 1,848 tokens，Responses 实际输入增量约 313/1,234，DeepSeek/deepseek 约 184/652（含请求封装差异）。尚不满足图片误差 20% 的目标，也不能仅凭接口成功断言模型理解了图片；图片算法仍须根据具体连接的视觉能力和容量配置继续校准。

短回复可能整块到达，使旧采样中的 TPS 极高；据此增加了单输出块不计算速度的保护。较长输出样本能形成时间区间，但仍无法从接收时间剔除网关缓冲。用户确认没有可供对账的供应商 dashboard，缓存率 ±2%、TTFT >95% 与纯生成速度对账尚未验收；当前存在 Gemini 图片连接，但没有 Agent 对话使用的 Gemini 连接或官方 Google/Vertex 凭据，不能宣称 Gemini 对话 usage 提取率已通过真实测试。

本地分类计量微基准：100 条中文消息、预热 20 次后测 100 次，分类计量平均 0.19ms、p95 0.27ms，原总量估算平均 0.27ms。本结果只覆盖纯文本计量，不能替代大图片、生产数据库或网络端到端性能验证。自动化另覆盖 100 次成功运行的累计不漂移、12 个并发运行及重复完成更新、文件重开恢复、模型容量双向切换、摘要/临时内容、HTTP 401/404 和 WebSocket 持久化恢复。

补测同时执行 100 条中文消息、14 个工具定义的分类计量及 20 次模型请求的 2,040 个流式事件采集：预热 20 次后测 100 次，平均 0.19ms、p95 0.29ms、最大 0.37ms。报告为 `/tmp/loomic-metering-instrumentation-benchmark.json`。该结果仅证明本机纯计量/采集计算开销，未包含供应商、SDK 事件分发、数据库及 WS 传输，不能据此声称整条生产请求新增延迟始终小于 10ms。

补充压力测试使用确定性模型运行真实 LangGraph/DeepAgent 链路：110 轮同一 Graph 对话中多次压缩，并在第 55 轮重建 Agent，逐轮核对主模型与摘要请求数、usage 累计及预算，最终 checkpoint 保留 220 条原始消息。HTTP/WS 集成测试同时放行 12 个已进入模型调用的会话，验证完整文本、每个 run 的完成通知、按会话恢复的统计、消息与 checkpoint；同画布广播按 ack 中的 runId 过滤，避免把其他会话的完成事件当成本次结果。这些测试覆盖本地运行和存储压力，不等于真实供应商的 100 轮长对话或生产网络压测。

测试覆盖精确连接容量、不同窗口预算、无 usage 降级、usage 去重、工具调用/摘要统计、溢出仅重试一次、连续整理与重启、摘要失败/超时/取消、当前大输入熔断、临时图片退出、WebSocket 持久化、圆环与路由切换。

不应把模拟测试当作生产测量。原计划中的“成功请求 usage 提取率 >90%”“估算偏差 ±20%”“中文偏差 <15%”需要对实际使用的各供应商采样后才能验收。可按 `context.estimation.deviation` 日志分路由分析；生产环境尚不能承诺这些指标。摘要保留关键事实也需要长期任务样本验证，失败保护不会消除模型摘要遗漏的可能。

2026-11-03 验证记录：`pnpm test` 通过（工作区 35、服务端 563、前端 349、共享包 162），`pnpm typecheck` 和 `pnpm build` 通过，38 个改动 TS/TSX 文件的 Biome 检查通过。预算、压缩、估算、usage 与模型容量等 7 个核心模块的语句/行覆盖率 92.93%、分支覆盖率 89.29%。全量测试高并发时曾触发既有磁盘清理测试 5 秒超时，单独复跑和最终全量复跑均通过；没有放宽测试超时或移除测试。

2026-11-04 本地窗口修订验收：工作区 35、服务端 590、前端 359、共享包 163 项测试通过；`pnpm typecheck` 与 12 个改动 TS/TSX 文件的 Biome 检查通过。服务端全量首次高并发时，既有 checkpoint 资产清理测试触发 5 秒超时；以 `vitest run --maxWorkers=4` 复跑整个服务端后全部通过，未调整超时或删除测试。新增集成场景验证百万、128K、8K、未知容量及自定义 128K 用户窗口在阈值前后整理，并核对事件和 checkpoint 元数据。前端使用真实组件和示例快照检查浅色、深色、320px 窄屏及未知/小容量提示；临时预览路由已移除。本次未调用真实供应商验证估算误差，也未重跑生产构建。

2026-11-04 计量功能验收：共享包 164、工作区 35 项测试通过；最终全量服务端 605、前端 363 项通过，包含采样缓冲保护、工具聚合、断网 HTTP 恢复、StrictMode、会话隔离与 HTTP 401/404。三个新增核心计量模块（context-breakdown、performance-metrics、session-stats）的语句/行覆盖率 98.3%、分支覆盖率 86.66%、函数覆盖率 100%；`pnpm typecheck`、`pnpm build` 和 52 个改动 TS/TSX 文件的 Biome 检查通过。真实组件已检查桌面弹层、320px 移动抽屉、深浅主题、四个 Tab 与 Escape；临时预览路由已移除。服务端全量首轮与前端/类型检查一起高负载执行时，既有 checkpoint 清理测试触发 5 秒超时，复测通过，未放宽超时。真实供应商精度及 dashboard 对账保留上述未通过/待验收状态，不以自动化测试代替。

2026-11-04 补充验收：碎片投影修正、畸形/v1 原生输出与图片交叉扣减的回归测试，以及 110 轮 Graph 和 12 路真实 WebSocket 并发测试加入后，服务端全量 **616 项通过**（85 个文件，`--maxWorkers=2`）。`pnpm typecheck`、`pnpm build`、54 个改动 TS/TSX 文件的 Biome 检查与 `git diff --check` 通过；生成数据库类型保留原格式。token-estimator、context-breakdown、performance-metrics、session-stats 四模块的针对性测试覆盖语句/行 **96.16%**、分支 **85.71%**，其中 estimator 行覆盖率 **94.02%**。前端 363、共享包 164、工作区 35 项沿用本轮此前已通过的结果。

| 计划验收项 | 当前结论 |
| --- | --- |
| 五类构成、累计用量、性能指标、持久化与同窗四区块 UI | 已实现，本地测试通过 |
| 100+ 轮对话、10+ 并发请求与 WS 推送 | 确定性模型下的真实 Graph/HTTP/WS 链路通过；生产供应商压力未验证 |
| PostgreSQL 迁移 | 本机隔离 PostgreSQL 18.3 通过；云端完整 Supabase/RLS 未验证 |
| 已配置三个 Responses 连接的 usage 提取 | 各 20 次复测全部成功，usage 提取率 100% |
| 中文 <15%、图片 <20%、有锚点总量 <10% | 尚未全部通过，保留上文实测误差 |
| 新增请求延迟 <10ms | 本地纯计算采样小于 1ms；生产端到端指标未验证，完成事件仍等待异步持久化 |
| Gemini usage、dashboard 缓存率 ±2% 与速度对账 | 缺少 Gemini 对话配置及对账数据；现有 Gemini 图片连接不等于对话覆盖，用户已确认没有 dashboard |

因此本次功能落地与本地验证已完成，完整计划验收目标仍未完成。后续精度工作需要对应连接的 tokenizer/视觉计量规则或可对照的服务端计量能力；单一中文样本的拟合系数无法证明跨任务精度，也不应替代预算保护。
