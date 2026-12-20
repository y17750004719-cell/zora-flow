# 图像生成 API：共享字段与供应商能力

Zora 以 OpenAI Images API 的字段语义作为通用图像请求基准，再按模型能力决定字段是否可用。共享业务参数在请求中使用统一字段；尺寸映射、HTTP 路径、同步或异步生命周期由各供应商 Adapter 处理。

应用默认质量为 `high`。这与 OpenAI API 的原生默认值 `auto` 不同，是 Zora 的应用默认设置。

```json
{
  "prompt": "A red ceramic teapot on a white table",
  "model": "openai/official:gpt-image-2.6-sunburst",
  "apiVersion": "v2",
  "ratio": "wide",
  "resolution": "1k",
  "quality": "high",
  "outputFormat": "svg",
  "svg": { "reasoning": { "effort": "high" } }
}
```

直接生成使用 `POST /api/agent/generate-image`；工作流通过 `POST /api/jobs/image-generation` 提交后台任务。画布和 Agent 共用下表中的业务字段。服务端会在调用供应商前按模型能力校验，能力不支持或组合不兼容时拒绝请求。

## 共享字段

| 字段 | 应用取值 | 说明 |
|---|---|---|
| `quality` | `auto`、`low`、`medium`、`high`、`xhigh`、`max` | 取值由模型能力限制；OpenAI 2.5/2.6 和 ZHENZHEN 的支持范围不同。应用默认 `high`。 |
| `outputFormat` | `png`、`jpg`、`webp`、`gif`、`svg` | 型号能力控制可选格式；OpenAI Adapter 将 `jpg` 映射成 API 的 `jpeg`。 |
| `n` | 整数，API 字段范围 1-10 | 当前 Zora 的生成和存储链路只声明单张输出能力，模型能力最大值为 1；官方 API 的 `n` 上限不代表 Zora 已支持多张结果。 |
| `background` | `auto`、`opaque`、`transparent` | 透明背景只允许与 PNG 或 WebP 搭配，具体型号仍需支持。 |
| `outputCompression` | 0-100 | 仅 JPEG/WebP；GIF、SVG 不支持。 |
| `complexity` | `low`、`medium`、`high` | 按型号能力开放；ZHENZHEN lowprice 不支持。 |
| `moderation` | `auto`、`low` | 按型号能力开放。 |
| `frameCount` | 2-16 | 仅 GIF。 |
| `frameDurationMs` | 最小 20ms | 仅 GIF；ZHENZHEN 要求 10ms 步进。 |
| `svg.model` | 字符串 | OpenAI 在开启 SVG 作者模型选择时才要求；ZHENZHEN GPT Image G v2.6 固定为 `gpt-5.4-mini`。 |
| `svg.reasoning.effort` | `none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max` | 按 SVG 作者模型能力开放。 |
| `providerOptions` | `openai`、`zhenzhen` 命名空间 | 仅保留供应商专属选项，例如 OpenAI 原生尺寸和编辑时的 `inputFidelity`、ZHENZHEN 原生尺寸。 |

`ratio`、`resolution` 和 `customRatio` 保留 Zora 的尺寸抽象；OpenAI 主要接收像素尺寸，ZHENZHEN 还可使用原生比例和分辨率档位。固定预设和自定义比例的尺寸算法如下。

| ratio | 比例 | 1K 请求尺寸 | 2K 请求尺寸 | 4K 请求尺寸 |
|---|---|---|---|---|
| square | 1:1 | 1024×1024 | 2048×2048 | 4096×4096 |
| portrait | 2:3 | 1024×1536 | 1360×2048 | 2352×3520 |
| landscape | 3:2 | 1536×1024 | 2048×1360 | 3520×2352 |
| portrait43 | 3:4 | 1008×1344 | 1536×2048 | 2448×3264 |
| landscape43 | 4:3 | 1344×1008 | 2048×1536 | 3264×2448 |
| story | 9:16 | 720×1280 | 1152×2048 | 2160×3840 |
| wide | 16:9 | 1280×720 | 2048×1152 | 3840×2160 |
| ultrawide | 21:9 | 1280×544 | 2048×880 | 3840×1648 |
| ultratall | 9:21 | 544×1280 | 880×2048 | 1648×3840 |

自定义比例按分辨率档位限制长边和总像素，并将尺寸向下对齐到 16 的倍数；不支持的尺寸组合会在请求供应商前报错。`auto` 由供应商决定实际尺寸，响应中的宽高来自生成结果。

