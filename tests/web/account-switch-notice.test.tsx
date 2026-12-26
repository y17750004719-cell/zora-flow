import type { Message } from "@/hooks/use-chat-sessions";
import { useChatStream } from "@/hooks/use-chat-stream";
import { act, renderHook } from "@testing-library/react";
import { expect, it } from "vitest";

it("renders one account-switch notice even if the event is replayed", () => {
  let messages = [
    { id: "assistant", role: "assistant", contentBlocks: [] },
  ] as unknown as Message[];
  const update = (
    _session: string,
    change: (previous: Message[]) => Message[],
  ) => {
    messages = change(messages);
  };
  const { result } = renderHook(() => useChatStream(update));
  const event = {
    type: "account.switched" as const,
    runId: "run",
    timestamp: "2026-01-01T00:00:00.000Z",
    engineId: "codex",
    fromAccountId: "system",
    fromAccountLabel: "系统默认",
    toAccountId: "acc_b",
    toAccountLabel: "备用",
    message: "已切换至备用",
    reason: "rate_limited",
  };
  act(() => {
    result.current.applyStreamEvent(event, "assistant", "session");
    result.current.applyStreamEvent(event, "assistant", "session");
  });
  expect(messages[0]?.contentBlocks).toEqual([
    expect.objectContaining({
      type: "system_notice",
      noticeType: "account_switched",
      message: "已切换至备用",
    }),
  ]);
});
