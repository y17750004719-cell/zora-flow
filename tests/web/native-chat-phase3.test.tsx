import { NativeChatPickerPopover } from "@/components/chat/native-chat-picker-popover";
import { NativeChatQueueTray } from "@/components/chat/native-chat-queue-tray";
import { NativeChatReplyStrip } from "@/components/chat/native-chat-reply-strip";
import { NativeChatSelectionQuote } from "@/components/chat/native-chat-selection-quote";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

describe("native chat phase 3", () => {
  it("renders and cancels reply strip", () => {
    const onCancel = vi.fn();
    render(
      <NativeChatReplyStrip
        target={{ author: "助手", text: "摘录" }}
        onCancel={onCancel}
      />,
    );
    expect(screen.getByText(/助手/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "取消引用" }));
    expect(onCancel).toHaveBeenCalledOnce();
  });
  it("places selection quotes inside the viewport and below a top-edge selection", () => {
    const rect = { left: 1, top: 4, bottom: 18, width: 20 };
    const selection = {
      toString: () => "摘录",
      rangeCount: 1,
      anchorNode: document.body,
      getRangeAt: () => ({ getBoundingClientRect: () => rect }),
      removeAllRanges: vi.fn(),
    };
    const getSelection = vi
      .spyOn(window, "getSelection")
      .mockReturnValue(selection as unknown as Selection);
    const measure = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ width: 112 } as DOMRect);
    const viewportWidth = vi
      .spyOn(document.documentElement, "clientWidth", "get")
      .mockReturnValue(1000);
    try {
      render(<NativeChatSelectionQuote onQuote={vi.fn()} />);
      fireEvent.mouseUp(document);
      const button = screen.getByRole("button", { name: "引用到输入框" });
      expect(button.style.left).toBe("64px");
      expect(button.style.top).toBe("26px");
      expect(button.className).not.toContain("-translate-y-full");
      expect(button.className).toContain("w-max");
      expect(button.className).toContain("whitespace-nowrap");
      rect.left = window.innerWidth;
      fireEvent.mouseUp(document);
      expect(button.style.left).toBe("936px");
    } finally {
      getSelection.mockRestore();
      measure.mockRestore();
      viewportWidth.mockRestore();
    }
  });
  it("supports queue edit, front, cancel and interruption callbacks", () => {
    const queue = [
      {
        id: "q1",
        text: "first",
        status: "pending",
        queuedAt: new Date(),
        contentBlocks: [],
        attachments: [],
      },
      {
        id: "q2",
        text: "second",
        status: "pending",
        queuedAt: new Date(),
        contentBlocks: [],
        attachments: [],
      },
    ] as never[];
    const onRemove = vi.fn();
    const onFront = vi.fn();
    const onEdit = vi.fn();
    const onInterrupt = vi.fn();
    render(
      <NativeChatQueueTray
        queue={queue}
        onRemove={onRemove}
        onPromoteToFront={onFront}
        onEdit={onEdit}
        onInterruptAndSend={onInterrupt}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "待发送 (2)" }));
    fireEvent.click(screen.getByRole("button", { name: "编辑待发送消息 1" }));
    fireEvent.click(screen.getByRole("button", { name: "插队待发送消息 1" }));
    fireEvent.click(
      screen.getByRole("button", { name: "中断并发送待发送消息 1" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "取消待发送消息 1" }));
    expect(onEdit).toHaveBeenCalledWith("q1");
    expect(onFront).toHaveBeenCalledWith("q1");
    expect(onInterrupt).toHaveBeenCalledWith("q1");
    expect(onRemove).toHaveBeenCalledWith("q1");
  });
  it("exposes picker portal metadata and neutral bottom clearance", () => {
    render(
      <NativeChatPickerPopover>
        <button type="button">选项</button>
      </NativeChatPickerPopover>,
    );
    const portal = document.querySelector(
      "[data-native-chat-portal]",
    ) as HTMLElement;
    expect(portal).toBeTruthy();
    expect(portal.className).toContain("z-[9990]");
    expect(portal.className).toContain("native-chat-scope");
  });
});