## 供应商协议

| 供应商 | 请求路径与生命周期 | 特有规则 |
|---|---|---|
| OpenAI Images API | 同步 `POST /v1/images/generations` 或 `/v1/images/edits` | Adapter 将共享字段映射到 OpenAI wire 字段，编辑使用 Edits 端点。SVG 能力由模型 profile 控制。 |
| ZHENZHEN GPT Image G v2.6 | 异步 `POST /v1/image/generations`，随后轮询 `GET /v1/image/generations/{id}` | 路径使用单数 `image`；SVG/GIF 仅文生图且单张输出。SVG 使用固定作者模型 `gpt-5.4-mini`。 |
| Gemini 原生图片 API | Gemini 中转使用 `generateContent` | Nano Banana 2 是 Gemini 3.1 Flash Image 的产品名称（模型 ID `gemini-3.1-flash-image`），共用同一能力规则：支持 0.5K/1K/2K/4K、14 张参考图及 `minimal`/`high` 思考等级，默认 `minimal`。Gemini 3.1 的 `thinkingLevel` 映射为 `thinkingConfig.thinkingLevel`。 |

Nano Banana 2.1（`gemini-nano-banana-2.1`）是独立模型，不是 Gemini 3.1 Flash Image 的别名；官方能力表为其声明 `minimal`/`medium`/`high`，默认 `medium`，中转请求使用 `generationConfig.thinkingConfig.thinkingLevel`。

在 OpenAI 协议连接中使用 Nano Banana 时，模型能力声明开放 `aspect_ratio` 与 `quality`；质量使用 OpenAI 基础枚举 `auto`、`low`、`medium`、`high`，应用默认发送 `high`。请求不发送 `size` 或 `image_size`。供应商对字段和枚举的实际支持仍需真实调用验证。

两种路径不会合并成一个传输实现。以后接入兼容 OpenAI 字段的网关时，可以复用共享字段映射，同时由该连接的协议 Adapter 决定 URL、是否异步及如何取回结果。

## SVG 与 GIF

模型列表返回的 `imageCapabilities` 决定格式、输入模式、SVG reasoning 选项和 GIF 参数范围。界面只显示当前型号和生成模式支持的选项；服务端在直接请求和后台任务执行时再次校验。未知或不支持的格式不会因模型名称相似而自动获得能力。

当前应用对 SVG/GIF 都限制 `n=1`。GIF 仅允许纯文本生成；SVG 是否允许图生图由供应商 profile 决定，ZHENZHEN 2.6 仅允许文生图。OpenAI GIF 图生图暂不开放。

服务端收到 SVG 后会先按 XML 结构清理，再解析尺寸和写入存储。清理器只保留受支持的 SVG 元素和属性，移除脚本、事件属性及外部资源引用；无效或超出复杂度限制的 SVG 会被拒绝。持久化保留清理后的矢量内容，MIME 为 `image/svg+xml`、文件扩展名为 `.svg`。前端通过图片资源预览，不将 SVG 当作活动 HTML 文档插入页面。

## 官方字段基准与应用支持范围

OpenAI Images 的 Generations 和 Edits 官方字段见本页末尾引用。Zora 使用的请求字段由 [`buildOpenAIRequestFields`](../../apps/server/src/generation/providers/openai-image-options.ts) 组装。

当前 Zora 请求链路没有接入 OpenAI 专属的 `stream`、`partial_images`、`safety_identifier`、已弃用的 `user`、legacy `response_format`/`style`，也没有接通 Edits 的 `mask` 和 `markup`。`inputFidelity` 已通过 `providerOptions.openai` 支持，但仅对提供该能力的模型和图像编辑模式有效。这些基准字段是否在应用侧可用，取决于是否完成对应的验证、请求映射和响应处理；不要仅凭官方字段目录推断应用已经支持。

旧画布和任务数据中的共享参数会在读取时从历史供应商命名空间归一化到通用字段；后续保存使用顶层共享字段，供应商特有选项继续留在 `providerOptions`。

## 来源

- OpenAI Images Generations: https://developers.openai.com/api/reference/resources/images/methods/generate
- OpenAI Images Edits: https://developers.openai.com/api/reference/resources/images/methods/edit
- ZHENZHEN API 文档: https://api.seedance.nz/docs/llms.txt
- Gemini image generation: https://ai.google.dev/gemini-api/docs/image-generation
- Gemini 3.1 Flash Image model: https://ai.google.dev/gemini-api/docs/models/gemini-3.1-flash-image
