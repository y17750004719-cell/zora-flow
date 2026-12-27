import "@testing-library/jest-dom/vitest";
import { BotTopicFilesPanel } from "@/components/bot/bot-topic-files-panel";
import { ApiApplicationError } from "@/lib/server-api/client";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
const api = vi.hoisted(() => ({ topic: vi.fn() }));
vi.mock("@/lib/bot-api", () => ({ botApi: api }));

it("keeps a new topic editable when its name is archive", () => {
  render(
    <BotTopicFilesPanel
      token="token"
      topics={[]}
      refresh={vi.fn()}
      report={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "新建主题" }));
  const input = screen.getByLabelText("主题名称");
  fireEvent.change(input, { target: { value: "archive" } });
  expect(input).toBeEnabled();
  expect(screen.getByRole("button", { name: "保存" })).toBeInTheDocument();
});

it("opens a missing archive as empty and read only", async () => {
  api.topic.mockRejectedValueOnce(
    new ApiApplicationError("topic_not_found", "主题不存在", 404),
  );
  const report = vi.fn();
  render(
    <BotTopicFilesPanel
      token="token"
      topics={[]}
      refresh={vi.fn()}
      report={report}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "查看归档" }));
  await waitFor(() =>
    expect(screen.getByLabelText("主题内容")).toHaveAttribute("readonly"),
  );
  expect(screen.getByLabelText("主题名称")).toBeDisabled();
  expect(report).not.toHaveBeenCalled();
});
