# 解耦实施与验收

本次落实媒体持久化、Agent 媒体适配、Skills 服务、画布纯函数和媒体 URL 配置。数据库 schema、原有媒体路径及 Checkpointer 编码不变，不需要迁移用户现有 SQLite 数据。

## 阶段结果

| 阶段 | 实现及验证 |
| --- | --- |
| 0 基线与边界 | 临时数据库合成基准；原有跨进程并发锁测试；新增写入进程在 durable intent 后被 SIGKILL 的恢复测试；保留共享素材删除保护测试 |
| 1 媒体解耦 | 数据库底层只提供通用提交策略；变化行外置化、按文档增量引用、启动全量修复；来源数据和引用一起提交、失败一起回滚 |
| 2 Agent 媒体适配 | app 装配每次运行的适配器；runtime 移除媒体业务；覆盖图片幂等、pending、视频超时/重试状态、通知、画布失败降级及取消；已有结果下载有限重试 |
| 3 Skills 服务 | 两个 HTTP 入口共用服务；CRUD、slug 去重、导入、安装/开关/卸载；关联文件与自动安装原子提交，失败无半成品 |
| 4 前端纯函数 | 图片候选和选中元素转换迁入 lib；覆盖恢复中的 URL、元数据优先级、删除/未选择/缺失文件和文本元素 |
| 5 URL 配置 | inline-media 不再读 process.env；App、Worker、Agent persistence 和迁移使用注入端口；4001 端口的内联图片和正常上传结果一致，已存绝对 URL 不重写 |

核心测试位置：

- `features/uploads/media-persistence-service.test.ts`：增删引用、晚到素材、回滚、启动修复、URL 注入、强制终止恢复。
- `features/uploads/asset-reference-service.test.ts`、`features/cleanup/trash-service.test.ts`、`features/canvas/canvas-asset-cleanup.integration.test.ts`：原有匹配规则与删除保护。
- `database/file-store.test.ts`：失效锁恢复、事务回滚、独立进程并发写入。
- `agent/media-task-adapter.test.ts`、`generation/utils.test.ts`：媒体适配、取消、超时、重试和降级。
- `features/skills/skill-service.test.ts`、`http/skills-routes.test.ts`、`http/remaining-routes.test.ts`：原子性、权限、slug 并发和 HTTP 契约。
- `database/maintenance/migration.test.ts`、`agent/persistence/index.test.ts`：迁移和检查点兼容。
- `apps/web/test/canvas-transform.test.ts`、`canvas-image-picker.test.tsx`、`canvas-editor.test.tsx`：前端转换和保存/恢复回归。

服务器测试路径相对 `apps/server/src/`，前端路径相对仓库根目录。

## 对计划示例的必要修正

原实现媒体外置化发生在事务提交前，并不在 `recover()` 中。为保留一致性，使用通用 `beforeCommit` 策略注入业务行为；不采用提交后异步同步，也不靠重启补齐正常写入的引用。

Skills 原有文件是 `skill_files` 数据行；使用 SQLite 事务保证原子性。单纯的文件锁并不能让独立的数据库提交和文件写入一起回滚，因此没有照搬计划中的物理文件写法。路由按职责压缩，不为达到示例“100 行”而合并难读代码。

素材去重、引用提取、7 天删除宽限和检查点资源保护复用原模块，没有另建一套规则。低层文件 helper 独立后，UploadService 保留原导出以兼容现有调用方。

可见行为改善：同名技能自动加后缀；非拉丁名称可生成有效 slug；文件或自动安装失败时整组回滚；市场安装无效请求返回 400。其余端点路径和成功响应继续由已有 shared schema 校验。

## 复核命令

```sh
pnpm test
pnpm typecheck
pnpm build
pnpm --filter @zora/server benchmark:media
```

验收结果：`pnpm test` 共 1223 项通过（workspace 35、shared 164、server 654、web 370）；类型检查和生产构建通过。521 个版本管理内及新增的源码/配置文件通过 Biome 检查，差异通过 `git diff --check`。全仓 `pnpm lint` 仍会扫描 `data-backups/` 和 `output/` 中既有的超大或未格式化 JSON，因此未通过；未格式化或改写这些用户数据。基准记录和适用范围见 [性能基线](../performance-baseline.md)，依赖方向见 [调用链](../call-graph.md)。

按原计划暂缓供应商全局注册表改造及画布保存 Hook 大拆分；没有添加功能开关或第二套运行时存储。未调用真实供应商、未迁移或清理用户数据、未做真实模型并发及长期压力测试。本轮不包含提交、推送或 PR。
