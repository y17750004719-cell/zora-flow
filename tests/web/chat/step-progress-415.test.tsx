import "@testing-library/jest-dom/vitest";
import { AssistantActivity } from "@/components/chat/assistant-activity";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

it("restores a neutral collapsible checklist and stops spinning after the turn", () => {
  const block = {
    type: "tool" as const,
    toolCallId: "turn-plan",
    toolName: "step_progress",
    status: "completed" as const,
    output: {
      steps: [
        { content: "第一步", status: "completed" },
        { content: "第二步", status: "in_progress" },
      ],
    },
  };
  const { container, rerender, unmount } = render(
    <AssistantActivity steps={[block]} running />,
  );
  const button = screen.getByRole("button", { name: /步骤进度 · 1\/2/ });
  expect(button).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(button);
  expect(screen.getByText("第一步")).toBeInTheDocument();
  expect(screen.getByLabelText("进行中")).toBeInTheDocument();
  expect(container.innerHTML).not.toMatch(/(?:bg|text)-(?:accent|primary)/);
  rerender(<AssistantActivity steps={[block]} running={false} />);
  expect(screen.getByLabelText("未完成")).toBeInTheDocument();
  expect(container.querySelector(".animate-spin")).toBeNull();
  unmount();
  const restored = JSON.parse(JSON.stringify(block));
  render(<AssistantActivity steps={[restored]} running={false} />);
  fireEvent.click(screen.getByRole("button", { name: /步骤进度 · 1\/2/ }));
  expect(screen.getByText("第二步")).toBeInTheDocument();
  expect(screen.getByLabelText("未完成")).toBeInTheDocument();
});

it("shows a compact Chinese collaboration action and details", () => {
  const block = {
    type: "tool" as const,
    toolCallId: "collab",
    toolName: "collab_agent",
    status: "completed" as const,
    input: { action: "spawnAgent", prompt: "检查画布", agents: ["agent-1"] },
    output: {
      status: "completed",
      states: [{ agent: "agent-1", status: "completed", summary: "已检查" }],
    },
  };
  render(<AssistantActivity steps={[block]} running={false} />);
  const button = screen.getByRole("button", { name: /启动子代理/ });
  expect(button).toHaveTextContent("检查画布");
  fireEvent.click(button);
  expect(screen.getByText("动作：启动子代理")).toBeInTheDocument();
  expect(screen.getByText("agent-1：已完成 · 已检查")).toBeInTheDocument();
});
