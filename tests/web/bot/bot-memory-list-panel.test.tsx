import "@testing-library/jest-dom/vitest";
import { BotMemoryListPanel } from "@/components/bot/bot-memory-list-panel";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

afterEach(cleanup);

it("preserves the draft when saving fails and clears it on success", async () => {
  const add = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  render(
    <BotMemoryListPanel
      group={{ items: [], count: 40, limit: 40, overflow: 0 }}
      scope="global"
      add={add}
      edit={vi.fn()}
      remove={vi.fn()}
      move={vi.fn()}
      tidy={vi.fn()}
    />,
  );
  expect(screen.getByText(/已达到建议数量/)).toBeInTheDocument();
  const input = screen.getByLabelText("记忆内容");
  fireEvent.change(input, { target: { value: "喜欢留白" } });
  fireEvent.click(screen.getByRole("button", { name: "新增记忆" }));
  await waitFor(() => expect(add).toHaveBeenCalledTimes(1));
  expect(input).toHaveValue("喜欢留白");
  fireEvent.click(screen.getByRole("button", { name: "新增记忆" }));
  await waitFor(() => expect(input).toHaveValue(""));
});

it("edits and moves an existing global memory", async () => {
  const edit = vi.fn(async () => true);
  const move = vi.fn(async () => true);
  render(
    <BotMemoryListPanel
      group={{
        items: [
          {
            id: "mem_12345678",
            scope: "global",
            date: null,
            category: "fact",
            source: "manual",
            content: "旧内容",
          },
        ],
        count: 1,
        limit: 40,
        overflow: 0,
      }}
      scope="global"
      canvasId="canvas"
      add={vi.fn()}
      edit={edit}
      remove={vi.fn()}
      move={move}
      tidy={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "编辑" }));
  fireEvent.change(screen.getByLabelText("编辑记忆内容"), {
    target: { value: "新内容" },
  });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() =>
    expect(edit).toHaveBeenCalledWith("mem_12345678", "fact", "新内容"),
  );
  fireEvent.click(screen.getByRole("button", { name: "迁至项目" }));
  await waitFor(() => expect(move).toHaveBeenCalledWith("mem_12345678"));
});

it("filters categories and confirms deletion", async () => {
  const remove = vi.fn(async () => true);
  render(
    <BotMemoryListPanel
      group={{
        items: [
          {
            id: "mem_12345678",
            scope: "global",
            date: null,
            category: "fact",
            source: "manual",
            content: "事实条目",
          },
          {
            id: "mem_87654321",
            scope: "global",
            date: null,
            category: "aesthetic",
            source: "manual",
            content: "审美条目",
          },
        ],
        count: 2,
        limit: 40,
        overflow: 0,
      }}
      scope="global"
      add={vi.fn()}
      edit={vi.fn()}
      remove={remove}
      move={vi.fn()}
      tidy={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "审美偏好" }));
  expect(screen.queryByText("事实条目")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "删除" }));
  expect(remove).not.toHaveBeenCalled();
  const dialog = screen.getByRole("dialog");
  fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
  await waitFor(() => expect(remove).toHaveBeenCalledWith("mem_87654321"));
});

it("submits Enter only after IME composition ends", async () => {
  const add = vi.fn(async () => true);
  render(
    <BotMemoryListPanel
      group={{ items: [], count: 0, limit: 40, overflow: 0 }}
      scope="global"
      add={add}
      edit={vi.fn()}
      remove={vi.fn()}
      move={vi.fn()}
      tidy={vi.fn()}
    />,
  );
  const input = screen.getByLabelText("记忆内容");
  fireEvent.change(input, { target: { value: "喜欢留白" } });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect(add).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter", isComposing: false });
  await waitFor(() => expect(add).toHaveBeenCalledWith("fact", "喜欢留白"));
});
