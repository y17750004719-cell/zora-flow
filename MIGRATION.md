# Provider 配置迁移

余额查询接口 `/api/provider/balance` 和 Credits UI 已移除。旧的
`LOOMIC_CHANGE2PRO_BALANCE_URL` 不再读取，可以从环境配置中删除。

## 使用设置页

1. 打开 Settings → Providers，点击 Add provider 或 Add connection。
2. 填写 Provider ID、Connection ID、协议、能力、Base URL 和 API key。
3. 保存连接。模型可以暂时留空，保存后再点击 Fetch Models。
4. 选择模型并导入。导入会替换该连接的模型列表。

支持的连接协议为 `responses`、`openai-image` 和 `gemini`。只有已启用、
具有 API key 且模型列表非空的连接会参与运行。Connection ID 创建后不可修改。

## 已有环境配置

服务器首次启动且运行时配置文件不存在时，会导入已有的
`ZORA_PROVIDER_CHANGE2PRO_*` 连接配置。例如：

```dotenv
ZORA_PROVIDER_IDS=change2pro
ZORA_PROVIDER_CHANGE2PRO_ENABLED=true
ZORA_PROVIDER_CHANGE2PRO_BASE_URL=https://api.change2pro.com
ZORA_PROVIDER_CHANGE2PRO_CHAT_RESPONSES_PROTOCOL=responses
ZORA_PROVIDER_CHANGE2PRO_CHAT_RESPONSES_BASE_URL=https://api.change2pro.com/v1
ZORA_PROVIDER_CHANGE2PRO_CHAT_RESPONSES_API_KEY=replace-with-your-key
ZORA_PROVIDER_CHANGE2PRO_CHAT_RESPONSES_MODELS=replace-with-your-model-id
```

其他现有连接字段见 `.env.example`。通用的
`PROVIDER_<provider>_CONNECTION_<connection>_*` 格式不受支持；新增任意
provider 请使用设置页。运行时文件创建后，修改这些初始化环境变量不会覆盖
已保存的连接。

## 文件、备份与回滚

- 连接保存在 `<ZORA_DATA_ROOT>/provider_connections.json`（默认仓库内 `data/`），其中不含密钥。
- 密钥以明文保存在同目录 `.env` 中，权限为 `0600`；这不是加密存储。
- API 只返回脱敏预览。编辑时留空保留原密钥，Clear API key 后保存会清除密钥。
- Server 与 Worker 必须以同一账号访问同一份配置。Server 保存后立即刷新，
  Worker 在收到下一批任务时重新加载。
- 部署前停服并备份这两个文件及原环境配置；恢复时同样停服并成对恢复文件。
  代码回滚不会自动还原运行时配置，旧版本仍需其原有环境变量。

此次变更没有数据库 schema 迁移。部署后检查设置页、模型发现和实际生成请求。
