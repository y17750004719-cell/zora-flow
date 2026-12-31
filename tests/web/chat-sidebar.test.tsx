// @vitest-environment jsdom
import { createTestWebSocket } from "./helpers/mock-ws";

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CanvasImageItem } from "@/components/canvas-image-picker";
import { ChatSidebar } from "@/components/chat-sidebar";
import type { CanvasSelectedElement } from "@/lib/canvas-transform";
import type {
  BackgroundJob,
  ImageArtifact,
  ModelInfo,
  StreamEvent,
} from "@zora/shared";

import { ToastProvider } from "@/components/toast";
import { useChatSessions } from "@/hooks/use-chat-sessions";
import {
  INITIAL_AGENT_MODEL_KEY,
  INITIAL_ATTACHMENTS_KEY,
  INITIAL_IMAGE_GENERATION_PREFERENCE_KEY,
  INITIAL_VIDEO_GENERATION_PREFERENCE_KEY,
} from "@/hooks/use-create-project";
import type { WebSocketHandle } from "@/hooks/use-websocket";

const {
  createSessionMock,
  deleteSessionMock,
  fetchMessagesMock,
  fetchSessionsMock,
  fetchModelsMock,
  fetchImageModelsMock,
  fetchVideoModelsMock,
  fetchBrandKitMock,
  fetchWorkspaceSkillsMock,
  saveMessageMock,
  updateSessionTitleMock,
  uploadFileMock,
  fetchJobMock,
} = vi.hoisted(() => ({
  createSessionMock: vi.fn(),
  deleteSessionMock: vi.fn(),
  fetchMessagesMock: vi.fn(),
  fetchSessionsMock: vi.fn(),
  fetchModelsMock: vi.fn(),
  fetchImageModelsMock: vi.fn(),
  fetchVideoModelsMock: vi.fn(async () => ({
    models: [] as Array<{ id: string }>,
  })),
  fetchBrandKitMock: vi.fn(),
  fetchWorkspaceSkillsMock: vi.fn(),
  saveMessageMock: vi.fn(),
  updateSessionTitleMock: vi.fn(),
  uploadFileMock: vi.fn(),
  fetchJobMock: vi.fn(),
}));

vi.mock("@/lib/server-api", () => ({
  listPendingQuestionsHttp: vi.fn(async () => []),
  listSessionPendingQuestionsHttp: vi.fn(async () => []),
  createSession: createSessionMock,
  deleteSession: deleteSessionMock,
  fetchMessages: fetchMessagesMock,
  fetchSessions: fetchSessionsMock,
  fetchSessionStats: vi.fn(async () => undefined),
  fetchModels: fetchModelsMock,
  fetchImageModels: fetchImageModelsMock,
  fetchVideoModels: fetchVideoModelsMock,
  fetchBrandKit: fetchBrandKitMock,
  fetchWorkspaceSkills: fetchWorkspaceSkillsMock,
  saveMessage: saveMessageMock,
  updateSessionTitle: updateSessionTitleMock,
  uploadFile: uploadFileMock,
  fetchJob: fetchJobMock,
  getAssetUrl: vi.fn(),
}));

const canvasImages: CanvasImageItem[] = [
  {
    kind: "canvas-image",
    id: "canvas-logo",
    assetId: "canvas-logo",
    name: "Canvas logo",
    url: "https://example.test/logo.webp",
    thumbnailUrl: "https://example.test/logo-thumb.webp",
    mimeType: "image/webp",
  },
  {
    kind: "canvas-image",
    id: "canvas-hero",
    assetId: "canvas-hero",
    name: "Canvas hero",
    url: "https://example.test/hero.jpg",
    thumbnailUrl: "https://example.test/hero.jpg",
    mimeType: "image/jpeg",
  },
];

function canvasSelection(...ids: string[]): CanvasSelectedElement[] {
  return ids.map((id) => ({
    id,
    type: "image",
    fileId: `file-${id}`,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
  }));
}

async function typeAtEnd(input: HTMLElement, text: string) {
  input.focus();
  const range = document.createRange();
  range.selectNodeContents(input);
  range.collapse(false);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(range);
  fireEvent(document, new Event("selectionchange"));
  await userEvent.type(input, text, { skipClick: true });
}

function attachmentCards() {
  const list = screen.queryByRole("list", { name: "图片附件" });
  return list ? within(list).getAllByRole("listitem") : [];
}

function attachmentCard(name: string) {
  return (
    attachmentCards().find((item) =>
      within(item).queryByRole("button", { name: `预览 ${name}` }),
    ) ?? null
  );
}

