import "@testing-library/jest-dom/vitest";
import { ChatCanvasActionsProvider } from "@/components/chat/chat-canvas-actions-context";
import { RememberPreferencePopover } from "@/components/chat/remember-preference-popover";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
afterEach(cleanup);
const add = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock("@/lib/bot-api", () => ({ botApi: { addMemory: add } }));
it("requires confirmation before saving the editable preference", async () => {
  render(<RememberPreferencePopover text="初始内容" />);
  expect(add).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "记住这条偏好" }));
  fireEvent.change(screen.getByLabelText("偏好内容"), {
    target: { value: "喜欢留白" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存记忆" }));
  await waitFor(() =>
    expect(add).toHaveBeenCalledWith("local", {
      scope: "global",
      category: "aesthetic",
      content: "喜欢留白",
    }),
  );
  await waitFor(() =>
    expect(screen.queryByLabelText("偏好内容")).not.toBeInTheDocument(),
  );
});

it("cancels without writing a preference", () => {
  add.mockClear();
  render(<RememberPreferencePopover text="原文" />);
  fireEvent.click(screen.getByRole("button", { name: "记住这条偏好" }));
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(add).not.toHaveBeenCalled();
});

it("saves the chosen category to the current project", async () => {
  add.mockClear();
  render(
    <ChatCanvasActionsProvider
      value={{ sessionId: null, toolMessageIds: new Map(), canvasId: "canvas" }}
    >
      <RememberPreferencePopover text="偏好" />
    </ChatCanvasActionsProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "记住这条偏好" }));
  fireEvent.click(screen.getByRole("button", { name: "保存位置" }));
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: "当前项目" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "记忆分类" }));
  fireEvent.click(
    await screen.findByRole("menuitemradio", { name: "工作习惯" }),
  );
  fireEvent.click(screen.getByRole("button", { name: "保存记忆" }));
  await waitFor(() =>
    expect(add).toHaveBeenCalledWith("local", {
      scope: "project",
      canvasId: "canvas",
      category: "workflow",
      content: "偏好",
    }),
  );
});
