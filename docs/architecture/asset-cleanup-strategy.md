# 本地资产清理与回收

本文对应当前 SQLite 和本地文件存储实现。

## 删除与恢复

项目、画布、会话和消息由 `createTrashService()` 统一处理。普通删除先记录 `deleted_at` 和七天后的 `delete_scheduled_at`，将相关记录与媒体备份到 `data/trash/`。宽限期内可以恢复；存在运行中任务时会拒绝删除。永久删除会清理关联记录，并保护其他记录仍引用的资产。

引用由 `asset-reference-service.ts` 同步，覆盖画布、聊天、任务、Agent 运行与记忆、checkpoint 资产和项目缩略图。资产仍有引用时，单独删除会返回 409。

## 自动维护

API 服务启动时执行一次清理，并在本地时间每天 02:00 继续执行。Worker 不负责启动清理任务。

维护扫描本地 `project-assets` 和 `chat-attachments`，同步引用后清除到期的软删除记录。没有引用且创建超过一天的资产会进入七天宽限期，到期后移入回收备份，再按备份期限移除。资源清理使用本地 SQLite 和文件操作，没有 Supabase RPC 或 Storage 依赖。

不要手动删除仍被引用的媒体，也不要将清理计数当作磁盘全部已释放的证明：回收备份会继续占用空间，扫描范围之外的文件不属于此维护入口。

## 手动维护入口

`POST /api/admin/cleanup-storage` 使用同一套清理逻辑。先在根目录 `.env.local` 配置 `ZORA_ADMIN_CLEANUP_TOKEN` 并重启 API；通过 `X-Zora-Admin-Token` 传递令牌，不要写入前端或仓库。

```bash
curl --fail-with-body -X POST http://localhost:3001/api/admin/cleanup-storage \
  -H "X-Zora-Admin-Token: $ZORA_ADMIN_CLEANUP_TOKEN"
```

未配置令牌返回 503，未认证返回 401，令牌缺失或错误返回 403，执行失败返回 500 且不暴露内部错误。成功返回 `success`、`markedForDeletion`、`deleted`、`pending`、`failed` 和 `duration`；`pending` 表示仍在保留期内的部分，维护计数不代表已删除项目数或全部磁盘文件数。

## 代码与验证

- `apps/server/src/features/cleanup/trash-service.ts`：删除、恢复、引用保护、备份与到期清理。
- `apps/server/src/features/cleanup/scheduled-cleanup.ts`、`server.ts`：API 清理调度与停止。
- `apps/server/src/features/uploads/asset-reference-service.ts`：引用同步和七天宽限期。
- `apps/server/src/features/canvas/canvas-file-cleanup.ts`：手动维护适配入口。
- `apps/server/src/http/admin-cleanup.ts`、`admin-cleanup.test.ts`：维护令牌与 HTTP 行为。
- `apps/server/src/features/cleanup/trash-service.test.ts`、`features/canvas/canvas-asset-cleanup.integration.test.ts`：本地媒体、删除恢复、跨记录引用与失败场景。

完整重置开发数据应先停止服务，再按项目清理计划处理 `data/` 和 `data-backups/`。这与日常的引用保护和七天回收机制是不同操作。
