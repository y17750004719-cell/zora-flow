import "@testing-library/jest-dom/vitest";
import { BotQuickDrawer } from "@/components/chat/bot-quick-drawer";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);
const received = vi.hoisted(() => vi.fn());
vi.mock("@/components/bot/zora-bot-settings-section", () => ({
  botSettingsTitles: { soul: "灵魂" },
  ZoraBotSettingsSection: (props: unknown) => {
    received(props);
    return <div>共享设置</div>;
  },
}));
it("shows shared settings with canvas context and closes", () => {
  const close = vi.fn();
  const focus = vi.fn();
  const images: never[] = [];
  render(
    <BotQuickDrawer
      token="local"
      canvasId="canvas"
      images={images}
      onClose={close}
      onFocusCanvasNode={focus}
    />,
  );
  expect(screen.getByText("共享设置")).toBeInTheDocument();
  expect(received).toHaveBeenCalledWith(
    expect.objectContaining({
      token: "local",
      initialCanvasId: "canvas",
      images,
      onFocusCanvasNode: focus,
    }),
  );
  expect(
    screen.getByRole("link", { name: "打开完整 Zora 助手设置" }),
  ).toHaveAttribute("href", "/settings?tab=agent");
  const back = screen.getByRole("button", { name: "返回对话" });
  expect(back).toHaveAttribute("title", "返回对话");
  fireEvent.click(back);
  expect(close).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("button", { name: "对话" }));
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  expect(close).toHaveBeenCalledTimes(3);
});
