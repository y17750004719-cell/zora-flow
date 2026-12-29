import "@testing-library/jest-dom/vitest";
import { ChatInput } from "@/components/chat-input";
import { ToastProvider } from "@/components/toast";
import { useMessageQueue } from "@/hooks/use-message-queue";
import { useThinkingEffort } from "@/hooks/use-thinking-effort";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const picker = vi.hoisted(() => vi.fn((_props: unknown) => null));
vi.mock("@/components/agent-model-selector", () => ({
  AgentModelSelector: picker,
}));
vi.mock("@/components/image-model-preference", () => ({
  ImageModelPreferencePopover: () => null,
}));
vi.mock("@/hooks/use-breakpoint", () => ({
  useBreakpoint: () => "desktop",
}));

afterEach(cleanup);

function setup(streaming = true, isUploading = false) {
  const onSend = vi.fn();
  function Harness() {
    const messageQueue = useMessageQueue();
    return (
      <ToastProvider>
        <ChatInput
          streaming={streaming}
          messageQueue={messageQueue}
          onSend={onSend}
          isUploading={isUploading}
        />
        <output>{messageQueue.length}</output>
      </ToastProvider>
    );
  }
  render(<Harness />);
  const input = screen.getByRole("textbox");
  input.textContent = "next question";
  fireEvent.input(input);
  return { input, onSend };
}

