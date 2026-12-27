import "@testing-library/jest-dom/vitest";
import { AssistantActivity } from "@/components/chat/assistant-activity";
import { render, screen } from "@testing-library/react";
import type { ToolBlock } from "@zora/shared";
import { expect, it } from "vitest";

it("separates memory mutations from the grouped topic read", () => {
  const tool = (toolName: string): ToolBlock => ({
    type: "tool",
    toolName,
    toolCallId: toolName,
    status: "completed",
    input: {},
    output: { summary: toolName },
  });
  render(
    <AssistantActivity
      running={false}
      steps={[
        tool("remember_fact"),
        tool("forget_fact"),
        tool("update_soul"),
        tool("read_memory_topic"),
      ]}
    />,
  );
  expect(screen.getByText(/已记入全局记忆/)).toBeInTheDocument();
  expect(screen.getByText("forget_fact")).toBeInTheDocument();
  expect(screen.getByText(/已更新灵魂/)).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "读取记忆主题" }),
  ).toBeInTheDocument();
});
