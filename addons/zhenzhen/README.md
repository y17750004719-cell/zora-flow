# ZHENZHEN Add-on

ZHENZHEN 的聊天、图片、视频实现和能力字段全部归本包维护。本包不导入 `apps/` 或 `@zora/shared`；可以与通用模型能力重复定义字段。宿主仅负责连接装配、错误转换、HTTP/Agent 入口、画布数据以及 Job 的持久化、排队、恢复和素材存储。

## 结构

```text
addons/zhenzhen/
├── addon.ts                 # manifest / apiVersion / z-chat、z-image、z-video 路由
├── config.ts                # 固定 API 入口和连接标识
├── models.ts                # 自己的模型分类
├── image-types.ts           # 自己的图片能力与请求类型
├── image-options.ts         # 图片参数规则与尺寸计算
├── model-baseline.json      # 官方文档核验后的 149 个视频/超分 ID
├── server/
│   ├── index.ts             # providerPlugin：供宿主装配的入口
│   ├── settings.ts          # 连接初始化、key 同步和设置校验
│   ├── chat-adapter.ts      # Chat Completions
│   ├── image-*.ts           # 图片 schema、请求、提交、查询
│   ├── video-models.ts      # 原有 15 个视频 profile + 扩展目录
│   ├── video-catalog.ts     # 新增型号、协议、能力、必填字段
│   ├── video-request.ts     # 无网络的供应商参数校验和 payload 构造
│   ├── video-adapter.ts     # 三类视频协议的提交/查询、素材上传
│   └── client.ts            # HTTP 响应解析、错误脱敏、引用素材上传
└── web/
    ├── index.ts             # browser-safe providerPlugin
    ├── settings-form.tsx    # 供应商设置、内置目录和启用开关
    ├── settings-host.ts     # 宿主注入按钮、选择器与设置 API 的 ports
    ├── image-*.tsx/ts       # 自己的图片 UI 和参数规则
    ├── video-settings.tsx   # 自己的视频参数 UI、必填提示与 JSON 校验
    └── video-options.ts     # 无网络校验、样片/超分后续请求准备
```

Server 的唯一发现入口是 `apps/server/src/addons/registry.ts`；Web 为 `apps/web/src/providers/addons.ts`。两者分别导入构建脚本生成的清单。`packages/addon-sdk` 只定义 manifest、连接和扩展装配契约，不包含模型能力。

## 视频基线与协议

来源：<https://api.seedance.nz/docs/llms.txt>，核验日期 2026-11-18。完整唯一 ID、协议和操作类型见 `model-baseline.json`。

| 协议 | 数量 | 提交 | 查询 |
| --- | ---: | --- | --- |
| openai-video | 48 | `/v1/videos` | `/v1/videos/{id}` |
| task-video | 100 | `/v1/video/generations` | `/v1/video/generations/{id}` |
| minimax-v2 | 1 | `/v2/video_generation` | `/v2/query/video_generation/{id}` |

共 149 个型号：141 个生成、4 个样片成片转换、4 个视频超分。覆盖原有 GK/V31/Omni/Kling Flash/MiniMax OW，以及 Seedance 2.0/2.5、Wan、HappyHorse、Kling v3/o3/v4、Hailuo、FLUX、Vidu、Muse、Motion 和 MiniMax ComfyUI 等视频系列。

超分精确 ID 为 `zhenzhen-upscaler`、`Topaz-Upscale-LowPirce`（上游原拼写）、`FlashVSR_video_upscale`、`vosr2-video-upscale`。Seedance 成片以 `metadata.draft_task_id` 引用已完成样片，FLUX 使用 `metadata.draft_cache`。

只把文档中输出视频的型号放入此清单。图片、音频、3D、Context IR 文本、主体管理、人脸识别和 TTS 等辅助接口不伪装成视频生成型号。`kling-lip-sync-video` 接受已经取得的会话/人脸/音频 ID；辅助接口自动编排留待单独接入。

文档没有明确枚举部分 Kling v3/o3、Hailuo 2.3、Vidu Q3 的可选时长/分辨率，本包不猜值，使用上游默认，显式原生参数由上游继续校验。本地目录不等于账户对全部 SKU 都有权限，也不会自动启用全部型号。

## 原生参数通道

公共的 model/prompt/duration/resolution/aspectRatio/inputImages/inputVideo 只是传输字段。型号是否允许或要求这些字段、如何转换 HTTP payload，由本包决定。特殊字段使用不透明对象：

