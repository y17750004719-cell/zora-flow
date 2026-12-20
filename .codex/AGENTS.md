# langchain框架使用指南

关于langchain，langgraph，deepagents相关开发查看官方llm.txt 作为索引 看对应网址文档 获取最佳实践，https://docs.langchain.com/llms.txt

对于其他框架包括nextjs,excalidraw等不理解或者不熟悉的地方 一定要 先去看文档或者源码再开始！ 确保先获取信息上下文再开干，不然容易导致返工。

# 真实网站登录态与可见浏览器操作规范

对于 Lovart 这类带登录态、Cloudflare/验证码、且需要用户肉眼可见操作的网站，不要误以为 `agent-browser --headed` 一定会弹出用户桌面可见窗口。它常常只是 agent 自己的浏览器会话，用户未必看得到，也不适合让用户手动登录。

遇到这类网站，优先使用用户桌面可见的真实 Chrome，并按下面顺序执行：

1. 先用 AppleScript 直接把目标网址打开到用户当前可见的 `Google Chrome`：
   `osascript` 控制 Chrome 新开 tab 或窗口，确保用户真的能看到页面。
2. 如果后续需要抓请求、监听画布变化、研究交互链路，不要继续依赖普通可见会话，改为启动带远程调试端口的独立 Chrome：
   `"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --remote-debugging-port=9222 --user-data-dir=/tmp/chrome-debug-profile --new-window "<url>"`
3. 让用户在这个真实 Chrome 窗口里手动完成登录。
4. 登录完成后，再让 agent 通过 CDP 或 `agent-browser state save/load` 接管会话。
5. 如果历史记忆里提到某个 state 文件，例如 `/tmp/lovart-auth.json`，必须先检查文件是否真实存在；不存在就不要假设“第一种方式还能直接用”。

结论：凡是“需要用户看到窗口并手动登录”的任务，默认先用真实 Chrome；凡是“需要自动研究请求/DOM/画布变化”的任务，再切到带调试端口的真实 Chrome 会话，不要直接拿 `agent-browser --headed` 冒充用户可见浏览器。

# Zora Flow 开发规范

## 1. 核心要求

- **生产质量优先**：代码旨在为高效生产和高质量要求而不是MVP搭建DEMO完成，完成功能要考虑产品特性和整体交互，阅读以及撰写时思维需要有大局观，以第一性原理直击痛点。
- **日志与注释**：在相关代码加入对应日志便于后续线上或本地排查，以及TODO或相关备注 为后续他人接手提供更好的桥梁。赠人玫瑰手留余香。
- **先查文档再动手**：对于任何框架（langchain, nextjs, excalidraw等）不理解或者不熟悉的地方，一定要先去看文档或者源码再开始！确保先获取信息上下文再开干，不然容易导致返工。
- **参考成熟实现**：在进行大型修改或新增功能前，先通过 GitHub 搜索成熟案例和可复用代码。本项目主要参考以下画布类项目的实现：
  - **minimax design** - 设计工具参考
  - **Toonflow-app** - https://github.com/HBAI-Ltd/Toonflow-app
  - **Loomic** - https://github.com/fancyboi999/Loomic
  - **infinite-canvas** - https://github.com/basketikun/infinite-canvas
  
  使用 GitHub 搜索关键词（如 "excalidraw canvas", "tiptap editor integration", "canvas element management"）找到相关实现，优先复用经过验证的代码模式，避免重复造轮子。

---

## 2. 代码组织与架构原则

基于大型项目最佳实践，我们遵循以下核心原则：

### 2.1 单一职责原则（Single Responsibility Principle）

每个组件、函数、类或模块应该只有**一个职责**和**一个修改理由**。

**❌ 反例**：一个组件同时处理数据获取、表单验证、UI 渲染和路由跳转  
**✅ 正例**：拆分为 `DataFetcher` + `FormValidator` + `UserProfile` + `useNavigation` hook

### 2.2 关注点分离（Separation of Concerns）

按**功能**分组代码，而不是按文件类型。

**❌ 反例**：
```
/components/Button.tsx
/components/Input.tsx
/components/ChatInput.tsx
/components/SkillPicker.tsx
```

**✅ 正例**：
```
/components/chat/
  - chat-input.tsx
  - message-list.tsx
  - mention-picker.tsx
/components/skills/
  - skill-command-picker.tsx
  - skill-card.tsx
```

### 2.3 避免巨型文件

文件过大是技术债务的信号，需要及时拆分。

**拆分阈值**：
- React 组件：**300-400 行**
- 工具函数：**200 行**
- API 路由：**150 行**

**拆分信号**：
1. 单个文件处理多个独立关注点
2. 有可复用的子逻辑
3. 性能优化需要独立 `memo`
4. 修改一处需要理解无关的其他逻辑

