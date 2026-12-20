# Zora 图片/视频生成模型参考手册

> 记录 Zora 图片和视频生成的工具参数、模型注册与任务接口。

---

## 一、架构概览

```
LLM Agent
  │
  ├─ generate_image tool (归一化 schema)
  │     │
  │     └─ Provider Registry
  │
  └─ generate_video tool (归一化 schema)
        │
        └─ Provider Registry
```

### 三层归一化设计

| 层 | 职责 | 文件 |
|---|---|---|
| **Tool 层** | LLM 调用的统一 schema，语义化参数 | `agent/tools/image-generate.ts`, `video-generate.ts` |
| **Provider 层** | 将归一化参数映射到供应商请求 | `generation/providers/` |
| **API 层** | 按连接协议提交生成请求 | 供应商 API |

---

## 二、图片模型

### 2.1 Tool 层归一化 Schema (`generate_image`)

| 参数 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `title` | string | (必填) | 图片元数据标题 |
| `prompt` | string | (必填) | 详细的图片描述 |
| `model` | enum | 由注册表决定 | 从注册表动态构建 |
| `ratio` | 9 个命名预设或 `custom` | `square` | 宽高比，完整取值见[图片生成 API](image-generation-api.md) |
| `customRatio` | string | (可选) | 自定义比例，例如 `16:9` 或 `1.78` |
| `resolution` | `1k \| 2k \| 4k \| auto` | `2k` | 输出尺寸档位，与质量独立 |
| `quality` | `auto \| low \| medium \| high` | `high` | 采样质量，不决定输出尺寸 |
| `outputFormat` | `png \| jpg \| webp` | (可选) | 输出格式 |
| `inputImages` | string[] | (可选) | 参考图 URL |

生成结果由系统自动保存并按媒体原始尺寸放入当前画布。Agent 不传递画布坐标，也不负责画布编排。

### 2.2 模型清单

`GET /api/image-models` 返回当前注册的图片模型和能力。

### 2.3 Provider 层参数映射

#### 分辨率与质量分别映射

| 模型 | 分辨率参数 | 1K / 2K / 4K | 独立质量 |
|---|---|---|---|
| OpenAI 兼容图片连接 | `size` | 精确像素；限制长边 3840px、总像素 8,294,400 | 直接传 `quality` |
| Google Developer | `imageConfig.imageSize` | `1K` / `2K` / `4K` | 无原生控制，忽略 |

默认使用 2K 与高质量。`resolution=auto` 时 OpenAI 发送 `size=auto`，其他适配器省略分辨率字段；固定尺寸模型仍使用其原生尺寸。所有结果宽高都从实际图片文件读取，不以请求估算值覆盖返回结果。

旧的 `aspectRatio` 与 `standard/hd/ultra` 请求已移除，调用方必须更新。已有画布的旧配置只在前端读取时转换，随后以新参数提交。

#### Aspect Ratio 特殊处理

| 模型 | 处理方式 |
|---|---|
| GPT Image 1.5 | 限制为 `1:1, 3:2, 2:3`，其他比例自动归一化到最近 |
| Google Developer | 将预设或自定义比例归一化到可用比例；最终尺寸以返回图片为准 |

`output_format` 的可用值按模型能力决定。

---

## 三、视频模型

### 3.1 Tool 层归一化 Schema (`generate_video`)

| 参数 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `prompt` | string | (必填) | 详细视频描述（动作、镜头、光线、情绪） |
| `model` | enum | 由注册表决定 | 从注册表动态构建，含能力描述 |
| `duration` | int (3-16) | 5 | 视频时长（秒），按模型约束 |
| `resolution` | `480p \| 720p \| 1080p` | `720p` | 输出分辨率 |
| `aspectRatio` | `1:1 \| 16:9 \| 9:16 \| 4:3 \| 3:4` | `16:9` | 宽高比 |
| `inputImages` | string[] (max 7) | (可选) | I2V 参考图（首帧/参考） |
| `inputVideo` | string | (可选) | V2V 源视频，按模型能力提供 |
| `enableAudio` | boolean | true | 是否生成同步音频 |

### 3.2 模型清单

`GET /api/video-models` 返回当前注册的视频模型及其能力、限制和价格信息。

---

## 四、Job Queue 配置

| 参数 | 图片生成 | 视频生成 |
|---|---|---|
| Queue 名称 | `image_generation_jobs` | `video_generation_jobs` |
| Job Type | `image_generation` | `video_generation` |
| Visibility Timeout | 120s (2 分钟) | 300s (5 分钟) |
| Poll Interval | 2s | 3s |
| Max Wait (Agent) | 120s | 300s |
| Max Retries | 3 | 3 |
| 存储路径 | `{ws}/generated/{ts}-{id}.png` | `{ws}/generated/{ts}-{id}.mp4` |
| 存储 Bucket | `project-assets` (public) | `project-assets` (public) |

---

## 五、API 端点

| 端点 | 方法 | 说明 |
|---|---|---|
| `/api/image-models` | GET | 返回所有注册图片模型 |
| `/api/video-models` | GET | 返回所有注册视频模型（含 capabilities/limits） |
| `/api/jobs/image-generation` | POST | 创建图片生成任务 |
| `/api/jobs/video-generation` | POST | 创建视频生成任务 |
| `/api/jobs/:jobId` | GET | 查询任务状态 |
| `/api/jobs/:jobId/cancel` | POST | 取消任务 |

---

## 六、代码文件索引

| 文件 | 职责 |
|---|---|
| `apps/server/src/generation/types.ts` | 所有类型定义（Image/Video Params, Provider 接口, VideoModelInfo） |
| `apps/server/src/generation/providers/registry.ts` | Provider 注册表（注册、查找、模型枚举） |
| `apps/server/src/agent/tools/image-generate.ts` | 图片工具（动态 schema + job/direct 双模式） |
| `apps/server/src/agent/tools/video-generate.ts` | 视频工具（动态 schema + job/direct 双模式） |
| `apps/server/src/features/jobs/executors/image-generation.ts` | 图片任务执行器 |
| `apps/server/src/features/jobs/executors/video-generation.ts` | 视频任务执行器 |
| `apps/server/src/worker.ts` | Worker 进程（轮询两个队列） |
| `apps/server/src/features/jobs/job-service.ts` | Job 服务（创建/状态/取消） |
| `packages/shared/src/job-contracts.ts` | 共享类型和 API schema |