```ts
providerOptions: {
  zhenzhen: {
    metadata: { seed: 0, generate_audio: false },
    // content: [...],       // MiniMax V2 或 Seedance multi
    // motion: {...},        // Motion Video
    // audio_control: {...}, // MiniMax V2
  },
}
```

Job API 中使用 `provider_options`。服务器在入队前及提交前校验字段、输入数量、模式和互斥选项。未知字段或跨模型字段会拒绝。JSON 编辑器里的无效输入会阻断生成，关闭参数面板也不会沿用旧的有效值。不要将 model、API key 或地址写入私有参数。

结果的 `providerMetadata` 保存任务 ID、样片缓存和返回尾帧等供应商字段；Job 中对应 `provider_metadata`。画布视频结果详情可查看这些字段；保存时保留元数据、来源型号和原生选项，刷新后仍可使用。超分引用持久化素材，由宿主在执行时读取和恢复，浏览器播放用的 blob 地址不会发送给上游。样片成片与视频超分入口只准备参数，用户仍需点击生成。目标型号须先在设置中选中、保存并启用；Seedance 国内/Global 区域保持一致。

## 兼容与恢复

- 保留 `ZHENZHEN/z-chat`、`ZHENZHEN/z-image`、`ZHENZHEN/z-video`、环境变量、已有 key 和已保存型号，不需要重填配置。
- 原来的 import 路径保留薄兼容导出；业务实现只维护在本包中。
- 旧图片的 OpenAI 命名空间字段在边界迁移为本包字段；通用 relay 仍维护自己的旧别名规则，不调用本包能力实现。
- 原 `/v1/videos` 任务保存原 ID。新 task-video/V2 任务保存 `zz:task-video:<id>` / `zz:minimax-v2:<id>`，重启后据此前缀查询原协议。前缀只用于宿主保存，发送上游前去除。
- 原生素材中的嵌套本地资产引用由宿主恢复，再交供应商上传。恢复已创建任务只查询，不再提交付费 POST。已开始提交但没能保存 ID 时沿用宿主 `provider_recovery_unavailable` 错误和人工处理机制。
- MiniMax V2 的不确定错误响应若携带 `X-Task-Id`，先保存该 ID 后恢复查询。

## 以后添加特殊供应商

1. 新建 `addons/<id>/` workspace 包，命名 `@zora/addon-<id>`，入口 `addon.ts`，`package.json` 标记 `"zoraAddon": true`。
2. 导出 `./manifest`、`./server`、`./web`，两个运行入口统一导出 `providerPlugin`；manifest 使用 `apiVersion: 1` 和唯一的 ID、connectionId。
3. 按 ZHENZHEN 的 Server/Web hooks 实现装配接口；供应商内部维护自己的模型与字段。Web 入口只能导出浏览器可用代码；通过 host ports 使用宿主 UI/API。
4. 为 Server/Web workspace 声明包依赖并安装，运行 `pnpm addons:generate`。应用 dev/test/typecheck/build 也会刷新清单；检查生成清单和 TypeScript 错误后重启/构建。
5. SDK 会拒绝重复 ID、路由冲突和不兼容的 manifest 版本。构建脚本只发现本仓库 workspace 包，生产运行时不扫描任意目录或热加载 JS。

Provider 扩展与画布 Node 扩展是两种契约。未来组件插件使用 `NodePlugin<TComponent>` 并单独接入画布节点注册表，不把 ReactFlow 组件塞入 Provider。首期不实现组件插件发现器、市场或运行时热替换。

## 验证

运行 `pnpm --filter @zora/addon-zhenzhen test` 验证型号基线、149 个最小请求、特殊协议、参数拒绝、边界隔离和 SDK 注册检查。宿主测试另外覆盖 Agent 真实注册目录、HTTP 私有字段入队、旧/新协议恢复、未知提交不重复扣费、嵌套素材恢复、旧图片参数、参数编辑器和样片成片准备。

所有网络生成测试使用 fake fetch，不调用真实付费生成接口。上游账户权限、生成质量和实际计费不在本地模拟验证范围内。

2026-11-18 验收：全量 `pnpm test` 1799 项通过（workspace 35、shared 236、Add-on 188、Web 421、Server 919）；全量 `pnpm typecheck`、Server build、Next 生产构建、变更文件 Biome 和 `git diff --check` 均通过。生产构建使用同步源码的临时副本，避免覆盖运行中的开发缓存。设置页已检查 149 型号目录搜索与移动端布局，当前两个已保存视频型号的真实本地 API 返回能力及限制。