**实践案例**（本次 skill 功能）：
```typescript
// ❌ 将 Skill Picker 嵌入 ChatSidebar（600+ 行）
// ✅ 拆分为 SkillCommandPicker（84 行）独立组件

// 好处：
// - 独立测试
// - 独立修改
// - 未来可复用（如移动端、浏览器插件）
```

### 2.4 模块化设计

清晰的边界和依赖管理。

**原则**：
- 低耦合：模块之间通过接口交互，不直接访问内部实现
- 高内聚：相关功能放在同一个模块内
- 单向依赖：避免循环依赖

**Monorepo 包组织**：
```
apps/
  web/          # Next.js 前端
  server/       # Express 后端
packages/
  shared/       # 共享类型和合约（MessageMention, SkillContract 等）
```

**依赖规则**：
- `apps/web` 可以引用 `packages/shared`
- `apps/server` 可以引用 `packages/shared`
- ❌ `packages/shared` 不能引用 `apps/*`
- ❌ 避免 `apps/web` 引用 `apps/server`

---

## 3. 文件拆分实战指南

### 3.1 组件拆分原则

**何时拆分**：
1. **单一组件超过 300-400 行**
2. **组件处理多个独立职责**
   - 例：同时管理表单状态 + WebSocket 连接 + 动画
3. **有明确的可复用逻辑**
   - 例：`useDebounce`, `useIntersectionObserver`
4. **性能优化需要**
   - 例：列表项需要 `React.memo` 避免父组件导致的重渲染

**何时不拆分**：
- 组件只有 50-100 行且逻辑紧密相关
- 拆分后需要传递 5+ 个 props 才能工作
- 拆分的子组件没有任何复用可能性

### 3.2 拆分步骤

以本次 `ChatSidebar` 为例：

**Step 1：识别独立关注点**
```typescript
// ChatSidebar 的职责：
// 1. 聊天消息列表渲染 ✅ 核心职责
// 2. @ mention picker ✅ 已拆分为 MessageMentionPicker
// 3. / skill picker ✅ 新拆分为 SkillCommandPicker
// 4. 输入框管理 ✅ 已拆分为 ChatInput
```

**Step 2：创建新文件**
```bash
# 在同目录下创建
apps/web/src/components/skill-command-picker.tsx
```

**Step 3：定义清晰的接口**
```typescript
interface SkillCommandPickerProps {
  query: string                    // 搜索关键词
  skills: SkillMentionItem[]       // 数据源
  onSelect: (skill: SkillMentionItem) => void  // 选择回调
  onClose: () => void              // 关闭回调
}
```

**Step 4：迁移逻辑**
- 移动相关的状态管理（过滤逻辑）
- 移动相关的事件处理（键盘交互）
- 移动相关的 UI 渲染

**Step 5：验证**
- 类型检查通过
- 功能测试正常
- 没有引入新的依赖

### 3.3 组件命名规范

- **PascalCase**：所有 React 组件
- **kebab-case**：文件名（`skill-command-picker.tsx`）
- **描述性名称**：能从名字看出组件用途

**示例**：
```
✅ SkillCommandPicker      # 清晰
✅ MessageMentionPicker    # 清晰
❌ Picker                  # 太泛
❌ SkillComp               # 缩写不清晰
```

---

## 4. Git 提交规范（Conventional Commits）

