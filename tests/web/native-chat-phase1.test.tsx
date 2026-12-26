import {
  distanceFromBottom,
  isNearBottom,
  nextFollowingEnd,
  shouldShowJumpToLatest,
} from "@/components/chat/native-chat-autoscroll";
import { NativeChatCodeBlock } from "@/components/chat/native-chat-code-block";
import { highlightCode } from "@/components/chat/native-chat-code-highlight";
import { NativeChatJumpToLatest } from "@/components/chat/native-chat-jump-to-latest";
import { NativeChatMessageActions } from "@/components/chat/native-chat-message-actions";
import { NativeChatNoticeRow } from "@/components/chat/native-chat-notice-row";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

describe("native chat phase 1", () => {
  it("tracks bottom thresholds and re-locks near the end", () => {
    expect(
      distanceFromBottom({
        scrollTop: 452,
        scrollHeight: 1000,
        clientHeight: 500,
      }),
    ).toBe(48);
    expect(isNearBottom(48)).toBe(true);
    expect(shouldShowJumpToLatest(49)).toBe(true);
    expect(nextFollowingEnd(3, false)).toBe(true);
    expect(nextFollowingEnd(50, false)).toBe(false);
  });

  it("jumps to latest when clicked and renders code controls", () => {
    const onJump = vi.fn();
    render(
      <>
        <NativeChatJumpToLatest visible onJump={onJump} />
        <NativeChatCodeBlock code="const x = 1" language="ts" />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "回到底部" }));
    expect(onJump).toHaveBeenCalledOnce();
    expect(screen.getByText("ts")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "换行" }));
    expect(screen.getByRole("button", { name: "取消换行" })).toBeTruthy();
  });

  it("highlights safely and preserves source text for supported and unknown languages", () => {
    const source = '{"key": "<img onerror=evil>", "count": 12}';
    const tokens = highlightCode(source, "json");
    expect(tokens.map((token) => token.text).join("")).toBe(source);
    expect(tokens.find((token) => token.text === '"key"')?.kind).toBe("key");
    expect(highlightCode(source, "unknown")).toEqual([{ text: source }]);
    const { container } = render(
      <NativeChatCodeBlock code={source} language="json" />,
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("code")?.textContent).toBe(source);
  });

  it("uses message actions without replacing existing draft callback", () => {
    const onQuote = vi.fn();
    const onRetry = vi.fn();
    render(
      <NativeChatMessageActions
        text="answer"
        onQuote={onQuote}
        onRetry={onRetry}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "引用回复" }));
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(onQuote).toHaveBeenCalledOnce();
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("scrolls to the current assistant message rather than the conversation start", () => {
    const scrollIntoView = vi.fn();
    const { container } = render(
      <div data-message-role="assistant">
        <NativeChatMessageActions text="answer" />
      </div>,
    );
    const message = container.querySelector(
      "[data-message-role=assistant]",
    ) as HTMLElement;
    message.scrollIntoView = scrollIntoView;
    fireEvent.click(within(message).getByRole("button", { name: "回到顶部" }));
    expect(scrollIntoView).toHaveBeenCalledWith({
      behavior: "smooth",
      block: "start",
    });
  });

  it("renders centered summary notice and expands its detail", () => {
    render(
      <NativeChatNoticeRow
        title="较早对话已整理为摘要"
        detail="summary detail"
      />,
    );
    expect(screen.getByText("较早对话已整理为摘要")).toBeTruthy();
    fireEvent.click(screen.getByText("较早对话已整理为摘要"));
    expect(screen.getByText("summary detail")).toBeTruthy();
  });
});
