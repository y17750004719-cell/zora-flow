import "@testing-library/jest-dom/vitest";
import { ContextRing } from "@/components/chat/context-ring";
import type { Message } from "@/hooks/use-chat-sessions";
import { useChatStream } from "@/hooks/use-chat-stream";
import {
  latestContextStatus,
  useContextStatus,
} from "@/hooks/use-context-status";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ContextStatus } from "@zora/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/server-api", () => ({
  fetchModels: vi.fn(async () => ({
    defaultModel: "gateway/chat:model",
    providers: [],
  })),
}));
const status: ContextStatus = {
  route: "gateway/chat:model",
  tokens: 90000,
  source: "provider-based",
  capacity: 200000,
  capacitySource: "configuration",
  inputBudget: 160000,
  outputReserve: 8192,
  updatedAt: "2026-11-03T12:00:00Z",
};
afterEach(cleanup);
beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn((query: string) => ({
      matches: window.innerWidth >= Number(query.match(/\d+/)?.[0] ?? 0),
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
});

const localStatus: ContextStatus = {
  ...status,
  capacity: 256000,
  userLimit: 256000,
  modelCapacity: 1048576,
  inputBudget: 204800,
  thresholdRatio: 0.8,
  limitedByUser: true,
};

it("distinguishes the local window, user limit, model capacity and actual trigger", async () => {
  const user = userEvent.setup();
  render(<ContextRing status={localStatus} />);
  await user.click(
    screen.getByRole("button", { name: /35% 已用（本地窗口）/ }),
  );
  for (const [label, value] of [
    ["本地窗口", "256,000"],
    ["用户上限", "256,000"],
    ["模型容量", "1,048,576"],
    ["压缩触发", "204,800（80%）"],
    ["配置比例", "80%"],
  ] as const) {
    const row = screen.getByText(label).parentElement;
    expect(
      within(row as HTMLElement).getByRole("definition"),
    ).toHaveTextContent(value);
  }
});

it("warns when the model constrains the local window", async () => {
  const user = userEvent.setup();
  render(
    <ContextRing
      status={{
        ...localStatus,
        capacity: 128000,
        modelCapacity: 128000,
        inputBudget: 102400,
        limitedByUser: false,
      }}
    />,
  );
  await user.click(screen.getByRole("button", { name: /70%/ }));
  expect(screen.getByText(/用户上限高于模型容量/)).toBeVisible();
  expect(screen.getByText("102,400（80%）")).toBeVisible();
});

it("uses the known local denominator while keeping the unknown model capacity explicit", async () => {
  const user = userEvent.setup();
  const { modelCapacity: _model, ...unknown } = localStatus;
  render(<ContextRing status={{ ...unknown, capacitySource: "unknown" }} />);
  await user.click(
    screen.getByRole("button", { name: /35% 已用（本地窗口）/ }),
  );
  expect(screen.getByText("未知")).toBeVisible();
  expect(screen.getByText(/本地窗口不代表供应商实际容量/)).toBeVisible();
});

it("keeps the ring neutral while warning at the configured compression threshold", async () => {
  const user = userEvent.setup();
  render(
    <ContextRing
      status={{
        ...localStatus,
        tokens: 160000,
        thresholdRatio: 0.6,
        inputBudget: 153600,
      }}
    />,
  );
  const ring = screen.getByRole("button", { name: /63%/ });
  expect(ring).toHaveClass("text-foreground");
  expect(ring.className).not.toMatch(/emerald|amber|destructive/);
  await user.click(ring);
  const progress = screen.getByRole("progressbar", { name: "上下文已用比例" });
  expect(progress.firstElementChild).toHaveClass("bg-destructive");
  expect(screen.getByText("153,600（60%）")).toBeVisible();
});

it("keeps an empty ring visible before the first measurement", async () => {
  const user = userEvent.setup();
  render(<ContextRing />);
  const trigger = screen.getByRole("button", { name: "上下文用量：暂无统计" });
  expect(trigger).toBeVisible();
  expect(trigger).toHaveClass("text-muted-foreground");
  expect(trigger.querySelector('circle[r="1"]')).toHaveAttribute(
    "fill",
    "currentColor",
  );
  expect(trigger).not.toHaveAccessibleName(/0%/);
  await user.click(trigger);
  expect(screen.getByRole("dialog", { name: "上下文用量" })).toBeVisible();
  expect(screen.getByText(/发送消息后自动更新/)).toBeVisible();
});

it("shows context pressure separately from last-request usage and dismisses accessibly", async () => {
  const user = userEvent.setup();
  render(
    <>
      <ContextRing
        status={{
          ...status,
          lastProviderUsage: {
            inputTokens: 88000,
            outputTokens: 500,
            totalTokens: 88500,
          },
        }}
      />
      <button type="button">Outside</button>
    </>,
  );
  const trigger = screen.getByRole("button", { name: /90,000 tokens，45%/ });
  expect(trigger).toHaveClass("text-foreground");
  expect(trigger.className).not.toMatch(/emerald|amber|destructive/);
  const track = trigger.querySelector("circle");
  expect(track).toHaveClass("text-muted-foreground");
  expect(track).toHaveAttribute("stroke", "currentColor");
  expect(track).toHaveAttribute("opacity", "0.35");
  expect(trigger.querySelector("[stroke-dasharray]")).toHaveAttribute(
    "stroke",
    "currentColor",
  );
  trigger.focus();
  await user.keyboard("{Enter}");
  expect(screen.getByText("45% 已用")).toBeVisible();
  const progress = screen.getByRole("progressbar", { name: "上下文已用比例" });
  expect(progress).toHaveAttribute("aria-valuenow", "45");
  expect(progress.firstElementChild).toHaveClass("bg-foreground/85");
  expect(progress.firstElementChild).toHaveStyle({ width: "45%" });
  expect(screen.getByText("约 90,000 tokens")).toBeVisible();
  expect(screen.getByText("200,000")).toBeVisible();
  expect(screen.getByText("实测校正的估算")).toBeVisible();
  expect(screen.getByText("输入 88,000")).toBeVisible();
  expect(screen.getByText("输出 500")).toBeVisible();
  expect(screen.getByRole("dialog")).toHaveAccessibleDescription(
    /不含当前草稿/,
  );
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(trigger).toHaveFocus();
  await user.click(trigger);
  await user.click(screen.getByRole("button", { name: "Outside" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it("shows token counts without inventing a percentage for unknown capacity", async () => {
  const user = userEvent.setup();
  const { capacity: _capacity, ...unknown } = status;
  render(
    <ContextRing
      status={{ ...unknown, source: "estimate", capacitySource: "unknown" }}
    />,
  );
  const trigger = screen.getByRole("button", { name: /模型容量未知/ });
  expect(trigger).not.toHaveAccessibleName(/%/);
  await user.click(trigger);
  expect(screen.getByText("容量未知")).toBeVisible();
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.getByText("约 90,000 tokens")).toBeVisible();
  expect(screen.getByText("本地估算")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "关闭上下文用量" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
});

it.each([0, 240000])("shows %s tokens with a bounded ring", async (tokens) => {
  const user = userEvent.setup();
  render(<ContextRing status={{ ...status, tokens }} />);
  await user.click(screen.getByRole("button", { name: /上下文用量/ }));
  expect(screen.getByText(`${tokens === 0 ? 0 : 120}% 已用`)).toBeVisible();
  const progress = screen.getByRole("progressbar", { name: "上下文已用比例" });
  expect(progress).toHaveAttribute("aria-valuenow", tokens === 0 ? "0" : "100");
  expect(progress).toHaveAttribute(
    "aria-valuetext",
    expect.stringContaining(`${tokens === 0 ? 0 : 120}% 已用`),
  );
  const arc = screen
    .getByRole("button", { name: /上下文用量：/ })
    .querySelector("[stroke-dasharray]");
  expect(arc).toHaveAttribute(
    "stroke-dasharray",
    `${tokens === 0 ? 0 : 100} 100`,
  );
});

it("closes stale details when the route measurement becomes unavailable", async () => {
  const user = userEvent.setup();
  const view = render(<ContextRing status={status} />);
  await user.click(screen.getByRole("button", { name: /45%/ }));
  expect(screen.getByRole("dialog")).toBeVisible();
  view.rerender(<ContextRing />);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("button", { name: /暂无统计/ })).toBeVisible();
});

it("restores a persisted status and invalidates the entire snapshot on a route switch", async () => {
  const messages: Message[] = [
    {
      id: "a",
      role: "assistant",
      contentBlocks: [{ type: "context_status", status: localStatus }],
    },
  ];
  expect(
    latestContextStatus(JSON.parse(JSON.stringify(messages)), status.route),
  ).toEqual(localStatus);
  expect(latestContextStatus(messages, "other/chat:model")).toBeUndefined();
  const hook = renderHook(
    ({ route }: { route: string | null }) => useContextStatus(messages, route),
    { initialProps: { route: null as string | null } },
  );
  await waitFor(() => expect(hook.result.current).toEqual(localStatus));
  hook.rerender({ route: "other/chat:model" });
  expect(hook.result.current).toBeUndefined();
});

it("updates one hidden status without splitting streamed text or mutating history", () => {
  const historical: Message = {
    id: "u",
    role: "user",
    contentBlocks: [{ type: "text", text: "goal" }],
  };
  let messages: Message[] = [
    historical,
    { id: "a", role: "assistant", contentBlocks: [] },
  ];
  const hook = renderHook(() =>
    useChatStream((_session, update) => {
      messages = update(messages);
    }),
  );
  act(() => {
    const send = hook.result.current.applyStreamEvent;
    send(
      {
        type: "message.delta",
        runId: "r",
        messageId: "m",
        delta: "hello",
        timestamp: status.updatedAt,
      },
      "a",
      "s",
    );
    send(
      {
        type: "context.updated",
        runId: "r",
        status: localStatus,
        timestamp: status.updatedAt,
      },
      "a",
      "s",
    );
    send(
      {
        type: "message.delta",
        runId: "r",
        messageId: "m",
        delta: " world",
        timestamp: status.updatedAt,
      },
      "a",
      "s",
    );
    send(
      {
        type: "context.updated",
        runId: "r",
        status: { ...localStatus, tokens: 91000 },
        timestamp: status.updatedAt,
      },
      "a",
      "s",
    );
  });
  expect(messages[0]).toBe(historical);
  expect(messages[1]?.contentBlocks).toEqual([
    { type: "context_status", status: { ...localStatus, tokens: 91000 } },
    { type: "text", text: "hello world", sourceMessageId: "m" },
  ]);
});
