import { expect, it } from "vitest";
import { createCodexEventMapper } from "../../../../apps/server/src/agent/runners/codex/event-mapper.js";
import { CodexRateLimits } from "../../../../apps/server/src/agent/runners/codex/rate-limits.js";

it("retains web action details and settles failed searches", () => {
  const map = createCodexEventMapper("run", new CodexRateLimits());
  const item = {
    id: "web",
    type: "webSearch",
    query: "first",
    action: { type: "search", queries: ["first", "second"] },
  };
  expect(map("item/started", { item })).toMatchObject({
    type: "tool.started",
    input: { query: "first", source: "Codex" },
  });
  expect(
    map("item/completed", {
      item: {
        ...item,
        action: { type: "openPage", url: "https://example.com" },
        results: [{ title: "Example", url: "https://example.com" }],
      },
    }),
  ).toMatchObject({
    type: "tool.completed",
    input: { actionType: "open_page", domain: "example.com" },
    output: { results: [{ title: "Example" }] },
  });
  map("item/started", { item });
  expect(
    map("turn/completed", {
      turn: {
        status: "failed",
        error: {
          codexErrorInfo: "badRequest",
          message: "web_search not supported",
        },
      },
    }),
  ).toMatchObject({
    type: "run.failed",
    error: { message: expect.stringContaining("不支持原生联网搜索") },
  });
  expect(map.settleFailedWebSearches("不支持原生联网搜索")).toMatchObject([
    {
      input: { query: "first" },
      output: { errorCode: "web_search_unsupported" },
    },
  ]);
});

it("maps text, context, native tools and terminal errors", () => {
  const map = createCodexEventMapper("run", new CodexRateLimits());
  for (const method of [
    "item/reasoning/summaryTextDelta",
    "item/reasoning/textDelta",
  ]) {
    expect(
      map(method, { itemId: "reasoning", delta: "thinking" }),
    ).toMatchObject({ type: "thinking.delta", delta: "thinking" });
  }
  expect(
    map("item/agentMessage/delta", { itemId: "message", delta: "answer" }),
  ).toMatchObject({ type: "message.delta" });
  expect(
    map("item/completed", {
      item: { id: "mcp", type: "mcpToolCall", server: "zora_canvas" },
    }),
  ).toBeUndefined();
  expect(
    map("item/started", { item: { id: "local", type: "commandExecution" } }),
  ).toMatchObject({ type: "tool.started", toolName: "bash" });
  const last = { inputTokens: 10, outputTokens: 5, totalTokens: 15 };
  const total = { inputTokens: 20, outputTokens: 10, totalTokens: 30 };
  expect(
    map("thread/tokenUsage/updated", {
      tokenUsage: { last, total, modelContextWindow: 100 },
    }),
  ).toMatchObject({
    type: "context.updated",
    status: {
      tokens: 15,
      capacity: 100,
      capacitySource: "sdk",
      source: "provider-based",
      lastProviderUsage: last,
      cumulativeUsage: total,
    },
  });
  for (const info of [
    "usageLimitExceeded",
    "rateLimitExceeded",
    "sessionBudgetExceeded",
    "apiKeySpendLimitExceeded",
    "serverOverloaded",
  ]) {
    expect(
      map("turn/completed", {
        turn: { status: "failed", error: { codexErrorInfo: info } },
      }),
    ).toMatchObject({
      type: "run.failed",
      error: {
        code:
          info === "serverOverloaded"
            ? "agent_runner_overloaded"
            : "agent_runner_rate_limited",
      },
    });
  }
});

it("reports only sanitized and bounded native tool details in workspace mode", () => {
  const map = createCodexEventMapper(
    "run",
    new CodexRateLimits(),
    undefined,
    true,
  );
  const item = {
    id: "tool",
    type: "commandExecution",
    command: `echo --token private-value ${"x".repeat(600)}`,
    exitCode: 1,
    aggregatedOutput: "private stdout",
  };
  const started = map("item/started", { item });
  expect(started).toMatchObject({
    type: "tool.started",
    input: { command: expect.stringContaining("[已隐藏]") },
  });
  expect(JSON.stringify(started)).not.toContain("private-value");
  const completed = map("item/completed", { item });
  expect(completed).toMatchObject({
    type: "tool.completed",
    output: { exitCode: 1 },
  });
  expect(JSON.stringify(completed)).not.toContain("private stdout");
  expect(JSON.stringify(completed)).not.toContain("x".repeat(501));
  expect(
    map("item/completed", {
      item: {
        id: "change",
        type: "fileChange",
        changes: [
          { path: "notes.md", diff: "private diff" },
          { path: "/Users/example/private.txt" },
        ],
      },
    }),
  ).toMatchObject({ output: { files: ["notes.md", "[已隐藏]"] } });
});

it("recognizes failed Canvas calls under the selected MCP server name", () => {
  const map = createCodexEventMapper(
    "run",
    new CodexRateLimits(),
    undefined,
    false,
    "zora_canvas_3",
  );
  const item = {
    id: "call",
    type: "mcpToolCall",
    server: "zora_canvas_3",
    tool: "list_images",
    status: "failed",
  };
  expect(map("item/completed", { item })).toMatchObject({
    type: "tool.completed",
    toolCallId: "call",
    toolName: "list_images",
  });
  expect(
    map("item/completed", { item: { ...item, server: "zora_canvas" } }),
  ).toMatchObject({ toolName: "mcp_tool" });
});

it("maps search, external MCP, image names and compaction", () => {
  const map = createCodexEventMapper("run", new CodexRateLimits());
  expect(
    map("item/started", { item: { id: "1", type: "webSearch", query: "art" } }),
  ).toMatchObject({ toolName: "web_search", input: { query: "art" } });
  expect(
    map("item/started", {
      item: { id: "2", type: "mcpToolCall", server: "other", tool: "lookup" },
    }),
  ).toMatchObject({ toolName: "mcp_tool" });
  expect(
    map("item/started", {
      item: { id: "3", type: "imageView", path: "/Users/me/picture.png" },
    }),
  ).toMatchObject({ input: { path: "picture.png" } });
  expect(map("thread/compacted", {})).toMatchObject({
    type: "context.compacted",
  });
});

it("retains plan deltas and the updated steps", () => {
  const map = createCodexEventMapper("run", new CodexRateLimits());
  map("item/plan/delta", { itemId: "plan", delta: "first " });
  expect(
    map("item/plan/delta", { itemId: "plan", delta: "step" }),
  ).toMatchObject({
    toolName: "step_progress",
    input: { explanation: "first step" },
  });
  expect(
    map("turn/plan/updated", {
      plan: [{ step: "检查画布", status: "pending" }],
    }),
  ).toMatchObject({
    toolName: "step_progress",
    output: { steps: [{ content: "检查画布", status: "pending" }] },
  });
});
