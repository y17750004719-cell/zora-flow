import type { Message } from "@/hooks/use-chat-sessions";
import { useChatSidebarJobPolling } from "@/hooks/use-chat-sidebar-job-polling";
// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import type { ImageArtifact } from "@zora/shared";
import { expect, it, vi } from "vitest";

const mock = vi.hoisted(() => ({
  succeeded: undefined as
    | undefined
    | ((
        jobId: string,
        type: string,
        artifact: ImageArtifact,
        sessionId: string,
      ) => Promise<void>),
  startPolling: vi.fn(),
  checkForTimedOutJobs: vi.fn(),
}));
vi.mock("@/hooks/use-job-fallback-polling", () => ({
  useJobFallbackPolling: (options: {
    onJobSucceeded: typeof mock.succeeded;
  }) => {
    mock.succeeded = options.onJobSucceeded;
    return {
      startPolling: mock.startPolling,
      checkForTimedOutJobs: mock.checkForTimedOutJobs,
      hasActiveJobs: false,
    };
  },
}));

it("marks a pending media result arriving after the turn is canceled", async () => {
  let messages: Message[] = [
    {
      id: "m",
      role: "assistant",
      activityMeta: { status: "canceled" },
      contentBlocks: [
        {
          type: "tool",
          toolName: "generate_image",
          toolCallId: "t",
          status: "completed",
          output: { jobId: "j", jobPending: true },
        },
      ],
    },
  ];
  const artifact: ImageArtifact = {
    type: "image",
    url: "/synthetic.png",
    mimeType: "image/png",
    width: 10,
    height: 10,
  };
  renderHook(() =>
    useChatSidebarJobPolling({
      canvasId: "c",
      accessTokenRef: { current: "local" },
      updateSessionMessages: (_session, update) => {
        messages = update(messages);
      },
      showToast: vi.fn(),
      streaming: false,
      connected: false,
      activeSessionId: "s",
      messages,
    }),
  );
  await act(async () => {
    await mock.succeeded?.("j", "image_generation", artifact, "s");
  });
  expect(messages[0]?.contentBlocks).toMatchObject([
    {
      outputSummary: "生成完成（取消后到达）",
      output: { jobStatus: "succeeded", jobPending: false },
      artifacts: [artifact],
    },
  ]);
});