describe("ChatInput queue shortcuts", () => {
  it("keeps the 300px toolbar compact with attachment, thinking, Stop and Send controls", () => {
    render(
      <div style={{ width: 300 }}>
        <ToastProvider>
          <ChatInput
            onSend={vi.fn()}
            onStop={vi.fn()}
            onAddFiles={vi.fn()}
            streaming
            activeModelInfo={{
              id: "gpt-5.2",
              name: "GPT-5.2",
              provider: "openai",
              thinking: {
                supported: true,
                mode: "levels",
                efforts: ["default", "high"],
                defaultEffort: "default",
              },
            }}
            thinkingEffort="default"
            onThinkingEffortChange={vi.fn()}
          />
        </ToastProvider>
      </div>,
    );
    const input = screen.getByRole("textbox");
    input.textContent = "next question";
    fireEvent.input(input);
    expect(screen.queryByRole("button", { name: /^思考强度/ })).toBeNull();
    expect(picker.mock.lastCall?.[0]).toEqual(
      expect.objectContaining({
        activeModelInfo: expect.objectContaining({ id: "gpt-5.2" }),
        thinkingEffort: "default",
        onThinkingEffortChange: expect.any(Function),
      }),
    );
    const ring = screen.getByRole("button", { name: "上下文用量：暂无统计" });
    expect(ring.parentElement).toHaveClass("@max-xs/chat-input:gap-0.5");
    expect(screen.getByTitle("Attach images")).toHaveClass("shrink-0");
    expect(
      screen.getByRole("button", { name: "设置偏好" }).parentElement,
    ).toHaveClass("shrink-0");
    expect(ring.nextElementSibling).toBe(
      screen.getByRole("button", { name: "Stop current task" }),
    );
    expect(
      screen.getByRole("button", { name: /^(?:Queue|Send) message$/ }),
    ).toBeInTheDocument();
  });

  it("starts with the default effort on the client and server when storage is empty", () => {
    function Preference() {
      const [value] = useThinkingEffort();
      return <output>{value}</output>;
    }
    expect(renderToString(<Preference />)).toContain(
      "<output>default</output>",
    );
    render(<Preference />);
    expect(screen.getByRole("status")).toHaveTextContent("default");
  });

  it("uses the selected effort after a failed storage write even when the old value is readable", () => {
    const key = "zora:agent-thinking-effort";
    localStorage.setItem(key, "low");
    function Harness() {
      const [value, choose] = useThinkingEffort();
      return (
        <button type="button" onClick={() => choose("high")}>
          {value}
        </button>
      );
    }
    const { unmount } = render(<Harness />);
    const set = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      });
    try {
      fireEvent.click(screen.getByRole("button", { name: "low" }));
      expect(localStorage.getItem(key)).toBe("low");
      expect(screen.getByRole("button", { name: "high" })).toBeInTheDocument();
      unmount();
      render(<Harness />);
      expect(screen.getByRole("button", { name: "high" })).toBeInTheDocument();
    } finally {
      set.mockRestore();
      const current = screen.queryByRole("button", { name: "high" });
      if (current) fireEvent.click(current);
      localStorage.removeItem(key);
    }
  });

  it("sends the quoted context and clears the reply target", () => {
    const onSend = vi.fn();
    const onCancelReply = vi.fn();
    render(
      <ToastProvider>
        <ChatInput
          onSend={onSend}
          replyTarget={{ author: "助手", text: "引用内容" }}
          onCancelReply={onCancelReply}
        />
      </ToastProvider>,
    );
    const input = screen.getByRole("textbox");
    input.textContent = "我的回复";
    fireEvent.input(input);
    fireEvent.click(screen.getByRole("button", { name: "Send message" }));
    expect(onSend).toHaveBeenCalledWith(
      expect.stringContaining("回复助手：\n> 引用内容"),
    );
    expect(onCancelReply).toHaveBeenCalledOnce();
  });

  it("keeps the context ring beside Send without submitting or changing the draft", async () => {
    const user = userEvent.setup();
    const { input, onSend } = setup(false);
    const ring = screen.getByRole("button", { name: "上下文用量：暂无统计" });
    expect(ring.nextElementSibling).toBe(
      screen.getByRole("button", { name: "Send message" }),
    );
    await user.click(ring);
    expect(screen.getByRole("dialog", { name: "上下文用量" })).toBeVisible();
    expect(input).toHaveTextContent("next question");
    expect(onSend).not.toHaveBeenCalled();
  });
  it.each(["Enter", "Tab"])("queues on %s while streaming", (key) => {
    const { input, onSend } = setup();
    fireEvent.keyDown(input, { key });
    expect(screen.queryByText(/Press Enter \/ Tab to send/)).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("1");
    expect(input).toBeEmptyDOMElement();
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key });
    expect(screen.getByRole("status")).toHaveTextContent("1");
  });
  it.each(["Enter", "Tab"])("sends immediately on %s when idle", (key) => {
    const { input, onSend } = setup(false);
    expect(screen.queryByText(/Press Enter \/ Tab to send/)).toBeNull();
    fireEvent.keyDown(input, { key });
    expect(onSend).toHaveBeenCalledWith("next question");
  });
  it("preserves composition, Shift+Enter and Shift+Tab", () => {
    const { input } = setup();
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
    fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
    expect(input).toHaveTextContent("next question");
    expect(screen.getByRole("status")).toHaveTextContent("0");
  });
  it("keeps the draft while attachments upload", () => {
    const { input } = setup(true, true);
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input).toHaveTextContent("next question");
    expect(screen.getByRole("status")).toHaveTextContent("0");
  });
  it("keeps a draft when the queue is full and ignores whitespace-only input", () => {
    const { input } = setup();
    input.textContent = "   ";
    fireEvent.input(input);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByRole("status")).toHaveTextContent("0");
    for (let i = 0; i < 11; i++) {
      input.textContent = `question ${i}`;
      fireEvent.input(input);
      fireEvent.keyDown(input, { key: "Enter" });
    }
    expect(screen.getByRole("status")).toHaveTextContent("10");
    expect(input).toHaveTextContent("question 10");
    expect(screen.getByText("Queue is full (10 messages)")).toBeInTheDocument();
  });
});

it("shows the Codex logo for native mode and ordinary settings for an unsupported engine", () => {
  localStorage.setItem(
    "zora:image-model-preference",
    JSON.stringify({ mode: "agent-native", models: [] }),
  );
  const runner = { selectedEngine: "codex" } as unknown as React.ComponentProps<
    typeof ChatInput
  >["agentRunners"];
  const view = render(
    <ToastProvider>
      <ChatInput onSend={vi.fn()} agentRunners={runner} />
    </ToastProvider>,
  );
  const button = screen.getByRole("button", { name: "Codex 原生生图" });
  expect(button).toHaveTextContent("");
  expect(button.querySelector('[style*="openai.svg"]')).toBeInTheDocument();
  view.rerender(
    <ToastProvider>
      <ChatInput
        onSend={vi.fn()}
        agentRunners={{ ...runner, selectedEngine: "builtin" } as typeof runner}
      />
    </ToastProvider>,
  );
  expect(screen.getByRole("button", { name: "设置偏好" })).toHaveTextContent(
    "",
  );
  view.unmount();
  localStorage.removeItem("zora:image-model-preference");
});
