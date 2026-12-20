<p align="center">
  <img src="apps/web/public/logo.svg" alt="Zora Flow Logo" width="80" />
</p>

<h1 align="center">
  Zora Flow
</h1>

<p align="center">
  Open-source alternative to <b>Lovart</b> / <b>CapCut Video Studio</b> / <b>Canva AI</b><br/>
  Canvas-based AI creative workspace — no timeline, no templates, just talk.
</p>

<p align="center">
  <img width="900" src="docs/images/base-image.png" alt="Zora Flow" />
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Next.js-15-black?logo=next.js" alt="Next.js" />
  <img src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white" alt="React" />
  <img src="https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?logo=tailwindcss&logoColor=white" alt="Tailwind CSS" />
  <img src="https://img.shields.io/badge/Fastify-5-000000?logo=fastify" alt="Fastify" />
  <img src="https://img.shields.io/badge/LangGraph-1.2-1C3C3C?logo=langchain&logoColor=white" alt="LangGraph" />
  <img src="https://img.shields.io/badge/Storage-SQLite-3FCF8E" alt="SQLite Storage" />
  <img src="https://img.shields.io/badge/XYFlow-Workflow-1A192B" alt="XYFlow" />
  <img src="https://img.shields.io/badge/Turborepo-Monorepo-EF4444?logo=turborepo&logoColor=white" alt="Turborepo" />
  <img src="https://img.shields.io/badge/pnpm-10-F69220?logo=pnpm&logoColor=white" alt="pnpm" />
</p>

<p align="center">
  <img width="900" src="docs/images/home-image.png" alt="Zora Flow Workspace" />
</p>

---

## 💡 Zora Flow（简称 Zora）是什么

CapCut 刚推出了 Video Studio——基于画布的 AI 视频制作空间，Lovart 做的是 AI 设计 Agent，Canva 也在往 AI 方向猛推。这类产品的共同点：闭源、数据不在你手里、定价你说了不算。

Zora Flow 做的是同一件事，但完全开源。你在无限画布上跟 AI 对话，它直接生成图片、视频，摆好位置，调好样式。不需要时间轴，不需要模板，不需要学 prompt 工程。说"把左边那张换成暖色调"，AI 就懂了。

从构思、角色设定、故事板、场景生成、细节打磨到导出——整个创作流程在一个画布上完成。底层是 LangGraph 驱动的 Agent，通过已配置的模型连接生成图片和视频。

开源，可以自己部署，数据全在你手里。

本仓库是纯本地单用户发行版：无需 Docker、Supabase 或 PostgreSQL。用户、项目、画布、聊天、任务、技能、Agent 状态、Provider 设置及媒体默认保存在项目 `data/` 中。启动后自动使用固定用户；生成图片、视频及模型对话仍需要自行配置外部 AI Provider。

<p align="center">
  <img width="900" src="docs/images/canvas-image.png" alt="Zora Flow Canvas" />
</p>

---

## ✨ Features

🗣️ **对话式画布设计**
- 在无限画布上和 AI 对话，直接生成、编辑、排版
- 多轮对话迭代，说"把左边那张图换成暖色调"就行
- Agent 看得懂画布上下文，知道你在说哪个元素

🖼️ **图片生成（15+ 模型）**
- Google Imagen 4 / Gemini Image
- OpenAI DALL-E 3 / GPT Image
- 填自己的 API Key，按需组合

🎬 **视频生成**
- ZHENZHEN 视频模型支持文生视频、图生视频，具体能力随模型而定
- 支持音频的模型可生成原生音频

🎨 **无限画布**
- 基于 XYFlow，支持文本、图片、视频、Midjourney 与 RunningHub 插件节点和节点连线
- 能力驱动的模型目录与协议适配；支持出站代理与单连接代理
- 全局常驻侧边栏、可自定义 Agent Bot 头像与 Workspace Skills
- AI 生成的素材直接落在画布上，不用手动导入
- 自动保存、撤销重做、缩放与背景色设置；图层和文件入口暂为占位

🧩 **可扩展技能系统**
- Markdown 定义 workspace 技能
- 按项目扩展 Agent 能力

---

## 🏗️ Architecture

```text
Next.js Web (127.0.0.1:3000)
          ↕ REST / WebSocket
Fastify API (127.0.0.1:3001) + LangGraph
          ↕                     ↕
     SQLite 数据与媒体 ←→ Image / Video Worker
          data/（项目内，跨进程锁 + 原子写入 + 事务恢复）
```

| Component | Tech | Role |
|-----------|------|------|
| Frontend | Next.js 15 + React 19 + XYFlow | 画布、聊天、工作区 |
| API | Fastify 5 + LangGraph | Agent、WebSocket、REST |
| Worker | Node.js + 本地持久化队列 | 图片/视频异步任务 |
| Persistence | better-sqlite3 + WAL + proper-lockfile | 项目、聊天、技能、任务及 Agent 状态 |
| Media | 项目内文件系统 | 上传和生成的图片/视频 |