我们采用 [Conventional Commits](https://www.conventionalcommits.org/) 标准，便于生成 Changelog 和语义化版本管理。

### 4.1 提交格式

```
<type>(<scope>): <subject>

<body>

<footer>
```

### 4.2 Type 类型

| Type | 说明 | 示例 |
|------|------|------|
| `feat` | 新功能 | `feat(web): add slash command trigger for skills` |
| `fix` | 修复 bug | `fix(server): resolve canvas image upload failure` |
| `refactor` | 重构（不改功能） | `refactor(web): extract SkillPicker component` |
| `docs` | 文档修改 | `docs: update CLAUDE.md with code organization rules` |
| `style` | 代码格式 | `style(web): fix indentation in chat-input.tsx` |
| `test` | 测试相关 | `test(server): add unit tests for skill loading` |
| `chore` | 构建/工具/依赖 | `chore: upgrade next to 14.2.0` |
| `perf` | 性能优化 | `perf(web): memoize skill filter logic` |

### 4.3 Scope 范围

| Scope | 说明 |
|-------|------|
| `web` | 前端修改（`apps/web`） |
| `server` | 后端修改（`apps/server`） |
| `shared` | 共享包（`packages/shared`） |
| `canvas` | Canvas 功能 |
| `agent` | Agent 相关 |
| `chat` | 聊天功能 |
| `skills` | Skills 系统 |

### 4.4 Subject 主题行

- **长度**：≤ 50 字符
- **语气**：使用祈使句（"add" 而非 "added" 或 "adds"）
- **首字母**：小写
- **结尾**：不加句号

**示例**：
```bash
✅ feat(web): add slash command trigger for skills
✅ fix(server): resolve null pointer in skill loader
❌ feat(web): Added slash command trigger for skills.  # 时态错误 + 有句号
❌ fix: bug fixed  # 不描述性
```

### 4.5 Body 正文

解释 **what changed** 和 **why changed**，而不是 how。

**示例**：
```
feat(web): add slash command trigger for skills

Previously, skills were triggered using @ mentions, which mixed
resources (canvas images, brand kit) and commands (skills) in the
same picker.

This commit separates the two:
- @ mentions → resources only
- / commands → skills only

This improves UX by providing clearer semantic distinction.
```

### 4.6 Footer 页脚

- **Breaking Changes**：标记不兼容的修改
- **Issue 关联**：链接相关 issue

**示例**：
```
BREAKING CHANGE: skills are no longer triggered with @

Closes #123
```

### 4.7 完整示例

```
feat(web): add slash command trigger for skills

- Create SkillCommandPicker component (84 lines)
- Update ChatInput to detect / at line start
- Modify ChatSidebar to separate @ mentions from / commands
- Remove image models and skills from @ mention picker

Skills now display with / prefix while maintaining the same SK icon style.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

---

## 5. Pull Request 规范

基于 [GitHub 最佳实践](https://github.blog/developer-skills/github/how-to-review-code-effectively-a-github-staff-engineers-philosophy/)，我们遵循以下 PR 流程。

### 5.1 PR 大小原则

**目标**：< 50 行修改（单一功能）

**为什么**：
- 审查速度快（< 30 分钟）
- 减少理解成本
- 降低引入 bug 的风险
- 更容易回滚

**如果超过 50 行**：
- 拆分为多个 PR（每个 PR 一个独立功能）
- 重构单独 PR（不混合功能和重构）

### 5.2 PR 标题

与 commit message 格式一致：

```
<type>(<scope>): <subject>
```

**示例**：
```
feat(web): add slash command trigger for skills
fix(server): resolve canvas image upload failure
refactor(web): extract SkillPicker component
```

### 5.3 PR 描述模板

```markdown
## 修改内容
简述这个 PR 做了什么

## 为什么修改
说明修改的动机和背景

## 测试
- [ ] 本地运行通过
- [ ] 类型检查通过
- [ ] 手动测试通过

## 截图（如有 UI 改动）
[粘贴截图]

## 相关 Issue
Closes #123
```

### 5.4 拆分策略

**大功能分阶段提交**：

```
Phase 1: refactor(web): extract existing mention picker logic
Phase 2: feat(web): add SkillCommandPicker component
Phase 3: feat(web): integrate slash command in ChatInput
Phase 4: fix(web): handle edge cases for slash command
```

**重构与功能分离**：
```
PR #1: refactor(web): extract ChatInput component (no behavior change)
PR #2: feat(web): add slash command to ChatInput
```

---

## 6. 代码审查检查清单

基于 [Atlassian Code Review 指南](https://www.atlassian.com/agile/software-development/code-reviews)。

### 6.1 功能性
- [ ] 代码实现了需求
- [ ] 边界条件处理正确（空数组、null、undefined）
- [ ] 错误处理完整（try-catch、error boundary）
- [ ] 没有引入新的 bug

### 6.2 可维护性
- [ ] 命名清晰（变量、函数、组件）
- [ ] 添加了必要的注释（复杂逻辑、业务规则）
- [ ] 添加了 TODO（如有待办事项）
- [ ] 没有重复代码（DRY 原则）
- [ ] 代码结构清晰，易于理解

### 6.3 性能
- [ ] 没有不必要的重渲染（使用 React.memo、useMemo、useCallback）
- [ ] 大数据操作有优化（分页、虚拟滚动）
- [ ] 没有阻塞主线程的操作

### 6.4 类型安全
- [ ] TypeScript 类型检查通过
- [ ] 没有使用 `any`（除非有充分理由）
- [ ] 接口定义完整

### 6.5 测试
- [ ] 关键逻辑有测试覆盖
- [ ] 手动测试通过
- [ ] 边界条件测试通过

### 6.6 安全性
- [ ] 没有硬编码的敏感信息（API key、密码）
- [ ] 用户输入有验证和清理
- [ ] SQL/NoSQL 查询有防注入措施

---

## 7. 框架使用指南

### 7.1 langchain / langgraph / deepagents

关于 langchain，langgraph，deepagents 相关开发查看官方 llm.txt 作为索引，查阅对应网址文档获取最佳实践：

https://docs.langchain.com/llms.txt

**注意事项**：
- Agent 工具开发需要完整的类型定义
- System prompt 注入逻辑在 `apps/server/src/agent/deep-agent.ts`
- Workspace skills 加载在 `apps/server/src/agent/workspace-skills.ts`

### 7.2 Next.js

**客户端/服务端组件**：
- 明确标记 `'use client'`（使用 hooks、浏览器 API、交互事件）
- 服务端组件避免使用 hooks
- 数据获取优先使用服务端组件

**路由**：
- App Router（`app/` 目录）
- 动态路由：`[id]`
- 路由组：`(group)`

### 7.3 React

**组件设计**：
- 函数组件 + Hooks
- Props 解构并定义类型
- 使用 `React.memo` 优化性能（仅在必要时）

**状态管理**：
- 本地状态：`useState`
- 副作用：`useEffect`
- 复杂状态：`useReducer`
- 全局状态：Context API 或 Zustand

**性能优化**：
- 列表渲染加 `key`
- 避免在 render 中创建新函数/对象
- 使用 `useCallback` 和 `useMemo`

### 7.4 Excalidraw

参考官方文档和源码：
https://github.com/excalidraw/excalidraw

**Canvas 功能开发**：
- 新增元素类型需要更新 `CanvasElement` 联合类型
- 同步修改序列化/反序列化逻辑
- 元素存储在 `apps/server/src/features/canvas/`

---

## 8. 项目特定规则

### 8.1 Canvas 功能

**新增元素类型流程**：
1. 在 `packages/shared/src/contracts.ts` 更新 `CanvasElement` 类型
2. 在 `apps/server/src/features/canvas/` 添加插入逻辑
3. 在 `apps/web/src/app/canvas/` 添加渲染逻辑
4. 更新序列化逻辑

### 8.2 Agent 工具开发

**新增 Tool 流程**：
1. 在 `apps/server/src/agent/tools/` 创建工具文件
2. 定义工具的 schema 和 handler
3. 在 `apps/server/src/agent/tools/index.ts` 注册
4. 添加类型定义到 `packages/shared`

### 8.3 Skills 系统

**Mention 类型**：
- `@` → Canvas Images + Brand Kit（资源引用）
- `/` → Skills（命令/工具）

**Skill 数据流**：
```
前端选择 → MessageMention → 后端接收 → Agent system prompt 注入 → Agent 执行
```

---

## 9. 参考资源

### 代码组织
- [AlgoCademy - Project Structure Guide](https://algocademy.com/blog/the-ultimate-guide-to-structuring-and-organizing-code-projects-for-maximum-efficiency/)
- [React & Nest.js Best Practices](https://medium.com/@itsspss/large-scale-react-zustand-nest-js-project-structure-and-best-practices-93397fb473f4)
- [Iterators - Project Folder Organization](https://www.iteratorshq.com/blog/a-comprehensive-guide-on-project-folder-organization/)

### Monorepo
- [FreeCodeCamp - Scalable Design System in Monorepo](https://www.freecodecamp.org/news/how-to-build-a-scalable-design-system-in-a-monorepo)
- [Turborepo Performance Guide](https://dev.to/wafa_bergaoui/how-turborepo-makes-large-javascript-projects-fast-1p22)
- [Robin Wieruch - JavaScript Monorepos](https://www.robinwieruch.de/javascript-monorepos/)

### Git & Pull Requests
- [Conventional Commits](https://www.conventionalcommits.org/)
- [GitHub - Effective Code Review](https://github.blog/developer-skills/github/how-to-review-code-effectively-a-github-staff-engineers-philosophy/)
- [Graphite - Pull Request Guidelines](https://graphite.com/blog/pull-request-guidelines)
- [Deploy HQ - Pull Request Best Practices](https://www.deployhq.com/blog/the-perfect-pull-request-best-practices-for-collaborative-development)

### React 组件设计
- [Medium - React Component Size](https://medium.com/@halitderyaa/how-small-should-your-react-components-be-small-enough-to-breathe-big-enough-to-matter-d2d3f7e2d85e)
- [SitePoint - Large React Applications](https://www.sitepoint.com/organize-large-react-application/)
- [Robin Wieruch - React Folder Structure](https://www.robinwieruch.de/react-folder-structure/)

### 代码审查
- [Atlassian - Code Reviews](https://www.atlassian.com/agile/software-development/code-reviews)
- [Codacy - Pull Request Best Practices](https://blog.codacy.com/pull-request-best-practices)
- [Dev.to - Code Reviews in Large Teams](https://dev.to/rchugunov/practical-tips-for-code-reviews-in-large-teams-25nb)
