# Zora 本地开发命令

在仓库根目录执行。需要 Node.js 和 pnpm；也可以用 `corepack pnpm` 代替 `pnpm`。

```bash
pnpm dev             # 启动 Web、API 和 Worker
pnpm health          # 检查环境、SQLite 和服务状态
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

macOS 可双击 `start.command`，使用 Ctrl+C 或 `stop.command` 停止；Windows 对应 `start.bat` 和 `stop.bat`。停止服务会保留数据。

备份、恢复和数据库维护必须先停止本项目的所有 API/Worker：

```bash
pnpm backup:data
pnpm verify:sqlite
pnpm restore:data /absolute/path/to/data-backups/2026-11-15T12-00-00-000Z
```

恢复路径替换为实际备份目录。默认备份位于 `data-backups/`，包含密钥、聊天和媒体；不要提交到 Git。详细说明见 [SQLite 存储说明](architecture/sqlite-storage.md)。
