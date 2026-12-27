import "@testing-library/jest-dom/vitest";
import { ChatCanvasActionsProvider } from "@/components/chat/chat-canvas-actions-context";
import { NativeChatMemoryPill } from "@/components/chat/native-chat-memory-pill";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);
const api = vi.hoisted(() => ({
  deleteMemory: vi.fn(async () => ({})),
  moveMemory: vi.fn(async () => ({})),
  restore: vi.fn(async () => ({})),
  soul: vi.fn(async () => ({ content: "当前灵魂" })),
}));
vi.mock("@/lib/bot-api", () => ({ botApi: api }));
it("reconciles a memory receipt and moves it to the current project", async () => {
  const refresh = vi.fn(async () => {});
  const item = {
    id: "mem_12345678",
    scope: "global" as const,
    date: null,
    category: "fact" as const,
    source: "agent" as const,
    content: "喜欢留白",
  };
  const group = {
    items: [item],
    count: 1,
    limit: 40,
    overflow: 0,
    raw: "",
    rawHash: "",
  };
  render(
    <ChatCanvasActionsProvider
      value={{
        sessionId: null,
        toolMessageIds: new Map(),
        canvasId: "canvas",
        botMemoryState: { global: group, topics: [], undoneSnapshotIds: [] },
        onRefreshBotMemory: refresh,
      }}
    >
      <NativeChatMemoryPill
        accessToken="local"
        block={{
          type: "tool",
          toolName: "remember_fact",
          toolCallId: "call",
          status: "completed",
          input: {},
          output: { entryId: item.id, content: item.content },
        }}
      />
    </ChatCanvasActionsProvider>,
  );
  expect(screen.getByText(/已记入全局记忆/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "迁至项目" }));
  await waitFor(() =>
    expect(api.moveMemory).toHaveBeenCalledWith(
      "local",
      item.id,
      "global",
      "project",
      "canvas",
    ),
  );
  await waitFor(() => expect(refresh).toHaveBeenCalled());
});

it("shows a withdrawn receipt when the entry is absent after refresh", () => {
  render(
    <ChatCanvasActionsProvider
      value={{
        sessionId: null,
        toolMessageIds: new Map(),
        canvasId: "canvas",
        botMemoryState: {
          global: {
            items: [],
            count: 0,
            limit: 40,
            overflow: 0,
            raw: "",
            rawHash: "",
          },
          topics: [],
          undoneSnapshotIds: [],
        },
      }}
    >
      <NativeChatMemoryPill
        accessToken="local"
        block={{
          type: "tool",
          toolName: "remember_fact",
          toolCallId: "call",
          status: "completed",
          input: {},
          output: { entryId: "mem_12345678", content: "喜欢留白" },
        }}
      />
    </ChatCanvasActionsProvider>,
  );
  expect(screen.getByText(/已撤回记忆/)).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "撤回" }),
  ).not.toBeInTheDocument();
});

it("withdraws a project memory and reconciles the refreshed state", async () => {
  const refresh = vi.fn(async () => {});
  const item = {
    id: "mem_12345678",
    scope: "project" as const,
    canvasId: "canvas",
    date: null,
    category: "fact" as const,
    source: "agent" as const,
    content: "项目事实",
  };
  const empty = {
    items: [],
    count: 0,
    limit: 40,
    overflow: 0,
    raw: "",
    rawHash: "",
  };
  const { rerender } = render(
    <ChatCanvasActionsProvider
      value={{
        sessionId: null,
        toolMessageIds: new Map(),
        canvasId: "canvas",
        botMemoryState: {
          global: empty,
          project: { ...empty, items: [item], count: 1, canvasId: "canvas" },
          topics: [],
          undoneSnapshotIds: [],
        },
        onRefreshBotMemory: refresh,
      }}
    >
      <NativeChatMemoryPill
        accessToken="local"
        block={{
          type: "tool",
          toolName: "remember_fact",
          toolCallId: "call",
          status: "completed",
          input: {},
          output: { entryId: item.id, content: item.content },
        }}
      />
    </ChatCanvasActionsProvider>,
  );
  expect(screen.getByText(/已记入项目记忆/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "撤回" }));
  await waitFor(() =>
    expect(api.deleteMemory).toHaveBeenCalledWith(
      "local",
      item.id,
      "project",
      "canvas",
    ),
  );
  rerender(
    <ChatCanvasActionsProvider
      value={{
        sessionId: null,
        toolMessageIds: new Map(),
        canvasId: "canvas",
        botMemoryState: {
          global: empty,
          project: { ...empty, canvasId: "canvas" },
          topics: [],
          undoneSnapshotIds: [],
        },
      }}
    >
      <NativeChatMemoryPill
        accessToken="local"
        block={{
          type: "tool",
          toolName: "remember_fact",
          toolCallId: "call",
          status: "completed",
          input: {},
          output: { entryId: item.id, content: item.content },
        }}
      />
    </ChatCanvasActionsProvider>,
  );
  expect(screen.getByText(/已撤回记忆/)).toBeInTheDocument();
});

it("restores a soul snapshot and reflects its undone state", async () => {
  const empty = {
    items: [],
    count: 0,
    limit: 40,
    overflow: 0,
    raw: "",
    rawHash: "",
  };
  const block = {
    type: "tool" as const,
    toolName: "update_soul",
    toolCallId: "soul",
    status: "completed" as const,
    input: {},
    output: { snapshotId: "snapshot", reason: "调整风格" },
  };
  const { rerender } = render(
    <ChatCanvasActionsProvider
      value={{
        sessionId: null,
        toolMessageIds: new Map(),
        botMemoryState: { global: empty, topics: [], undoneSnapshotIds: [] },
      }}
    >
      <NativeChatMemoryPill accessToken="local" block={block} />
    </ChatCanvasActionsProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "查看灵魂" }));
  expect(await screen.findByText("当前灵魂")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "撤回" }));
  await waitFor(() =>
    expect(api.restore).toHaveBeenCalledWith("local", "snapshot"),
  );
  await waitFor(() =>
    expect(screen.queryByText("当前灵魂")).not.toBeInTheDocument(),
  );
  rerender(
    <ChatCanvasActionsProvider
      value={{
        sessionId: null,
        toolMessageIds: new Map(),
        botMemoryState: {
          global: empty,
          topics: [],
          undoneSnapshotIds: ["snapshot"],
        },
      }}
    >
      <NativeChatMemoryPill accessToken="local" block={block} />
    </ChatCanvasActionsProvider>,
  );
  expect(screen.getByText(/已撤回灵魂更新/)).toBeInTheDocument();
});

it("uses the requested project scope before memory loads", () => {
  render(
    <NativeChatMemoryPill
      block={{
        type: "tool",
        toolName: "remember_fact",
        toolCallId: "call",
        status: "completed",
        input: { scope: "project" },
        output: { content: "偏好" },
      }}
    />,
  );
  expect(screen.getByText(/已记入项目记忆/)).toBeInTheDocument();
});
