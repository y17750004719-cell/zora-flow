import { NativeChatQuestionCard } from "@/components/chat/native-chat-question-card";
import { NativeChatQuestionReceipt } from "@/components/chat/native-chat-question-receipt";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { UserQuestionRequest } from "@zora/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

const request: UserQuestionRequest = {
  questionId: "question-1",
  runId: "run-1",
  sessionId: "session-1",
  toolCallId: "tool-1",
  source: "builtin",
  createdAt: "2026-01-01T00:00:00.000Z",
  expiresAt: "2026-01-01T00:10:00.000Z",
  questions: [
    {
      id: "one",
      question: "选择风格",
      multiSelect: false,
      allowOther: true,
      options: [{ label: "简约（推荐）" }, { label: "复古" }],
    },
    {
      id: "two",
      question: "选择颜色",
      multiSelect: true,
      allowOther: true,
      options: [{ label: "黑" }, { label: "白" }],
    },
  ],
};
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("question card", () => {
  it("delays single selection, permits withdrawal and preserves drafts when collapsed", () => {
    vi.useFakeTimers();
    const answer = vi.fn().mockResolvedValue(undefined);
    render(
      <NativeChatQuestionCard request={request} connected onAnswer={answer} />,
    );
    expect(screen.getByText("推荐")).toBeTruthy();
    expect(screen.getByRole("button", { name: "简约 推荐" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /简约/ }));
    fireEvent.click(screen.getByRole("button", { name: /简约/ }));
    act(() => vi.advanceTimersByTime(200));
    expect(screen.getByText("选择风格")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /复古/ }));
    act(() => vi.advanceTimersByTime(199));
    expect(screen.getByText("选择风格")).toBeTruthy();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByText("选择颜色")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /白/ }));
    fireEvent.click(screen.getByRole("button", { name: /黑/ }));
    fireEvent.change(screen.getByLabelText("其他答案"), {
      target: { value: "红" },
    });
    fireEvent.click(screen.getByRole("button", { name: "折叠" }));
    fireEvent.click(screen.getByRole("button", { name: /展开/ }));
    expect(
      (screen.getByLabelText("其他答案") as HTMLTextAreaElement).value,
    ).toBe("红");
    fireEvent.click(screen.getByRole("button", { name: "提交" }));
    expect(answer).toHaveBeenCalledWith("submit", [
      { questionId: "one", selectedLabels: ["复古"] },
      { questionId: "two", selectedLabels: ["黑", "白"], otherText: "红" },
    ]);
  });
  it("supports keyboard selection and escape without triggering while composing", () => {
    vi.useFakeTimers();
    const answer = vi.fn().mockResolvedValue(undefined);
    const { container } = render(
      <NativeChatQuestionCard request={request} connected onAnswer={answer} />,
    );
    const root = container.querySelector('[tabindex="-1"]') as HTMLElement;
    fireEvent.keyDown(root, { key: "1" });
    act(() => vi.advanceTimersByTime(200));
    const input = screen.getByLabelText("其他答案");
    fireEvent.change(input, { target: { value: "绿色" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(answer).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.getByText(/展开/)).toBeTruthy();
  });
  it("notifies the sidebar when the card collapses and expands", () => {
    const onCollapsedChange = vi.fn();
    render(
      <NativeChatQuestionCard
        request={request}
        connected
        onAnswer={vi.fn().mockResolvedValue(undefined)}
        onCollapsedChange={onCollapsedChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "折叠" }));
    fireEvent.click(screen.getByRole("button", { name: /展开/ }));
    expect(onCollapsedChange.mock.calls).toEqual([[true], [false]]);
  });
  it("places a single question in the header", () => {
    render(
      <NativeChatQuestionCard
        request={{ ...request, questions: request.questions.slice(0, 1) }}
        connected
        onAnswer={vi.fn()}
      />,
    );
    expect(screen.getAllByText("选择风格")).toHaveLength(1);
    expect(screen.getByRole("region", { name: "选择风格" })).toBeTruthy();
  });
  it("selects a focused option with Enter and preserves caret navigation", () => {
    vi.useFakeTimers();
    render(
      <NativeChatQuestionCard request={request} connected onAnswer={vi.fn()} />,
    );
    const option = screen.getByRole("button", { name: /复古/ });
    fireEvent.keyDown(option, { key: "Enter" });
    expect(option.getAttribute("aria-pressed")).toBe("true");
    act(() => vi.advanceTimersByTime(200));
    const input = screen.getByLabelText("其他答案") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "红色" } });
    input.focus();
    input.setSelectionRange(1, 1);
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(document.activeElement).toBe(input);
  });
  it("scopes digit shortcuts to non-editable targets in the same chat pane", () => {
    vi.useFakeTimers();
    render(
      <>
        <div data-native-chat-root>
          <button type="button">历史消息</button>
          <input aria-label="队列编辑" />
          <div contentEditable aria-label="富文本编辑" />
          <NativeChatQuestionCard
            request={request}
            connected
            onAnswer={vi.fn()}
          />
        </div>
        <button type="button">画布</button>
      </>,
    );
    fireEvent.keyDown(screen.getByRole("button", { name: "画布" }), {
      key: "1",
    });
    fireEvent.keyDown(screen.getByLabelText("队列编辑"), { key: "1" });
    fireEvent.keyDown(screen.getByLabelText("富文本编辑"), { key: "1" });
    expect(screen.getByText("选择风格")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("button", { name: "历史消息" }), {
      key: "1",
    });
    act(() => vi.advanceTimersByTime(200));
    expect(screen.getByText("选择颜色")).toBeTruthy();
  });
  it("renders structured persisted answers and copies the quoted text", () => {
    const writeText = vi.fn();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const block = {
      type: "tool" as const,
      toolCallId: "tool-1",
      toolName: "ask_user",
      status: "running" as const,
      input: { questions: request.questions },
    };
    const { container, rerender } = render(
      <NativeChatQuestionReceipt block={block} />,
    );
    expect(screen.getByText("等待你的选择…")).toBeTruthy();
    rerender(
      <NativeChatQuestionReceipt
        block={{
          ...block,
          status: "completed",
          output: {
            status: "answered",
            answers: [
              { questionId: "one", selectedLabels: ["复古"] },
              {
                questionId: "two",
                selectedLabels: ["黑", "白"],
                otherText: "红",
              },
            ],
          },
        }}
      />,
    );
    expect(screen.getByText("已向你确认 · 2 题")).toBeTruthy();
    expect(
      container.querySelector('[data-message-role="user"]')?.textContent,
    ).toContain("选择颜色：黑、白、红");
    expect(container.querySelector('[class*="border-l"]')).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "复制用户消息" }));
    expect(writeText).toHaveBeenCalledWith(
      "选择风格：复古\n选择颜色：黑、白、红",
    );
    rerender(
      <NativeChatQuestionReceipt
        block={{
          ...block,
          status: "completed",
          output: {
            status: "answered",
            answers: [{ questionId: "one", selectedLabels: [], skipped: true }],
          },
        }}
      />,
    );
    expect(screen.getByText("已跳过")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /复制用户消息/ })).toBeNull();
    rerender(
      <NativeChatQuestionReceipt
        block={{ ...block, status: "completed", output: { status: "timeout" } }}
      />,
    );
    expect(screen.getByText("等待超时")).toBeTruthy();
    rerender(
      <NativeChatQuestionReceipt
        block={{ ...block, status: "completed", outputSummary: "已停止生成。" }}
      />,
    );
    expect(screen.getByText("已取消")).toBeTruthy();
  });
  it("renders a single free-text answer and normalizes its question", () => {
    const block = {
      type: "tool" as const,
      toolCallId: "tool-single",
      toolName: "ask_user",
      status: "completed" as const,
      input: {
        questions: [{ ...request.questions[0], question: "选择\n  风格" }],
      },
      output: {
        status: "answered",
        answers: [{ questionId: "one", selectedLabels: [], otherText: "手绘" }],
      },
    };
    const { container } = render(<NativeChatQuestionReceipt block={block} />);
    expect(screen.getByText("已向你确认 · 选择 风格")).toBeTruthy();
    expect(screen.getByText("手绘")).toBeTruthy();
    expect(
      container.querySelector('[data-message-role="user"]')?.textContent,
    ).toBe("手绘");
    fireEvent.click(screen.getByRole("button", { name: "复制用户消息" }));
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith("手绘");
    expect(container.querySelector('[class*="border-l"]')).toBeNull();
  });
  it("submits all skipped questions distinctly from cancellation", () => {
    const onAnswer = vi.fn().mockResolvedValue(undefined);
    render(
      <NativeChatQuestionCard
        request={{ ...request, questions: request.questions.slice(0, 1) }}
        connected
        onAnswer={onAnswer}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "跳过" }));
    expect(onAnswer).toHaveBeenCalledWith("submit", [
      { questionId: "one", selectedLabels: [], skipped: true },
    ]);
  });
});