describe("ChatSidebar", () => {
  let mockWs: WebSocketHandle;
  function renderHomepagePrompt(initialPrompt: string) {
    return render(
      <ToastProvider>
        <ChatSidebar
          accessToken="token"
          canvasId="canvas-1"
          initialPrompt={initialPrompt}
          open
          onToggle={() => {}}
          ws={mockWs}
        />
      </ToastProvider>,
    );
  }

  const jobPolls = new Map<
    ReturnType<typeof setInterval>,
    () => Promise<void>
  >();

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: vi.fn((query: string) => ({
        matches: query.includes("min-width: 1024px"),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    });
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
      writable: true,
    });
    mockWs = createTestWebSocket();
    jobPolls.clear();
    fetchJobMock.mockReset();
    createSessionMock.mockReset();
    createSessionMock.mockResolvedValue({
      session: {
        id: "session-created",
        title: "New Chat",
        updatedAt: "2026-03-24T00:00:00.000Z",
      },
    });
    deleteSessionMock.mockReset();
    fetchMessagesMock.mockReset();
    fetchMessagesMock.mockResolvedValue({ messages: [] });
    fetchSessionsMock.mockReset();
    fetchSessionsMock.mockResolvedValue({
      sessions: [
        {
          id: "session-real",
          title: "Existing Chat",
          updatedAt: "2026-03-24T00:00:00.000Z",
        },
      ],
    });
    saveMessageMock.mockReset();
    saveMessageMock.mockResolvedValue(undefined);
    updateSessionTitleMock.mockReset();
    updateSessionTitleMock.mockResolvedValue(undefined);
    fetchModelsMock.mockReset();
    fetchModelsMock.mockResolvedValue({ models: [] });
    fetchImageModelsMock.mockReset();
    fetchImageModelsMock.mockResolvedValue({ models: [] });
    fetchBrandKitMock.mockReset();
    fetchBrandKitMock.mockResolvedValue({ brandKit: null });
    fetchWorkspaceSkillsMock.mockReset();
    fetchWorkspaceSkillsMock.mockResolvedValue({ skills: [] });
    uploadFileMock.mockReset().mockResolvedValue({
      asset: { id: "upload1" },
      url: "https://example.test/upload.png",
    });
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => "blob:test-upload"),
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      configurable: true,
      value: vi.fn(),
    });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.restoreAllMocks();
    sessionStorage.clear();
    localStorage.clear();
  });

  const effortKey = "zora:agent-thinking-effort";
  const fourLevelModel: ModelInfo = {
    id: "relay/chat:gpt-6.1-sol",
    name: "GPT-6.1 Sol",
    provider: "relay",
    thinking: {
      supported: true,
      mode: "levels",
      efforts: ["default", "off", "low", "medium", "high", "xhigh"],
      defaultEffort: "default",
    },
  };
  const threeLevelModel: ModelInfo = {
    id: "relay/chat:gpt-5.2",
    name: "GPT-5.2",
    provider: "relay",
    thinking: {
      supported: true,
      mode: "levels",
      efforts: ["default", "low", "medium", "high"],
      defaultEffort: "default",
    },
  };
  const nonThinkingModel: ModelInfo = {
    id: "relay/chat:gpt-4.1",
    name: "GPT-4.1",
    provider: "relay",
    thinking: {
      supported: false,
      mode: "none",
      efforts: [],
      defaultEffort: "default",
    },
  };

  function renderThinkingChat(defaultModel: ModelInfo, ...models: ModelInfo[]) {
    fetchModelsMock.mockResolvedValue({
      defaultModel: defaultModel.id,
      models: [defaultModel, ...models],
    });
    render(
      <ToastProvider>
        <ChatSidebar
          accessToken="token"
          canvasId="canvas-1"
          open
          onToggle={() => {}}
          ws={mockWs}
        />
      </ToastProvider>,
    );
  }

  it.each([
    { stored: null, expected: "medium", label: "中" },
    { stored: "default", expected: "medium", label: "中" },
    { stored: "off", expected: "off", label: "关" },
  ])(
    "shows and sends $expected when the model's stored effort is $stored",
    async ({ stored, expected, label }) => {
      if (stored) localStorage.setItem(effortKey, stored);
      const user = userEvent.setup();
      renderThinkingChat(fourLevelModel);
      await user.click(
        await screen.findByRole("button", {
          name: new RegExp(`Zora 内置 · .* · ${label}$`),
        }),
      );
      const popup = within(
        screen.getByRole("dialog", { name: "智能体与模型" }),
      );
      expect(popup.getByRole("slider")).toHaveAttribute(
        "aria-valuetext",
        label,
      );
      await user.keyboard("{Escape}");
      await typeAtEnd(screen.getByRole("textbox"), "test effort");
      await user.click(screen.getByRole("button", { name: "Send message" }));
      await waitFor(() =>
        expect(mockWs.startRun).toHaveBeenCalledWith(
          expect.objectContaining({ thinkingEffort: expected }),
          expect.any(Function),
        ),
      );
    },
  );

  it.each(["medium", "high"] as const)(
    "sends %s after switching to a three-level model",
    async (sentEffort) => {
      localStorage.setItem(effortKey, "xhigh");
      const user = userEvent.setup();
      renderThinkingChat(fourLevelModel, threeLevelModel);
      await screen.findByRole("button", { name: /Zora 内置 · .* · 超高$/ });
      await user.click(screen.getByRole("button", { name: /^Zora 内置 ·/ }));
      await user.click(
        screen.getByRole("button", { name: new RegExp(threeLevelModel.name) }),
      );
      await user.click(
        await screen.findByRole("button", { name: /Zora 内置 · .* · 中$/ }),
      );
      const popup = within(
        screen.getByRole("dialog", { name: "智能体与模型" }),
      );
      const slider = popup.getByRole("slider");
      expect(slider).toHaveAttribute("aria-valuetext", "中");
      expect(localStorage.getItem(effortKey)).toBe("xhigh");
      if (sentEffort === "high") {
        fireEvent.keyDown(slider, { key: "End" });
        expect(localStorage.getItem(effortKey)).toBe("xhigh");
        expect(slider).toHaveAttribute("aria-valuetext", "高");
      }
      await user.keyboard("{Escape}");
      expect(
        screen.getByRole("button", {
          name: new RegExp(
            `Zora 内置 · .* · ${sentEffort === "high" ? "高" : "中"}$`,
          ),
        }),
      ).toBeInTheDocument();
      const input = screen.getByRole("textbox");
      await typeAtEnd(input, "test effort");
      await user.click(screen.getByRole("button", { name: "Send message" }));
      await waitFor(() =>
        expect(mockWs.startRun).toHaveBeenCalledWith(
          expect.objectContaining({
            prompt: "test effort",
            model: threeLevelModel.id,
            thinkingEffort: sentEffort,
          }),
          expect.any(Function),
        ),
      );
    },
  );

  it("hides the effort control and omits the effort after switching to a non-thinking model", async () => {
    localStorage.setItem(effortKey, "xhigh");
    const user = userEvent.setup();
    renderThinkingChat(fourLevelModel, nonThinkingModel);
    await screen.findByRole("button", { name: /Zora 内置 · .* · 超高$/ });
    await user.click(screen.getByRole("button", { name: /^Zora 内置 ·/ }));
    await user.click(
      screen.getByRole("button", { name: new RegExp(nonThinkingModel.name) }),
    );
    await user.click(
      screen.getByRole("button", { name: "Zora 内置 · GPT-4.1" }),
    );
    expect(screen.getByRole("slider")).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");
    await typeAtEnd(screen.getByRole("textbox"), "no effort");
    await user.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(mockWs.startRun).toHaveBeenCalledOnce());
    expect(vi.mocked(mockWs.startRun).mock.calls[0]?.[0]).toMatchObject({
      model: nonThinkingModel.id,
      prompt: "no effort",
    });
    expect(vi.mocked(mockWs.startRun).mock.calls[0]?.[0]).not.toHaveProperty(
      "thinkingEffort",
    );
  });

  it("defaults a toggle model to on and sends off when explicitly selected", async () => {
    const user = userEvent.setup();
    renderThinkingChat({
      ...fourLevelModel,
      thinking: {
        supported: true,
        mode: "toggle",
        efforts: ["default", "off", "on"],
        defaultEffort: "default",
      },
    });
    await user.click(
      await screen.findByRole("button", { name: /Zora 内置 · .* · 开$/ }),
    );
    const popup = within(screen.getByRole("dialog", { name: "智能体与模型" }));
    const slider = popup.getByRole("slider");
    expect(slider).toHaveAttribute("aria-valuetext", "开");
    fireEvent.keyDown(slider, { key: "Home" });
    expect(slider).toHaveAttribute("aria-valuetext", "关");
    await user.keyboard("{Escape}");
    expect(
      screen.getByRole("button", { name: /Zora 内置 · .* · 关$/ }),
    ).toBeVisible();
    await typeAtEnd(screen.getByRole("textbox"), "toggle off");
    await user.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() =>
      expect(mockWs.startRun).toHaveBeenCalledWith(
        expect.objectContaining({ thinkingEffort: "off" }),
        expect.any(Function),
      ),
    );
  });

  const snapshot = {
    version: 1,
    medium: "image",
    preferenceMode: "manual",
    modelSource: "manual_preference",
    model: "fixture-image",
    submission: "queued",
    selected: { aspectRatio: "2:3" },
    effective: { aspectRatio: "2:3" },
    task: { inputImageCount: 0, hasInputVideo: false },
  };

  async function renderTimedOutJobs(
    count = 1,
    onImageGenerated?: (artifact: ImageArtifact) => Promise<void>,
    onAgentBusyChange?: (busy: boolean) => void,
  ) {
    const listeners = new Set<(event: StreamEvent) => void>();
    vi.mocked(mockWs.onEvent).mockImplementation((listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    });
    vi.mocked(mockWs.resumeCanvas).mockImplementation((_canvasId, onAck) => {
      onAck?.({
        type: "command.ack",
        action: "canvas.resume",
        payload: { activeRunId: "run-resumed" },
      });
    });
    render(
      <ToastProvider>
        <ChatSidebar
          accessToken="token"
          canvasId="canvas-1"
          open
          onToggle={() => {}}
          ws={mockWs}
          {...(onImageGenerated ? { onImageGenerated } : {})}
          {...(onAgentBusyChange ? { onAgentBusyChange } : {})}
        />
      </ToastProvider>,
    );
    await waitFor(() => expect(listeners.size).toBe(1));
    const originalSetInterval = globalThis.setInterval;
    const originalClearInterval = globalThis.clearInterval;
    vi.spyOn(globalThis, "setInterval").mockImplementation(
      (handler, delay, ...args) => {
        if (delay !== 5000) return originalSetInterval(handler, delay, ...args);
        const id = originalSetInterval(() => {}, 3_600_000);
        jobPolls.set(id, handler as () => Promise<void>);
        return id;
      },
    );
    vi.spyOn(globalThis, "clearInterval").mockImplementation((id) => {
      jobPolls.delete(id as ReturnType<typeof setInterval>);
      originalClearInterval(id);
    });
    const emit = (event: StreamEvent) => {
      for (const listener of listeners) listener(event);
    };
    await act(async () => {
      for (let n = 1; n <= count; n++) {
        emit({
          type: "tool.started",
          runId: "run-resumed",
          timestamp: new Date().toISOString(),
          toolCallId: `call-${n}`,
          toolName: "generate_image",
          input: { prompt: `image ${n}` },
        });
        emit({
          type: "tool.completed",
          runId: "run-resumed",
          timestamp: new Date().toISOString(),
          toolCallId: `call-${n}`,
          toolName: "generate_image",
          outputSummary: "Job timed out",
          output: {
            generationDetails: snapshot,
            jobId: `job-${n}`,
            jobType: "image_generation",
            error: "Job timed out after 240s",
          },
        });
      }
    });
    return emit;
  }

  function backgroundJob(
    overrides: Partial<BackgroundJob> = {},
  ): BackgroundJob {
    return {
      id: "job-1",
      job_type: "image_generation",
      status: "dead_letter",
      attempt_count: 3,
      max_attempts: 3,
      error_code: "api_error",
      error_message: "Gemini image API error (HTTP 451)",
      ...overrides,
    } as BackgroundJob;
  }

  async function pollJobs() {
    await act(async () => {
      await Promise.all([...jobPolls.values()].map((poll) => poll()));
    });
  }

  it("replaces completed timeout cards with resumed progress and the final upstream failure", async () => {
    const onAgentBusyChange = vi.fn();
    fetchJobMock
      .mockResolvedValueOnce({
        job: backgroundJob({ status: "running", attempt_count: 2 }),
      })
      .mockResolvedValue({ job: backgroundJob() });
    const emit = await renderTimedOutJobs(1, undefined, onAgentBusyChange);
    expect(onAgentBusyChange.mock.calls).toEqual([[false], [true]]);
    expect(screen.getByText("Job timed out after 240s")).toBeVisible();
    await pollJobs();
    expect(
      screen.getByText("后台任务已恢复，正在继续同步结果..."),
    ).toBeVisible();
    expect(
      screen.queryByText("Job timed out after 240s"),
    ).not.toBeInTheDocument();
    // Ending the agent run must not terminate a separate background job's progress.
    await act(async () =>
      emit({
        type: "run.failed",
        runId: "run-resumed",
        timestamp: new Date().toISOString(),
        error: { code: "run_failed", message: "Agent disconnected" },
      }),
    );
    expect(
      screen.getByText("后台任务已恢复，正在继续同步结果..."),
    ).toBeVisible();
    await pollJobs();
    expect(onAgentBusyChange.mock.calls).toEqual([[false], [true], [false]]);
    expect(screen.getByText("图片生成失败")).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "上游供应商拒绝了此请求（HTTP 451）",
    );
    expect(
      screen.queryByText("后台任务已恢复，正在继续同步结果..."),
    ).not.toBeInTheDocument();
    expect(screen.queryByLabelText("图片生成中")).not.toBeInTheDocument();
    const failedAttempt = screen.getByRole("button", {
      name: "(0/1) 图片生成失败",
    });
    expect(failedAttempt).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(failedAttempt);
    expect(failedAttempt).toHaveAttribute("aria-expanded", "true");
    expect(
      within(failedAttempt.parentElement as HTMLElement).getByText(
        /上游供应商拒绝了此请求（HTTP 451）/,
      ),
    ).toBeVisible();
  });

  it("updates the recovered tool only after image insertion succeeds", async () => {
    fetchJobMock.mockResolvedValue({
      job: backgroundJob({
        status: "succeeded",
        result: {
          asset_id: "asset-1",
          signed_url: "https://cdn.example/image.png",
          width: 640,
          height: 480,
        },
      }),
    });
    const insert = vi
      .fn()
      .mockRejectedValueOnce(new Error("download failed"))
      .mockResolvedValue(undefined);
    await renderTimedOutJobs(1, insert);
    await pollJobs();
    expect(screen.getByText("Job timed out after 240s")).toBeVisible();
    await pollJobs();
    expect(insert).toHaveBeenCalledTimes(2);
    expect(
      screen.queryByText("Job timed out after 240s"),
    ).not.toBeInTheDocument();
    const completed = screen.getByRole("button", {
      name: "(1/1) 图片生成完成",
    });
    expect(completed).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.getByRole("img", { name: "Generated image" }),
    ).toBeInTheDocument();
    await userEvent.click(completed);
    const preview = within(completed.parentElement as HTMLElement);
    expect(preview.getByText("将生成以下图片（1）")).toBeVisible();
    await userEvent.click(
      preview.getByText("image 1", { selector: "summary" }),
    );
    expect(preview.getByText("手动偏好")).toBeVisible();
    expect(preview.getByText("2:3")).toBeVisible();
  });

  it("aggregates concurrent failures and still notifies when no matching tool exists", async () => {
    fetchJobMock.mockImplementation(async (_token, id) => ({
      job: backgroundJob({ id, error_code: null, error_message: null }),
    }));
    const emit = await renderTimedOutJobs(4);
    // A legacy/missing tool block must not cause another block to be changed.
    await act(async () =>
      emit({
        type: "tool.completed",
        runId: "run-resumed",
        timestamp: new Date().toISOString(),
        toolCallId: "missing-call",
        toolName: "generate_image",
        output: {
          jobId: "job-5",
          jobType: "image_generation",
          error: "Job timed out",
        },
      }),
    );
    await pollJobs();
    expect(screen.getAllByText("图片生成失败")).toHaveLength(5);
    expect(screen.getAllByRole("alert")).toHaveLength(3);
    expect(
      screen.getByText("5 个任务失败，请查看聊天消息。"),
    ).toBeInTheDocument();
  });

  it("keeps late failures in their originating session after switching chats", async () => {
    fetchSessionsMock.mockResolvedValue({
      sessions: [
        {
          id: "session-real",
          title: "Existing Chat",
          updatedAt: "2026-03-24T00:00:00.000Z",
        },
        {
          id: "session-other",
          title: "Other Chat",
          updatedAt: "2026-03-24T00:00:00.000Z",
        },
      ],
    });
    fetchMessagesMock.mockImplementation(async (_token, id) => ({
      messages:
        id === "session-other"
          ? [
              {
                id: "other-message",
                role: "assistant",
                contentBlocks: [{ type: "text", text: "另一段对话" }],
              },
            ]
          : [],
    }));
    fetchJobMock.mockResolvedValue({ job: backgroundJob() });
    await renderTimedOutJobs();
    fireEvent.click(screen.getByRole("button", { name: "Existing Chat" }));
    fireEvent.click(screen.getByRole("button", { name: "Other Chat" }));
    expect(await screen.findByText("另一段对话")).toBeVisible();
    await pollJobs();
    expect(screen.queryByText("图片生成失败")).not.toBeInTheDocument();
    expect(screen.getByText("另一段对话")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Other Chat" }));
    fireEvent.click(screen.getByRole("button", { name: "Existing Chat" }));
    expect(screen.getByText("图片生成失败")).toBeVisible();
    expect(
      screen.queryByText("Job timed out after 240s"),
    ).not.toBeInTheDocument();
  });

  function renderSelection(
    selected: CanvasSelectedElement[] = [],
    items = canvasImages,
  ) {
    let currentSelection = selected;
    let currentItems = items;
    const requestImages = () => currentItems;
    const view = () => (
      <ToastProvider>
        <button type="button">Canvas focus</button>
        <ChatSidebar
          accessToken="token"
          canvasId="canvas-1"
          open
          onToggle={() => {}}
          ws={mockWs}
          onRequestCanvasImages={requestImages}
          selectedCanvasElements={currentSelection}
        />
      </ToastProvider>
    );
    const result = render(view());
    return {
      select(next: CanvasSelectedElement[]) {
        currentSelection = next;
        result.rerender(view());
      },
      updateImages(next: CanvasImageItem[]) {
        currentItems = next;
        result.rerender(view());
      },
    };
  }

  it("keeps input enabled while streaming and drains two queued questions in order", async () => {
    const listeners = new Set<(event: StreamEvent) => void>();
    mockWs.onEvent = (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    };
    renderSelection();
    const input = await screen.findByRole("textbox");
    await waitFor(() =>
      expect(input).toHaveAttribute("contenteditable", "true"),
    );
    for (const [index, text] of ["first", "second", "third"].entries()) {
      input.textContent = text;
      fireEvent.input(input);
      fireEvent.keyDown(input, { key: index === 1 ? "Tab" : "Enter" });
      if (index === 0)
        await waitFor(() => expect(mockWs.startRun).toHaveBeenCalledTimes(1));
    }
    expect(mockWs.startRun).toHaveBeenCalledTimes(1);
    const queueToggle = screen.getByRole("button", { name: "待发送 (2)" });
    fireEvent.click(queueToggle);
    expect(
      screen.getByRole("button", { name: "插队待发送消息 1" }),
    ).toBeInTheDocument();
    fireEvent.click(queueToggle);
    expect(
      screen.queryByRole("button", { name: "插队待发送消息 1" }),
    ).not.toBeInTheDocument();
    for (const count of [2, 3]) {
      await act(async () => {
        for (const listener of listeners)
          listener({
            type: "run.completed",
            runId: "run_123",
            timestamp: new Date().toISOString(),
          });
      });
      await waitFor(() => expect(mockWs.startRun).toHaveBeenCalledTimes(count));
    }
    expect(
      vi.mocked(mockWs.startRun).mock.calls.map(([payload]) => payload.prompt),
    ).toEqual(["first", "second", "third"]);
  });

  it("protects draft text and attachments when applying a suggestion", async () => {
    const user = userEvent.setup();
    fetchMessagesMock.mockResolvedValue({
      messages: [
        {
          id: "message-1",
          role: "assistant",
          contentBlocks: [
            {
              type: "tool",
              toolName: "generate_image",
              toolCallId: "image",
              status: "completed",
              artifacts: [
                {
                  type: "image",
                  url: "/image.png",
                  mimeType: "image/png",
                  width: 20,
                  height: 20,
                  assetId: "a",
                },
              ],
            },
            { type: "text", text: "完成" },
            {
              type: "tool",
              toolName: "suggest_next_steps",
              toolCallId: "suggest",
              status: "completed",
              output: {
                suggestions: [
                  { id: "sug-1", label: "调整光线", prompt: "请调整画面光线" },
                ],
              },
            },
          ],
        },
      ],
    });
    renderSelection();
    const suggestion = await screen.findByRole("button", { name: "调整光线" });
    const input = screen.getByRole("textbox");
    await typeAtEnd(input, "保留原稿");
    const upload =
      document.querySelector<HTMLInputElement>('input[type="file"]');
    if (!upload) throw new Error("missing file input");
    await user.upload(
      upload,
      new File(["image"], "upload.png", { type: "image/png" }),
    );
    await waitFor(() =>
      expect(attachmentCard("upload.png")).toBeInTheDocument(),
    );
    await user.click(suggestion);
    await user.click(screen.getByRole("button", { name: "保留原草稿" }));
    expect(input).toHaveTextContent("保留原稿");
    await user.click(suggestion);
    await user.click(screen.getByRole("button", { name: "替换草稿" }));
    expect(input).toHaveTextContent("请调整画面光线");
    expect(attachmentCard("upload.png")).toBeInTheDocument();
    expect(mockWs.startRun).not.toHaveBeenCalled();
  });

  it("edits a queued attachment and skill without overwriting a current draft", async () => {
    const user = userEvent.setup();
    fetchWorkspaceSkillsMock.mockResolvedValue({
      skills: [{ id: "skill", name: "Polish", slug: "polish", enabled: true }],
    });
    renderSelection();
    const input = await screen.findByRole("textbox");
    await waitFor(() =>
      expect(input).toHaveAttribute("contenteditable", "true"),
    );
    await typeAtEnd(input, "first");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(mockWs.startRun).toHaveBeenCalledTimes(1));
    await typeAtEnd(input, "before /pol");
    await user.click(await screen.findByRole("button", { name: /Polish/i }));
    const uploadInput =
      document.querySelector<HTMLInputElement>('input[type="file"]');
    expect(uploadInput).not.toBeNull();
    if (!uploadInput) return;
    await user.upload(
      uploadInput,
      new File(["image"], "upload.png", { type: "image/png" }),
    );
    await waitFor(() =>
      expect(attachmentCard("upload.png")).toBeInTheDocument(),
    );
    await typeAtEnd(input, "after");
    fireEvent.keyDown(input, { key: "Tab" });
    expect(
      screen.getByRole("button", { name: "待发送 (1)" }),
    ).toBeInTheDocument();
    await typeAtEnd(input, "keep this draft");
    fireEvent.click(screen.getByRole("button", { name: "待发送 (1)" }));
    fireEvent.click(screen.getByRole("button", { name: "编辑待发送消息 1" }));
    expect(input).toHaveTextContent("keep this draft");
    expect(
      screen.getByRole("button", { name: "待发送 (1)" }),
    ).toBeInTheDocument();
    input.replaceChildren();
    fireEvent.input(input);
    fireEvent.click(screen.getByRole("button", { name: "编辑待发送消息 1" }));
    expect(input).toHaveFocus();
    expect(input).toHaveTextContent("before Polish");
    expect(attachmentCard("upload.png")).toBeInTheDocument();
    expect(
      input.querySelector('[data-mention-id="skill"]'),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "待发送 (1)" }),
    ).not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(
      screen.getByRole("button", { name: "待发送 (1)" }),
    ).toBeInTheDocument();
  });

  it.each([false, true])(
    "confirms queued messages before switching chats (clear: %s)",
    async (clear) => {
      renderSelection();
      const input = await screen.findByRole("textbox");
      await waitFor(() =>
        expect(input).toHaveAttribute("contenteditable", "true"),
      );
      for (const text of ["first", "queued"]) {
        input.textContent = text;
        fireEvent.input(input);
        fireEvent.keyDown(input, { key: "Enter" });
      }
      expect(
        screen.getByRole("button", { name: "待发送 (1)" }),
      ).toBeInTheDocument();
      fireEvent.click(screen.getByTitle("New Chat"));
      const dialog = await screen.findByRole("dialog");
      expect(dialog).toHaveTextContent("清空待发送队列");
      expect(dialog).toHaveTextContent("当前还有 1 条待发送消息");
      await userEvent.setup().click(
        within(dialog).getByRole("button", {
          name: clear ? "清空并继续" : "取消",
        }),
      );
      if (clear) {
        await waitFor(() => expect(createSessionMock).toHaveBeenCalled());
        expect(
          screen.queryByRole("button", { name: "待发送 (1)" }),
        ).not.toBeInTheDocument();
      } else {
        expect(createSessionMock).not.toHaveBeenCalled();
        expect(
          screen.getByRole("button", { name: "待发送 (1)" }),
        ).toBeInTheDocument();
      }
    },
  );

  it("appends selected images in candidate order without the old summary or a focus change", async () => {
    const view = renderSelection();
    const input = await screen.findByRole("textbox");
    await userEvent.click(screen.getByRole("button", { name: "Canvas focus" }));
    view.select(canvasSelection("canvas-hero", "canvas-logo"));
    const images = attachmentCards();
    expect(
      images.map((node) => within(node).getByRole("img").getAttribute("alt")),
    ).toEqual(["Canvas logo", "Canvas hero"]);
    expect(input.querySelector('[data-inline-node="image"]')).toBeNull();
    expect(images[0]?.querySelector("img")?.getAttribute("src")).toBe(
      "https://example.test/logo-thumb.webp",
    );
    expect(screen.queryByText(/selected on canvas/i)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Canvas focus" })).toHaveFocus();
    view.select(canvasSelection("canvas-logo", "canvas-hero"));
    expect(attachmentCards()).toEqual(images);
    view.select(canvasSelection("canvas-hero"));
    expect(attachmentCard("Canvas logo")).not.toBeInTheDocument();
    expect(attachmentCard("Canvas hero")).toBe(images[1]);
    view.select([
      { id: "shape", type: "rectangle", x: 0, y: 0, width: 100, height: 100 },
    ]);
    expect(
      input.querySelector('[data-inline-node="image"]'),
    ).not.toBeInTheDocument();
  });

  it("keeps text, Skills and uploaded images when automatic canvas images are deselected", async () => {
    fetchWorkspaceSkillsMock.mockResolvedValue({
      skills: [
        {
          id: "s1",
          name: "Polish",
          slug: "polish",
          description: "",
          enabled: true,
        },
      ],
    });
    const view = renderSelection(canvasSelection("canvas-logo"));
    const input = await screen.findByRole("textbox");
    await typeAtEnd(input, "keep /pol");
    await userEvent.click(
      await screen.findByRole("button", { name: /Polish/ }),
    );
    const uploadInput =
      document.querySelector<HTMLInputElement>('input[type="file"]');
    expect(uploadInput).not.toBeNull();
    if (!uploadInput) return;
    await userEvent.upload(
      uploadInput,
      new File(["image"], "upload.png", { type: "image/png" }),
    );
    await waitFor(() =>
      expect(attachmentCard("upload.png")).toBeInTheDocument(),
    );
    view.select([]);
    expect(input).toHaveTextContent("keep");
    expect(input.querySelector('[data-mention-id="s1"]')).toBeInTheDocument();
    expect(attachmentCard("upload.png")).toBeInTheDocument();
    expect(attachmentCard("Canvas logo")).not.toBeInTheDocument();
  });

  it.each(["before", "after"])(
    "deduplicates manual references added %s selection and retains them after deselection",
    async (when) => {
      const view = renderSelection(
        when === "after" ? canvasSelection("canvas-logo") : [],
      );
      const input = await screen.findByRole("textbox");
      const automaticPill = attachmentCard("Canvas logo");
      await typeAtEnd(input, "before @logo");
      await userEvent.click(
        await screen.findByRole("button", { name: /^Canvas logo/ }),
      );
      expect(attachmentCards()).toHaveLength(1);
      if (automaticPill) {
        expect(attachmentCard("Canvas logo")).toBe(automaticPill);
        expect(input.firstChild?.textContent).not.toContain("Canvas logo");
      }
      expect(input).toHaveFocus();
      await userEvent.keyboard("continued");
      expect(input).toHaveTextContent("before continued");
      expect(input).not.toHaveTextContent("@logo");
      view.select(canvasSelection("canvas-logo"));
      view.select([]);
      expect(attachmentCards()).toHaveLength(1);
      expect(input).toHaveTextContent("continued");
    },
  );

  it("keeps attachments independent of editor deletion and suppresses removed selections", async () => {
    const view = renderSelection(canvasSelection("canvas-logo"));
    const input = await screen.findByRole("textbox");
    await typeAtEnd(input, "draft");
    input.replaceChildren();
    fireEvent.input(input, { inputType: "deleteContentBackward" });
    fireEvent.keyDown(input, { key: "Backspace" });
    expect(attachmentCard("Canvas logo")).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "移除 Canvas logo" }),
    );
    view.updateImages(
      canvasImages.map((item) => ({ ...item, url: `${item.url}?refreshed` })),
    );
    view.select(canvasSelection("canvas-logo"));
    expect(attachmentCards()).toHaveLength(0);
    await typeAtEnd(input, "text only{Enter}");
    await waitFor(() => expect(mockWs.startRun).toHaveBeenCalled());
    expect(mockWs.startRun).toHaveBeenCalledWith(
      expect.not.objectContaining({ attachments: expect.anything() }),
      expect.any(Function),
    );
    expect(saveMessageMock.mock.calls[0]?.[2].contentBlocks).toEqual([
      { type: "text", text: "text only" },
    ]);
    view.select([]);
    view.select(canvasSelection("canvas-logo"));
    expect(attachmentCards()).toHaveLength(1);
  });

  it("adds a still-selected image when its URL recovers and updates the same node without moving the caret", async () => {
    const view = renderSelection(canvasSelection("canvas-logo"), []);
    const input = await screen.findByRole("textbox");
    await typeAtEnd(input, "keep caret");
    await userEvent.click(screen.getByRole("button", { name: "Canvas focus" }));
    const selection = window.getSelection();
    expect(selection).not.toBeNull();
    if (!selection) return;
    const before = selection.getRangeAt(0).cloneRange();
    view.updateImages(canvasImages);
    const pill = attachmentCard("Canvas logo");
    expect(pill).not.toBeNull();
    if (!pill) return;
    expect(pill).toBeInTheDocument();
    const firstImage = canvasImages[0];
    expect(firstImage).not.toBeUndefined();
    if (!firstImage) return;
    view.updateImages([
      {
        ...firstImage,
        url: "https://example.test/new.jpg",
        name: "Renamed canvas image",
        mimeType: "image/jpeg",
        thumbnailUrl: "https://example.test/new-thumb.jpg",
      },
    ]);
    expect(attachmentCard("Renamed canvas image")).toBe(pill);
    expect(within(pill).getByRole("img")).toHaveAttribute(
      "src",
      "https://example.test/new-thumb.jpg",
    );
    expect(screen.getByRole("button", { name: "Canvas focus" })).toHaveFocus();
    expect(window.getSelection()?.getRangeAt(0).startContainer).toBe(
      before.startContainer,
    );
    expect(window.getSelection()?.getRangeAt(0).startOffset).toBe(
      before.startOffset,
    );
  });

  it("sends reordered attachments in their displayed order and does not refill the cleared composer", async () => {
    const view = renderSelection();
    const input = await screen.findByRole("textbox");
    await typeAtEnd(input, "before ");
    view.select(canvasSelection("canvas-logo"));
    await typeAtEnd(input, "between ");
    view.select(canvasSelection("canvas-logo", "canvas-hero"));
    fireEvent.keyDown(
      screen.getByRole("button", { name: "预览 Canvas hero" }),
      { key: "ArrowLeft", altKey: true },
    );
    await typeAtEnd(input, "after{Enter}");
    await waitFor(() => expect(mockWs.startRun).toHaveBeenCalled());
    expect(mockWs.startRun).toHaveBeenCalledWith(
      expect.objectContaining({
        attachments: [...canvasImages]
          .reverse()
          .map(({ assetId, url, mimeType, name }) => ({
            assetId,
            url,
            mimeType,
            name,
            source: "canvas-ref",
          })),
      }),
      expect.any(Function),
    );
    const blocks = saveMessageMock.mock.calls[0]?.[2].contentBlocks;
    expect(
      blocks
        .filter(
          (block: { type: string; text?: string }) =>
            block.type !== "text" || block.text?.trim(),
        )
        .map((block: { type: string; text?: string; name?: string }) =>
          block.type === "text" ? block.text?.trim() : block.name,
        ),
    ).toEqual(["Canvas hero", "Canvas logo", "before", "between", "after"]);
    await waitFor(() =>
      expect(input.querySelector("[data-inline-node]")).not.toBeInTheDocument(),
    );
    view.updateImages(
      canvasImages.map((item) => ({ ...item, url: `${item.url}?after-send` })),
    );
    view.select(canvasSelection("canvas-logo", "canvas-hero"));
    expect(input.querySelector("[data-inline-node]")).not.toBeInTheDocument();
    expect(attachmentCards()).toHaveLength(0);
  });

  it.each([false, true])(
    "keeps a saved media route pending validation and honors explicit defaults (initial: %s)",
    async (initial) => {
      fetchModelsMock.mockImplementation(() => new Promise(() => {}));
      fetchImageModelsMock.mockImplementation(() => new Promise(() => {}));
      const oldAgent = "change2pro/responses:gpt-6.1-sol";
      const oldImage = JSON.stringify({
        mode: "manual",
        models: ["change2pro/image-openai:gpt-image-2.6-flare"],
      });
      localStorage.setItem("zora:agent-model", oldAgent);
      localStorage.setItem("zora:image-model-preference", oldImage);
      if (initial) {
        sessionStorage.setItem(INITIAL_AGENT_MODEL_KEY, oldAgent);
        sessionStorage.setItem(
          INITIAL_IMAGE_GENERATION_PREFERENCE_KEY,
          oldImage,
        );
      }
      render(
        <ToastProvider>
          <ChatSidebar
            accessToken="token"
            canvasId="canvas-1"
            {...(initial ? { initialPrompt: "hello loom" } : {})}
            {...(initial ? { initialCatalogTimeoutMs: 20 } : {})}
            open
            onToggle={() => {}}
            ws={mockWs}
          />
        </ToastProvider>,
      );
      if (!initial) {
        const input = await screen.findByRole("textbox");
        await userEvent.type(input, "hello loom{Enter}");
      }
      if (initial) {
        expect(await screen.findByRole("alert")).toHaveTextContent(
          "模型目录加载超时",
        );
        expect(mockWs.startRun).not.toHaveBeenCalled();
        expect(sessionStorage.getItem(INITIAL_AGENT_MODEL_KEY)).toBe(oldAgent);
        expect(
          sessionStorage.getItem(INITIAL_IMAGE_GENERATION_PREFERENCE_KEY),
        ).toBe(oldImage);
        await userEvent.click(
          screen.getByRole("button", { name: "按默认模型发送" }),
        );
      }
      await waitFor(() => expect(mockWs.startRun).toHaveBeenCalled());
      const payload = vi.mocked(mockWs.startRun).mock.calls[0]?.[0];
      expect(payload).toHaveProperty("prompt", "hello loom");
      expect(payload).not.toHaveProperty("model");
      if (initial)
        expect(payload).not.toHaveProperty("imageGenerationPreference");
      else
        expect(payload).toHaveProperty(
          "imageGenerationPreference",
          JSON.parse(oldImage),
        );
      expect(localStorage.getItem("zora:agent-model")).toBe(oldAgent);
    },
  );

  it.each(["帮我润色文案", "画一只猫"])(
    "sends %s with an unavailable video preference after the catalog loads",
    async (prompt) => {
      const user = userEvent.setup();
      const image = { mode: "manual", models: ["image-ready"] };
      const video = { mode: "manual", models: ["video-gone"] };
      const videoKey = "zora:video-model-preference";
      localStorage.setItem(
        "zora:image-model-preference",
        JSON.stringify(image),
      );
      localStorage.setItem(videoKey, JSON.stringify(video));
      fetchImageModelsMock.mockResolvedValueOnce({
        models: [{ id: "image-ready" }],
      });
      render(
        <ToastProvider>
          <ChatSidebar
            accessToken="token"
            canvasId="canvas-1"
            open
            onToggle={() => {}}
            ws={mockWs}
          />
        </ToastProvider>,
      );
      const settings = screen.getByRole("button", { name: "设置偏好" });
      await user.click(settings);
      await user.click(screen.getByRole("button", { name: "视频偏好" }));
      expect(
        await screen.findByText(/video-gone 已不可用/),
      ).toBeInTheDocument();
      await user.keyboard("{Escape}");
      await user.type(screen.getByRole("textbox"), `${prompt}{Enter}`);
      await waitFor(() => expect(mockWs.startRun).toHaveBeenCalledOnce());
      expect(mockWs.startRun).toHaveBeenCalledWith(
        expect.objectContaining({
          prompt,
          imageGenerationPreference: image,
          videoGenerationPreference: video,
        }),
        expect.any(Function),
      );
      expect(localStorage.getItem(videoKey)).toBe(JSON.stringify(video));
    },
  );

  it("auto-sends the homepage prompt despite retired historical Auto models", async () => {
    const auto = JSON.stringify({
      mode: "auto",
      models: ["retired"],
      params: { resolution: "2k" },
    });
    localStorage.setItem("zora:image-model-preference", auto);
    sessionStorage.setItem(INITIAL_IMAGE_GENERATION_PREFERENCE_KEY, auto);
    sessionStorage.setItem(
      INITIAL_VIDEO_GENERATION_PREFERENCE_KEY,
      JSON.stringify({ mode: "auto", models: ["retired-video"] }),
    );
    renderHomepagePrompt("画一只猫");
    await waitFor(() => expect(mockWs.startRun).toHaveBeenCalledOnce());
    expect(
      screen.queryByRole("button", { name: "按默认模型发送" }),
    ).not.toBeInTheDocument();
    const payload = vi.mocked(mockWs.startRun).mock.calls[0]?.[0];
    expect(payload).toHaveProperty("prompt", "画一只猫");
    expect(payload).not.toHaveProperty("imageGenerationPreference");
    expect(payload).not.toHaveProperty("videoGenerationPreference");
    expect(localStorage.getItem("zora:image-model-preference")).toBe(auto);
  });

  it("keeps the homepage prompt pending until the user confirms a default for unavailable media", async () => {
    const video = JSON.stringify({ mode: "manual", models: ["video-gone"] });
    sessionStorage.setItem(INITIAL_VIDEO_GENERATION_PREFERENCE_KEY, video);
    renderHomepagePrompt("画一只猫");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "所选模型当前不可用",
    );
    expect(mockWs.startRun).not.toHaveBeenCalled();
    expect(
      sessionStorage.getItem(INITIAL_VIDEO_GENERATION_PREFERENCE_KEY),
    ).toBe(video);
    await userEvent.click(
      screen.getByRole("button", { name: "按默认模型发送" }),
    );
    await waitFor(() => expect(mockWs.startRun).toHaveBeenCalledOnce());
    const payload = vi.mocked(mockWs.startRun).mock.calls[0]?.[0];
    expect(payload).toHaveProperty("prompt", "画一只猫");
    expect(payload).not.toHaveProperty("videoGenerationPreference");
    expect(
      sessionStorage.getItem(INITIAL_VIDEO_GENERATION_PREFERENCE_KEY),
    ).toBeNull();
  });

  it("waits for slow catalogs and sends homepage media preferences and attachments once", async () => {
    const image = {
      mode: "manual",
      models: ["image-home"],
      params: { aspectRatio: "16:9" },
    };
    const video = {
      mode: "manual",
      models: ["video-home"],
      params: { aspectRatio: "9:16", duration: 8 },
    };
    sessionStorage.setItem(
      INITIAL_IMAGE_GENERATION_PREFERENCE_KEY,
      JSON.stringify(image),
    );
    sessionStorage.setItem(
      INITIAL_VIDEO_GENERATION_PREFERENCE_KEY,
      JSON.stringify(video),
    );
    fetchImageModelsMock.mockResolvedValue({ models: [{ id: "image-home" }] });
    fetchVideoModelsMock.mockResolvedValueOnce({
      models: [{ id: "video-home" }],
    });
    const model = "relay/chat:gpt-6.1-sol";
    const attachment = {
      assetId: "home-asset",
      url: "https://example.test/home.png",
      mimeType: "image/png",
      source: "upload",
      name: "home.png",
    };
    sessionStorage.setItem(INITIAL_AGENT_MODEL_KEY, model);
    sessionStorage.setItem(
      INITIAL_ATTACHMENTS_KEY,
      JSON.stringify([attachment]),
    );
    fetchModelsMock.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
      return { models: [{ id: model, model: "gpt-6.1-sol" }] };
    });
    renderHomepagePrompt("keep this");
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(mockWs.startRun).not.toHaveBeenCalled();
    await waitFor(() => expect(mockWs.startRun).toHaveBeenCalledOnce());
    expect(mockWs.startRun).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "keep this",
        imageGenerationPreference: image,
        videoGenerationPreference: video,
        model,
        attachments: [attachment],
      }),
      expect.any(Function),
    );
    expect(sessionStorage.getItem(INITIAL_ATTACHMENTS_KEY)).toBeNull();
    expect(
      sessionStorage.getItem(INITIAL_IMAGE_GENERATION_PREFERENCE_KEY),
    ).toBeNull();
    expect(
      sessionStorage.getItem(INITIAL_VIDEO_GENERATION_PREFERENCE_KEY),
    ).toBeNull();
  });

  it("preserves an initial payload after catalog failure and retries the explicit route", async () => {
    const model = "relay/chat:gpt-6.1-sol";
    const attachment = {
      assetId: "retry-asset",
      url: "https://example.test/retry.png",
      mimeType: "image/png",
      source: "upload",
      name: "retry.png",
    };
    sessionStorage.setItem(INITIAL_AGENT_MODEL_KEY, model);
    sessionStorage.setItem(
      INITIAL_ATTACHMENTS_KEY,
      JSON.stringify([attachment]),
    );
    fetchModelsMock.mockRejectedValue(new Error("offline"));
    renderHomepagePrompt("retry me");
    expect(await screen.findByRole("alert")).toHaveTextContent("目录加载失败");
    expect(mockWs.startRun).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(INITIAL_AGENT_MODEL_KEY)).toBe(model);
    expect(sessionStorage.getItem(INITIAL_ATTACHMENTS_KEY)).toBe(
      JSON.stringify([attachment]),
    );
    fetchModelsMock.mockResolvedValue({
      models: [{ id: model, model: "gpt-6.1-sol" }],
    });
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(mockWs.startRun).toHaveBeenCalledOnce());
    expect(mockWs.startRun).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "retry me",
        model,
        attachments: [attachment],
      }),
      expect.any(Function),
    );
  });

  it("does not consume or duplicate an Auto initial payload under StrictMode", async () => {
    const attachment = {
      assetId: "strict-asset",
      url: "https://example.test/strict.png",
      mimeType: "image/png",
      source: "upload",
      name: "strict.png",
    };
    sessionStorage.setItem(
      INITIAL_ATTACHMENTS_KEY,
      JSON.stringify([attachment]),
    );
    render(
      <StrictMode>
        <ToastProvider>
          <ChatSidebar
            accessToken="token"
            canvasId="canvas-1"
            initialPrompt="strict prompt"
            open
            onToggle={() => {}}
            ws={mockWs}
          />
        </ToastProvider>
      </StrictMode>,
    );
    await waitFor(() => expect(mockWs.startRun).toHaveBeenCalledOnce());
    expect(mockWs.startRun).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "strict prompt",
        attachments: [attachment],
      }),
      expect.any(Function),
    );
    expect(sessionStorage.getItem(INITIAL_ATTACHMENTS_KEY)).toBeNull();
  });

  it("keeps the explicit initial-prompt attachment override separate from canvas selection", async () => {
    const attachment = {
      assetId: "initial-upload",
      url: "https://example.test/initial.png",
      mimeType: "image/png",
      source: "upload",
      name: "initial.png",
    };
    sessionStorage.setItem(
      INITIAL_ATTACHMENTS_KEY,
      JSON.stringify([attachment]),
    );
    render(
      <ToastProvider>
        <ChatSidebar
          accessToken="token"
          canvasId="canvas-1"
          initialPrompt="initial prompt"
          open
          onToggle={() => {}}
          ws={mockWs}
          selectedCanvasElements={canvasSelection("canvas-logo")}
          onRequestCanvasImages={() => canvasImages}
        />
      </ToastProvider>,
    );
    await waitFor(() => expect(mockWs.startRun).toHaveBeenCalled());
    expect(mockWs.startRun).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "initial prompt",
        attachments: [attachment],
      }),
      expect.any(Function),
    );
    expect(saveMessageMock.mock.calls[0]?.[2].contentBlocks).toEqual([
      { type: "image", ...attachment },
      { type: "text", text: "initial prompt" },
    ]);
  });

  it("keeps the homepage reply when the selected session is reflected in the URL", async () => {
    const session = {
      id: "session-created",
      title: "New Chat",
      updatedAt: "2026-03-24T00:00:00.000Z",
    };
    fetchSessionsMock
      .mockResolvedValueOnce({ sessions: [] })
      .mockResolvedValue({ sessions: [session] });
    const listeners = new Set<(event: StreamEvent) => void>();
    vi.mocked(mockWs.onEvent).mockImplementation((listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    });
    let reflectSessionInUrl!: () => void;
    function NewProjectChat() {
      const [sessionId, setSessionId] = useState<string>();
      return (
        <ChatSidebar
          accessToken="token"
          canvasId="new-canvas"
          initialPrompt="哈咯"
          initialSessionId={sessionId}
          onSessionChange={(id) => {
            reflectSessionInUrl = () => setSessionId(id);
          }}
          open
          onToggle={() => {}}
          ws={mockWs}
        />
      );
    }
    render(
      <ToastProvider>
        <NewProjectChat />
      </ToastProvider>,
    );
    await waitFor(() => expect(mockWs.startRun).toHaveBeenCalledOnce());
    await act(async () => reflectSessionInUrl());
    act(() => {
      for (const listener of listeners) {
        listener({
          type: "message.delta",
          runId: "run_123",
          messageId: "reply",
          delta: "你好，已收到首页消息。",
          timestamp: new Date().toISOString(),
        });
        listener({
          type: "run.completed",
          runId: "run_123",
          timestamp: new Date().toISOString(),
        });
      }
    });
    expect(await screen.findByText("你好，已收到首页消息。")).toBeVisible();
    expect(fetchSessionsMock).toHaveBeenCalledOnce();
    expect(saveMessageMock).toHaveBeenCalledOnce();
  });

  describe("message scroll behavior", () => {
    let resize: ResizeObserverCallback;
    let viewport: HTMLElement;
    let height: number;
    let listeners: Set<(event: StreamEvent) => void>;

    beforeEach(async () => {
      resize = () => {};
      listeners = new Set();
      vi.mocked(mockWs.onEvent).mockImplementation((listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      });
      vi.stubGlobal(
        "ResizeObserver",
        class {
          constructor(callback: ResizeObserverCallback) {
            resize = callback;
          }
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      );
      fetchSessionsMock.mockResolvedValue({
        sessions: [
          {
            id: "session-real",
            title: "Existing Chat",
            updatedAt: "2026-03-24T00:00:00.000Z",
          },
          {
            id: "session-other",
            title: "Other Chat",
            updatedAt: "2026-03-24T00:00:00.000Z",
          },
        ],
      });
      fetchMessagesMock.mockResolvedValue({
        messages: [
          {
            id: "message-1",
            role: "assistant",
            contentBlocks: [
              { type: "thinking", thinking: "Thought" },
              { type: "text", text: "Hello" },
            ],
          },
        ],
      });
      renderSelection();
      await screen.findByText("Hello");
      const element = document.querySelector<HTMLElement>(
        "[data-message-viewport]",
      );
      if (!element) throw new Error("message viewport missing");
      viewport = element;
      height = 1000;
      Object.defineProperty(viewport, "scrollHeight", {
        configurable: true,
        get: () => height,
      });
      Object.defineProperty(viewport, "clientHeight", {
        configurable: true,
        value: 500,
      });
    });

    afterEach(() => vi.unstubAllGlobals());
    const changeHeight = (value: number) => {
      height = value;
      act(() => resize([], {} as ResizeObserver));
    };
    const startStream = async () => {
      await typeAtEnd(screen.getByRole("textbox"), "start{Enter}");
      await waitFor(() => expect(mockWs.startRun).toHaveBeenCalled());
    };
    const scrollUp = () => {
      fireEvent.wheel(viewport, { deltaY: -20 });
      viewport.scrollTop = 300;
      fireEvent.scroll(viewport);
    };

    it("follows content growth during a live run at the bottom", async () => {
      await startStream();
      act(() => {
        for (const listener of listeners)
          listener({
            type: "message.delta",
            runId: "run_123",
            messageId: "live-reply",
            delta: "Live streamed text",
            timestamp: new Date().toISOString(),
          });
      });
      expect(await screen.findByText("Live streamed text")).toBeInTheDocument();
      changeHeight(1100);
      expect(viewport.scrollTop).toBe(1100);
    });

    it("pauses immediately when the reader scrolls upward during a run", async () => {
      await startStream();
      changeHeight(1100);
      scrollUp();
      changeHeight(1200);
      expect(viewport.scrollTop).toBe(300);
    });

    it("does not force the bottom on static resize and preserves a disclosure position", () => {
      viewport.scrollTop = 240;
      changeHeight(1100);
      expect(viewport.scrollTop).toBe(240);
      const control = screen.getByRole("button", { name: /已完成/ });
      let top = 100;
      control.getBoundingClientRect = () => ({ top }) as DOMRect;
      fireEvent.click(control);
      top = 140;
      changeHeight(1200);
      expect(viewport.scrollTop).toBe(280);
      fireEvent.click(control);
      changeHeight(1000);
      expect(viewport.scrollTop).toBe(280);
    });

    it("pauses live following when a reader expands a disclosure", async () => {
      await startStream();
      changeHeight(1100);
      fireEvent.click(screen.getByRole("button", { name: /已完成/ }));
      changeHeight(1300);
      expect(viewport.scrollTop).toBe(1100);
      changeHeight(1400);
      expect(viewport.scrollTop).toBe(1100);
    });

    it("resumes live following after the jump to latest", async () => {
      await startStream();
      changeHeight(1100);
      scrollUp();
      fireEvent.click(screen.getByRole("button", { name: "回到底部" }));
      changeHeight(1300);
      expect(viewport.scrollTop).toBe(1300);
    });

    it("repositions after sending while paused", async () => {
      scrollUp();
      await typeAtEnd(screen.getByRole("textbox"), "send{Enter}");
      expect(viewport.scrollTop).toBe(1000);
      changeHeight(1200);
      expect(viewport.scrollTop).toBe(1200);
    });

    it("starts the newly selected session at the latest message", async () => {
      scrollUp();
      fireEvent.click(screen.getByRole("button", { name: "Existing Chat" }));
      fireEvent.click(screen.getByRole("button", { name: "Other Chat" }));
      await waitFor(() => expect(viewport.scrollTop).toBe(1000));
    });

    it("does not treat a programmatic scroll as a user gesture", async () => {
      await startStream();
      changeHeight(1100);
      viewport.scrollTop = 800;
      fireEvent.scroll(viewport);
      changeHeight(1200);
      expect(viewport.scrollTop).toBe(1200);
    });
  });

  it("keeps the visible message anchored when older messages are prepended", async () => {
    fetchMessagesMock.mockImplementation(async (_token, _id, options) =>
      options?.before
        ? {
            messages: [{ id: "older", role: "user", content: "Older message" }],
            nextCursor: null,
          }
        : {
            messages: [
              { id: "current", role: "user", content: "Current message" },
            ],
            nextCursor: "cursor",
          },
    );
    renderSelection();
    await screen.findByText("Current message");
    const viewport = document.querySelector<HTMLElement>(
      "[data-message-viewport]",
    );
    const current = document.querySelector<HTMLElement>(
      '[data-message-id="current"]',
    );
    expect(viewport).not.toBeNull();
    expect(current).not.toBeNull();
    if (!viewport || !current) return;
    viewport.scrollTop = 50;
    viewport.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    current.getBoundingClientRect = () =>
      ({
        top: screen.queryByText("Older message") ? 240 : 40,
        bottom: 300,
      }) as DOMRect;
    fireEvent.click(screen.getByRole("button", { name: "载入较早消息" }));
    await screen.findByText("Older message");
    expect(viewport.scrollTop).toBe(250);
  });

  it("loads another requested session and reloads when the canvas changes", async () => {
    fetchSessionsMock.mockResolvedValue({
      sessions: ["first", "second"].map((id) => ({
        id,
        title: id,
        updatedAt: "2026-03-24T00:00:00.000Z",
      })),
    });
    fetchMessagesMock.mockImplementation(async (_token, id) => ({
      messages: [{ id: `message-${id}`, role: "assistant", content: id }],
    }));
    const { result, rerender } = renderHook(
      ({ canvasId, initialSessionId }) =>
        useChatSessions({ accessToken: "token", canvasId, initialSessionId }),
      { initialProps: { canvasId: "canvas-1", initialSessionId: "first" } },
    );
    await waitFor(() => expect(result.current.sessionsLoading).toBe(false));
    expect(result.current.activeSessionId).toBe("first");
    rerender({ canvasId: "canvas-1", initialSessionId: "second" });
    await waitFor(() => expect(result.current.sessionsLoading).toBe(false));
    expect(result.current.activeSessionId).toBe("second");
    expect(result.current.messages[0]?.contentBlocks).toEqual([
      { type: "text", text: "second" },
    ]);
    rerender({ canvasId: "canvas-2", initialSessionId: "second" });
    await waitFor(() => expect(result.current.sessionsLoading).toBe(false));
    expect(fetchSessionsMock).toHaveBeenLastCalledWith("token", "canvas-2");
    expect(fetchMessagesMock).toHaveBeenCalledTimes(3);
  });

  it("clears images before a delayed ack and keeps a newly typed draft when the ack arrives", async () => {
    let acknowledge: Parameters<WebSocketHandle["startRun"]>[1];
    vi.mocked(mockWs.startRun).mockImplementation((_payload, onAck) => {
      acknowledge = onAck;
    });
    const view = renderSelection(canvasSelection("canvas-logo"));
    const input = await screen.findByRole("textbox");
    await typeAtEnd(input, "send{Enter}");
    expect(mockWs.startRun).toHaveBeenCalled();
    expect(input.querySelector("[data-inline-node]")).not.toBeInTheDocument();
    view.updateImages(
      canvasImages.map((item) => ({ ...item, url: `${item.url}?pending-ack` })),
    );
    view.select(canvasSelection("canvas-logo"));
    expect(input.querySelector("[data-inline-node]")).not.toBeInTheDocument();
    await typeAtEnd(input, "new draft");
    await act(async () => {
      acknowledge?.({
        type: "command.ack",
        action: "agent.run",
        payload: { runId: "run_123" },
      });
    });
    expect(input).toHaveTextContent("new draft");
    expect(input.querySelector("[data-inline-node]")).not.toBeInTheDocument();
  });

  it("starts runs via WebSocket with the active real session id", async () => {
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
    render(
      <ToastProvider>
        <ChatSidebar
          accessToken="token_abc"
          canvasId="canvas-1"
          open
          onToggle={() => {}}
          ws={mockWs}
        />
      </ToastProvider>,
    );

    const input = await screen.findByPlaceholderText(/输入想法/i);
    await userEvent.type(input, "hello loom{Enter}");

    await waitFor(() =>
      expect(mockWs.startRun).toHaveBeenCalledWith(
        expect.objectContaining({
          sessionId: "session-real",
          conversationId: "canvas-1",
          prompt: "hello loom",
          canvasId: "canvas-1",
        }),
        expect.any(Function),
      ),
    );
    expect(mockWs.startRun).not.toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: "session-canvas-1",
      }),
      expect.anything(),
    );
  });

  it("resumes an active run after reconnect and forwards its completion", async () => {
    const listeners = new Set<(event: StreamEvent) => void>();
    const onStreamEvent = vi.fn();
    const onAgentBusyChange = vi.fn();
    vi.mocked(mockWs.onEvent).mockImplementation((listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    });
    vi.mocked(mockWs.resumeCanvas).mockImplementation((_canvasId, onAck) => {
      onAck?.({
        type: "command.ack",
        action: "canvas.resume",
        payload: { activeRunId: "run-resumed" },
      });
    });

    const sidebar = (connected: boolean) => (
      <ToastProvider>
        <ChatSidebar
          accessToken="token"
          canvasId="canvas-1"
          open
          onToggle={() => {}}
          onStreamEvent={onStreamEvent}
          onAgentBusyChange={onAgentBusyChange}
          ws={connected ? mockWs : { ...mockWs, connected: false }}
        />
      </ToastProvider>
    );
    const { rerender, unmount } = render(sidebar(true));

    await waitFor(() =>
      expect(mockWs.resumeCanvas).toHaveBeenCalledWith(
        "canvas-1",
        expect.any(Function),
        "session-real",
      ),
    );
    await waitFor(() =>
      expect(onAgentBusyChange.mock.calls).toEqual([[false], [true]]),
    );
    await act(async () => {
      for (const listener of listeners)
        for (const type of [
          "thinking.delta",
          "message.delta",
          "message.delta",
        ] as const)
          listener({
            type,
            runId: "run-resumed",
            messageId: "message-1",
            delta: "test",
            timestamp: new Date().toISOString(),
          });
    });
    expect(onAgentBusyChange.mock.calls).toEqual([[false], [true]]);
    rerender(sidebar(false));
    expect(onAgentBusyChange.mock.calls).toEqual([[false], [true], [false]]);
    rerender(sidebar(true));
    await waitFor(() =>
      expect(onAgentBusyChange).toHaveBeenLastCalledWith(true),
    );
    await act(async () => {
      for (const listener of listeners) {
        listener({
          type: "run.completed",
          runId: "run-resumed",
          timestamp: new Date().toISOString(),
        });
      }
    });
    expect(onStreamEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: "run.completed", runId: "run-resumed" }),
    );
    expect(onAgentBusyChange.mock.calls).toEqual([
      [false],
      [true],
      [false],
      [true],
      [false],
    ]);
    unmount();
    expect(onAgentBusyChange.mock.calls).toEqual([
      [false],
      [true],
      [false],
      [true],
      [false],
      [false],
    ]);
  });

  it("stops a resumed task and shows that it was canceled", async () => {
    const listeners = new Set<(event: StreamEvent) => void>();
    vi.mocked(mockWs.onEvent).mockImplementation((listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    });
    vi.mocked(mockWs.resumeCanvas).mockImplementation((_canvasId, onAck) => {
      onAck?.({
        type: "command.ack",
        action: "canvas.resume",
        payload: {
          activeRunId: "run-resumed",
          activeSessionId: "session-real",
        },
      });
    });
    render(
      <ToastProvider>
        <ChatSidebar
          accessToken="token"
          canvasId="canvas-1"
          open
          onToggle={() => {}}
          ws={mockWs}
        />
      </ToastProvider>,
    );
    const stop = await screen.findByRole("button", {
      name: "Stop current task",
    });
    await userEvent.click(stop);
    expect(mockWs.cancelRun).toHaveBeenCalledExactlyOnceWith(
      "run-resumed",
      expect.any(Function),
    );

    act(() => {
      for (const listener of listeners) {
        listener({
          type: "run.canceled",
          runId: "run-resumed",
          timestamp: new Date().toISOString(),
        });
      }
    });
    expect(screen.getByText("已停止生成。")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Stop current task" }),
    ).not.toBeInTheDocument();
  });

  it("clears the busy state when the canvas id changes in place", async () => {
    const onAgentBusyChange = vi.fn();
    fetchSessionsMock.mockResolvedValue({
      sessions: ["first", "second"].map((id) => ({
        id,
        title: id,
        updatedAt: "2026-03-24T00:00:00.000Z",
      })),
    });
    vi.mocked(mockWs.resumeCanvas).mockImplementation(
      (_canvasId, onAck, sessionId) => {
        onAck?.({
          type: "command.ack",
          action: "canvas.resume",
          payload: sessionId === "first" ? { activeRunId: "run-first" } : {},
        });
      },
    );
    const sidebar = (sessionId: string, canvasId = "canvas-1") => (
      <ToastProvider>
        <ChatSidebar
          accessToken="token"
          canvasId={canvasId}
          initialSessionId={sessionId}
          open
          onToggle={() => {}}
          onAgentBusyChange={onAgentBusyChange}
          ws={mockWs}
        />
      </ToastProvider>
    );
    const { rerender } = render(sidebar("first"));
    await waitFor(() =>
      expect(onAgentBusyChange.mock.calls).toEqual([[false], [true]]),
    );
    rerender(sidebar("first", "canvas-2"));
    await waitFor(() =>
      expect(mockWs.resumeCanvas).toHaveBeenLastCalledWith(
        "canvas-2",
        expect.any(Function),
        "first",
      ),
    );
    expect(onAgentBusyChange.mock.calls).toEqual([[false], [true], [false]]);
  });

  it("opens an empty asset picker for @", async () => {
    render(
      <ToastProvider>
        <ChatSidebar
          accessToken="token"
          canvasId="canvas-1"
          open
          onToggle={() => {}}
          ws={mockWs}
        />
      </ToastProvider>,
    );
    const input = await screen.findByRole("textbox");
    await userEvent.type(input, "@");
    expect(await screen.findByText("暂无可用资产")).toBeVisible();
  });

  it("opens an empty Skill picker at the start of existing text", async () => {
    const user = userEvent.setup();
    render(
      <ToastProvider>
        <ChatSidebar
          accessToken="token"
          canvasId="canvas-1"
          open
          onToggle={() => {}}
          ws={mockWs}
        />
      </ToastProvider>,
    );
    const input = await screen.findByRole("textbox");
    await user.type(input, "帮我设计海报");
    const range = document.createRange();
    range.selectNodeContents(input);
    range.collapse(true);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    await user.keyboard("/");
    expect(await screen.findByText("暂无可用 Skill")).toBeInTheDocument();
    expect(input.textContent).toBe("/帮我设计海报");
    await user.keyboard("{Escape}");
    expect(screen.queryByText("暂无可用 Skill")).not.toBeInTheDocument();
  });

  it.each(["skill", "canvas", "upload"])(
    "inserts a %s before existing text and immediately continues at the new caret",
    async (kind) => {
      const user = userEvent.setup();
      fetchWorkspaceSkillsMock.mockResolvedValue({
        skills: [
          {
            id: "s1",
            name: "Polish",
            slug: "polish",
            description: "Polish design",
            enabled: true,
          },
        ],
      });

      render(
        <ToastProvider>
          <ChatSidebar
            accessToken="token"
            canvasId="canvas-1"
            onRequestCanvasImages={() => [
              {
                kind: "canvas-image",
                id: "canvas1",
                assetId: "canvas1",
                name: "Canvas logo",
                url: "https://example.test/canvas.png",
                thumbnailUrl: "https://example.test/canvas.png",
                mimeType: "image/png",
              },
            ]}
            open
            onToggle={() => {}}
            ws={mockWs}
          />
        </ToastProvider>,
      );
      const input = await screen.findByRole("textbox");
      await user.type(input, "帮我设计海报");
      const range = document.createRange();
      range.selectNodeContents(input);
      range.collapse(true);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
      fireEvent(document, new Event("selectionchange"));
      const label =
        kind === "skill"
          ? "Polish"
          : kind === "canvas"
            ? "Canvas logo"
            : "upload.png";
      if (kind === "upload") {
        await user.click(screen.getByTitle("Attach images"));
        const uploadInput =
          document.querySelector<HTMLInputElement>('input[type="file"]');
        expect(uploadInput).not.toBeNull();
        if (!uploadInput) return;
        await user.upload(
          uploadInput,
          new File(["image"], "upload.png", { type: "image/png" }),
        );
        await waitFor(() =>
          expect(attachmentCard("upload.png")).toBeInTheDocument(),
        );
      } else {
        await user.keyboard(kind === "skill" ? "/" : "@");
        const option = await screen.findByRole("button", {
          name: new RegExp(label),
        });
        if (kind === "skill") {
          option.focus();
          await user.keyboard("{Enter}");
        } else await user.click(option);
      }
      expect(input).toHaveFocus();
      await user.keyboard("继续");
      expect(input.textContent).toBe(
        kind === "skill" ? `${label} 继续帮我设计海报` : "继续帮我设计海报",
      );
      if (kind !== "skill") expect(attachmentCard(label)).toBeInTheDocument();
      if (kind === "skill") {
        await user.keyboard(" /zzzz");
        expect(
          await screen.findByText("未找到匹配的 Skill"),
        ).toBeInTheDocument();
      }
      expect(mockWs.startRun).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])(
    "preserves mention order and attachment runtime fields after asset selection (delete prefix: %s)",
    async (deletePrefix) => {
      const user = userEvent.setup();
      fetchWorkspaceSkillsMock.mockResolvedValue({
        skills: [
          {
            id: "s1",
            name: "Polish",
            slug: "polish",
            description: "",
            enabled: true,
          },
        ],
      });

      const canvasImage = {
        kind: "canvas-image" as const,
        id: "canvas-image",
        assetId: "canvas-image",
        name: "Canvas logo",
        url: "https://example.test/canvas.png",
        thumbnailUrl: "https://example.test/canvas.png",
        mimeType: "image/png",
      };
      render(
        <ToastProvider>
          <ChatSidebar
            accessToken="token"
            canvasId="canvas-1"
            onRequestCanvasImages={() => [canvasImage]}
            open
            onToggle={() => {}}
            ws={mockWs}
          />
        </ToastProvider>,
      );
      const input = await screen.findByRole("textbox");
      const typeAtEnd = async (text: string) => {
        input.focus();
        const range = document.createRange();
        range.selectNodeContents(input);
        range.collapse(false);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
        fireEvent.keyUp(input, { key: "ArrowRight" });
        await user.type(input, text, { skipClick: true });
      };
      await typeAtEnd("start /pol");
      await user.click(await screen.findByRole("button", { name: /Polish/i }));
      await typeAtEnd("middle @canvas");
      await user.click(
        await screen.findByRole("button", { name: /Canvas logo/ }),
      );
      expect(input).not.toHaveTextContent(/@brand|@canvas|\/pol/);
      expect(attachmentCards()).toHaveLength(1);
      await typeAtEnd("upload ");
      const uploadInput =
        document.querySelector<HTMLInputElement>('input[type="file"]');
      expect(uploadInput).not.toBeNull();
      if (!uploadInput) return;
      await user.upload(
        uploadInput,
        new File(["image"], "upload.png", { type: "image/png" }),
      );
      await waitFor(() =>
        expect(attachmentCard("upload.png")).toBeInTheDocument(),
      );
      await typeAtEnd("end");
      if (deletePrefix) {
        const prefix = input.firstChild;
        expect(prefix).not.toBeNull();
        if (!prefix) return;
        const range = document.createRange();
        range.selectNode(prefix);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
        fireEvent(
          input,
          new InputEvent("beforeinput", {
            bubbles: true,
            inputType: "deleteByCut",
          }),
        );
        prefix.parentNode?.replaceChild(document.createElement("br"), prefix);
        range.selectNodeContents(input);
        range.collapse(true);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
        fireEvent.input(input, { inputType: "deleteByCut" });
        expect(input.querySelector("br")).toBeNull();
      }
      fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => expect(mockWs.startRun).toHaveBeenCalled());
      expect(mockWs.startRun).toHaveBeenCalledWith(
        expect.objectContaining({
          mentions: [
            expect.objectContaining({ mentionType: "skill", id: "s1" }),
          ],
          attachments: [
            expect.objectContaining({
              assetId: "canvas-image",
              url: canvasImage.url,
              source: "canvas-ref",
            }),
            expect.objectContaining({ assetId: "upload1", source: "upload" }),
          ],
        }),
        expect.any(Function),
      );
      const blocks = saveMessageMock.mock.calls[0]?.[2].contentBlocks;
      expect(
        blocks
          .filter((block: { type: string }) => block.type === "text")
          .map((block: { text: string }) => block.text)
          .join(""),
      ).not.toContain("\n");
      expect(
        blocks
          .filter(
            (block: { type: string; text?: string }) =>
              block.type !== "text" || block.text?.trim(),
          )
          .map(
            (block: {
              type: string;
              text?: string;
              label?: string;
              name?: string;
            }) =>
              block.type === "text"
                ? block.text?.trim()
                : (block.label ?? block.name),
          ),
      ).toEqual([
        "Canvas logo",
        "upload.png",
        ...(deletePrefix ? [] : ["start"]),
        "Polish",
        "middle",
        "upload",
        "end",
      ]);
      expect(
        blocks.filter((block: { type: string }) => block.type === "image"),
      ).toHaveLength(2);
      expect(input.querySelector("[data-inline-node]")).not.toBeInTheDocument();
      expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:test-upload");
    },
  );
});
