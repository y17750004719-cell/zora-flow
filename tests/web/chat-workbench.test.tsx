// @vitest-environment jsdom
import { createTestWebSocket } from "./helpers/mock-ws";

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ChatSidebar } from "@/components/chat-sidebar";
import type { StreamEvent } from "@zora/shared";

import { ToastProvider } from "@/components/toast";
import type { WebSocketHandle } from "@/hooks/use-websocket";

const mocks = vi.hoisted(() => ({
  fetchMessages: vi.fn(),
  fetchSessions: vi.fn(),
  fetchModels: vi.fn(),
  fetchImageModels: vi.fn(),
  saveMessage: vi.fn(),
  updateSessionTitle: vi.fn(),
}));

vi.mock("@/lib/server-api", () => ({
  listSessionPendingQuestionsHttp: vi.fn().mockResolvedValue([]),
  fetchSessionStats: vi.fn().mockRejectedValue(new Error("No statistics")),
  fetchMessages: mocks.fetchMessages,
  fetchSessions: mocks.fetchSessions,
  fetchModels: mocks.fetchModels,
  saveMessage: mocks.saveMessage,
  updateSessionTitle: mocks.updateSessionTitle,
  fetchBrandKit: vi.fn().mockResolvedValue({ brandKit: null }),
  fetchImageModels: vi.fn().mockResolvedValue({ models: [] }),
  fetchWorkspaceSkills: vi.fn().mockResolvedValue({ skills: [] }),
}));

function createMockWs() {
  let listener: ((event: StreamEvent) => void) | undefined;
  const ws = createTestWebSocket({
    onEvent: vi.fn((callback: (event: StreamEvent) => void) => {
      listener = callback;
      return () => {
        if (listener === callback) listener = undefined;
      };
    }),
  });

  return {
    ws,
    emit(event: StreamEvent) {
      listener?.(event);
    },
  };
}

function renderWorkbench(ws: WebSocketHandle) {
  return render(
    <ToastProvider>
      <ChatSidebar
        accessToken="token_abc"
        canvasId="canvas-1"
        open
        onToggle={() => {}}
        ws={ws}
      />
    </ToastProvider>,
  );
}

describe("ChatWorkbench WebSocket flow", () => {
  beforeEach(() => {
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
      writable: true,
    });
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("min-width: 1024px"),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    mocks.fetchMessages.mockResolvedValue({ messages: [] });
    mocks.fetchSessions.mockResolvedValue({
      sessions: [
        {
          id: "session-real",
          title: "Existing Chat",
          updatedAt: "2026-03-24T00:00:00.000Z",
        },
      ],
    });
    mocks.fetchModels.mockResolvedValue({ models: [] });
    mocks.fetchImageModels.mockResolvedValue({ models: [] });
    mocks.saveMessage.mockResolvedValue(undefined);
    mocks.updateSessionTitle.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("starts a run with the active session and renders streamed assistant text", async () => {
    const { ws, emit } = createMockWs();
    renderWorkbench(ws);

    const input = await screen.findByPlaceholderText(/输入想法/);
    await userEvent.type(input, "hello loom{Enter}");

    await waitFor(() =>
      expect(ws.startRun).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: "session-real",
          conversationId: "canvas-1",
          canvasId: "canvas-1",
          prompt: "hello loom",
        }),
        expect.any(Function),
      ),
    );

    emit({
      type: "message.delta",
      runId: "run_123",
      messageId: "message_123",
      delta: "Hello from Zora",
      timestamp: "2026-03-23T12:00:01.000Z",
    });
    emit({
      type: "run.completed",
      runId: "run_123",
      timestamp: "2026-03-23T12:00:02.000Z",
    });

    expect(await screen.findByText(/Hello from Zora/i)).toBeInTheDocument();
  });

  it("renders a useful fallback when a failed event has an empty error", async () => {
    const { ws, emit } = createMockWs();
    renderWorkbench(ws);

    const input = await screen.findByPlaceholderText(/输入想法/);
    await userEvent.type(input, "trigger failure{Enter}");
    await waitFor(() => expect(ws.startRun).toHaveBeenCalled());

    emit({
      type: "run.failed",
      runId: "run_123",
      error: {},
      timestamp: "2026-03-23T12:00:02.000Z",
    } as StreamEvent);

    expect(
      await screen.findByText("抱歉，处理失败：处理过程中遇到问题，请重试。"),
    ).toBeInTheDocument();
  });
});
