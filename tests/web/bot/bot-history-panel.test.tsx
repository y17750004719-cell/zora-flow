import "@testing-library/jest-dom/vitest";
import { BotHistoryPanel } from "@/components/bot/bot-history-panel";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({
  snapshot: vi.fn(async () => ({ meta: {}, files: { "SOUL.md": "历史内容" } })),
  restore: vi.fn(async () => ({})),
}));
vi.mock("@/lib/bot-api", () => ({ botApi: api }));
it("previews a snapshot and confirms recovery before refreshing", async () => {
  const refresh = vi.fn(async () => {});
  render(
    <BotHistoryPanel
      token="local"
      snapshots={[
        {
          id: "snap",
          createdAt: "2026-01-01T00:00:00Z",
          action: "apply_preset",
          scope: "soul",
          summary: "预设前",
        },
      ]}
      refresh={refresh}
      report={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "预览" }));
  expect(await screen.findByText("历史内容")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "恢复" }));
  expect(api.restore).not.toHaveBeenCalled();
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "恢复" }),
  );
  await waitFor(() =>
    expect(api.restore).toHaveBeenCalledWith("local", "snap"),
  );
  await waitFor(() => expect(refresh).toHaveBeenCalled());
});
