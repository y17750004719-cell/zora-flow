import "@testing-library/jest-dom/vitest";
import { BotSoulEditorPanel } from "@/components/bot/bot-soul-editor-panel";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);

it("counts UTF-8 bytes and blocks oversized soul saves", () => {
  render(
    <BotSoulEditorPanel
      soul={{
        content: "原文",
        bytes: 6,
        maxBytes: 4096,
        updatedAt: "now",
        personaPresetId: null,
      }}
      save={vi.fn()}
      preset={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
  fireEvent.change(screen.getByLabelText("灵魂说明"), {
    target: { value: "记".repeat(1366) },
  });
  expect(screen.getByText(/4098 \/ 4096 字节/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "创意总监" })).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "概念设定伙伴" }),
  ).toBeInTheDocument();
});

it("requires confirmation before applying a persona", async () => {
  const preset = vi.fn(async () => {});
  render(
    <BotSoulEditorPanel
      soul={{
        content: "原文",
        bytes: 6,
        maxBytes: 4096,
        updatedAt: "now",
        personaPresetId: null,
      }}
      save={vi.fn()}
      preset={preset}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "商业视觉摄影师" }));
  expect(preset).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "套用" }));
  await waitFor(() => expect(preset).toHaveBeenCalledWith("commercial-studio"));
});