---

## 🛠️ Tech Stack

| Layer | Technology |
|-------|-----------|
| Monorepo | Turborepo + pnpm |
| Frontend | Next.js 15 (App Router), React 19, Tailwind CSS 4 |
| Canvas | XYFlow |
| Backend | Node.js, Fastify 5, TypeScript |
| AI Framework | LangChain 1.2, LangGraph 1.2 |
| LLM Providers | OpenAI-compatible, Gemini relays, DeepSeek |
| Image Generation | Google Gemini, OpenAI-compatible connections, ZHENZHEN |
| Video Generation | ZHENZHEN |
| Data | SQLite (WAL), JSON configuration |
| Identity | Fixed local user and workspace; no login |
| Storage | Local filesystem |
| Queue | SQLite queue with atomic visibility leases |
| Payments | Removed |
| Linting | Biome |
| Testing | Vitest |

---

## 🚀 Getting Started

### 准备与启动

仓库：[github.com/y17750004719-cell/zora-flow](https://github.com/y17750004719-cell/zora-flow)。

需要 Node.js **22+** 和 pnpm（项目声明 `10.26.2`）。在项目根目录执行：

```bash
git clone https://github.com/y17750004719-cell/zora-flow.git
cd zora-flow
pnpm install
cp .env.example .env.local
# 在 .env.local 中填写自己的 Provider 配置和 API Key
pnpm dev
```

macOS 可双击 `start.command`；Windows 可双击 `start.bat`。启动器检查依赖与 Provider 配置并启动 Web、API 和 Worker。打开 `http://localhost:3000`，无需登录。macOS 启动脚本会处理 3000/3001 端口占用，运行前请确认端口属于本项目。

Windows PowerShell 若拦截 `pnpm.ps1`，使用 `pnpm.cmd`；首次配置可用 `Copy-Item .env.example .env.local`。启动、迁移和原生依赖排查见 [Windows 使用说明](docs/windows.md)。本地 Web 支持 `localhost`、`127.0.0.1` 和 `[::1]` 的同协议、同端口访问。

```bash
pnpm health          # 检查环境、SQLite 和服务状态
pnpm typecheck
pnpm test
pnpm build
```

停止使用 Ctrl+C、`stop.command` 或 `stop.bat`。停止不会删除数据，Worker 会等待正在执行的任务；强制结束后未确认的任务在可见性租约到期后重新领取。

API、Worker 和 Agent 结构化日志写入 `apps/server/logs/pipeline-YYYY-MM-DD.log`；可通过 `ZORA_LOG_FILE` 指定其他文件（相对项目根目录，指定后需自行轮转）。运行失败事件的 `error.details.errorCode` 与 `agent_runs.error_code` 可区分网络、供应商 5xx、超时和取消。

### 管理本地插件

把插件包放到 `addons/` 后，在仓库根目录运行以下命令。以 RunningHub 为例：

```bash
pnpm addons:install runninghub
pnpm addons:uninstall runninghub
```

命令会同步前后端构建依赖和注册表。执行前停止 Zora Flow，执行后重新启动，发布时重新构建。卸载保留插件源码、连接配置、API Key 和工作流数据。重装后沿用原来的设置。「设置 → 插件」中的启用开关继续控制已安装插件是否启用。ZHENZHEN 目前是宿主的内置依赖，可在设置页停用。

### 数据与备份

默认 `ZORA_DATA_ROOT=./data`，相对路径始终以项目根目录为基准：

```text
data/
├── zora.db                             # 项目、画布、聊天、队列、Agent 记忆与去重检查点
├── zora.db-wal / zora.db-shm          # SQLite 运行时文件，不能单独删除
├── provider_connections.json             # 供应商配置（继续保留为文件）
├── .env                                  # Provider API 密钥
├── storage/                              # 原始媒体与按内容哈希保存的图片
├── sandbox/、sandbox-dev/                # Agent 沙盒文件
├── recovery-backups/                     # 手动画布恢复快照
└── trash/                                # 软删除备份
```

首次启动时，如仅存在旧版 `data/loomic.db`，系统会自动迁移为 `data/zora.db` 并保留备份。首次启动自动创建用户/工作区并安装仓库内置技能，后续启动保留已有编辑和禁用状态。API 与 Worker 使用 SQLite WAL；查询通过索引、字段投影与分页读取，写入保留业务校验和画布版本冲突检查。队列通过原子事务领取租约，文件移动有可恢复日志。

**备份前先停止 Web、API 和 Worker，再复制整个 `data/` 目录**，恢复时也先停止服务。此目录包含密钥、聊天和媒体，已被 Git 忽略，请妥善保管。不要在服务运行时手工编辑数据库或只恢复一个有关联的文件。操作步骤、验收与回退见 [SQLite 存储说明](docs/architecture/sqlite-storage.md)。

开发版不再提供旧 Supabase/Storage 数据导入，也不依赖 PostgreSQL。SQLite 的本地备份、恢复、校验和 JSON 文件迁移命令继续保留。

---

## ⚡ Worker Scaling

每个 Worker 从项目内队列领取任务，并发数由环境变量控制。文件锁防止重复领取同一有效租约；宕机后可重领，属于至少一次处理。外部生成服务可能在崩溃/重试时重复调用。所有 Worker 必须使用同一个 `ZORA_DATA_ROOT`。

```bash
# Local: start multiple workers
pnpm --filter @zora/server dev:workers:2   # 2 workers
pnpm --filter @zora/server dev:workers:3   # 3 workers
```

| Variable | Default | Description |
|----------|---------|-------------|
| `WORKER_IMAGE_CONCURRENCY` | `3` | Image generation slots |
| `WORKER_VIDEO_CONCURRENCY` | `2` | Video generation slots |
| `WORKER_POLL_INTERVAL_MS` | `500` | Maximum wait in milliseconds after an idle queue scan |
| `WORKER_ID` | random | Worker instance identifier |

每个插件队列默认有一个槽位。旧配置里的 `WORKER_CONCURRENCY` 和 `WORKER_MAX_BATCH_SIZE` 会被忽略。

本发行版面向单机使用，通常一个 Worker 已足够。

---

## 📂 Project Structure

```text
zora-flow/
├── addons/                 # RunningHub、ZHENZHEN 插件
├── apps/
│   ├── web/                # Next.js 工作区与画布
│   └── server/             # API、Agent 和 Worker
├── packages/
│   ├── addon-sdk/          # 插件 SDK
│   └── shared/             # 共享合约和类型
├── skills/                 # Workspace Skills
├── tests/                  # 跨包回归测试
├── docs/                   # 架构与使用文档
├── data/                   # 本地数据（不纳入版本控制）
└── .env.example            # 环境变量模板
```

---

## 🔐 Environment Variables Reference

### 本地路径（可选）

| Variable | Default | Description |
|----------|---------|-------------|
| `ZORA_DATA_ROOT` | `./data` | 项目数据目录 |
| `ZORA_STORAGE_ROOT` | `<dataRoot>/storage` | 媒体目录；通常无需覆盖 |
| `ZORA_AGENT_FILES_ROOT` | `<dataRoot>/workspace` | Agent 工作目录 |
| `ZORA_SKILLS_ROOT` | `./skills` | 仓库内置技能 |

### AI Providers (at least one chat connection required)

| Variable | Description |
|----------|-------------|
| `ZORA_AGENT_MODEL` | Agent LLM route and model (e.g., `change2pro/responses:gpt-6-sol`) |
| `ZORA_PROVIDER_CHANGE2PRO_*` | Independent change2pro chat/image connection URLs, keys, protocols and model lists |

### Server & Worker

| Variable | Default | Description |
|----------|---------|-------------|
| `ZORA_SERVER_PORT` | `3001` | API server port |
| `ZORA_WEB_ORIGIN` | `http://localhost:3000` | Frontend origin (CORS) |
| `ZORA_AGENT_BACKEND_MODE` | `state` | Agent persistence (`state` or `filesystem`) |
| `ZORA_SKILLS_ROOT` | `./skills` | Path to skills directory |
| `WORKER_IMAGE_CONCURRENCY` | `3` | Image generation slots |
| `WORKER_VIDEO_CONCURRENCY` | `2` | Video generation slots |
| `WORKER_POLL_INTERVAL_MS` | `500` | Maximum wait in milliseconds after an idle queue scan |

---

## 🤖 模型与连接

模型目录由已配置连接及其能力决定。聊天支持 OpenAI 兼容、Gemini 和 DeepSeek 等协议；图片与视频能力取决于所选模型及供应商，ZHENZHEN、Midjourney 和 RunningHub 可通过相应连接或插件使用。请在设置页配置连接、获取模型并查看各模型支持的参数；实际费用以供应商账单为准。

---

## 🤝 Contributing

Contributions welcome!

1. Fork [zora-flow](https://github.com/y17750004719-cell/zora-flow)
2. Create a feature branch (`git checkout -b feat/amazing-feature`)
3. Commit your changes
4. Push to the branch (`git push origin feat/amazing-feature`)
5. Open a Pull Request

---

## 📄 License

[MIT](LICENSE)

---

<p align="center">
  Built with ☕ and curiosity.
</p>
