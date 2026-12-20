import "@testing-library/jest-dom/vitest";
import {
  AgentActivity,
  AgentActivityContent,
  AgentActivityHeader,
  type AgentActivityStatus,
  AgentActivityTitle,
} from "@/components/ui/motif/agent-activity";
import { LoadingState } from "@/components/ui/motif/loading-state";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Activity({
  label,
  running,
  status,
  steps = true,
}: {
  label?: string;
  running: boolean;
  status?: AgentActivityStatus;
  steps?: boolean;
}) {
  return (
    <AgentActivity
      running={running}
      startedAt={Date.now() - 4200}
      duration={4}
      status={status}
    >
      <AgentActivityHeader>
        <AgentActivityTitle label={label} />
      </AgentActivityHeader>
      {steps && <AgentActivityContent>正在规划</AgentActivityContent>}
    </AgentActivity>
  );
}

it("automatically opens while running and freezes on cancellation", () => {
  vi.useFakeTimers();
  const { rerender } = render(<Activity running label="正在读取图片" />);
  const button = screen.getByRole("button", { name: "正在读取图片" });
  const logo = button.querySelector("span.animate-logo-float");
  expect(logo).toHaveAttribute("aria-hidden", "true");
  expect(logo?.querySelector("svg")).toBeInTheDocument();
  expect(button.querySelector('[data-slot="loading-state-mark"]')).toBeNull();
  expect(button).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByText("4.2s")).toBeInTheDocument();
  vi.advanceTimersByTime(100);
  expect(screen.getByText("4.3s")).toBeInTheDocument();
  rerender(<Activity running={false} status="canceled" />);
  expect(
    screen.getByRole("button", { name: "已取消 · 用时 4s" }),
  ).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByText("4.3s")).toBeNull();
  rerender(<Activity running steps={false} />);
  expect(screen.queryByRole("button")).toBeNull();
});

it("preserves manual expansion when the run completes", () => {
  const { rerender } = render(<Activity running />);
  fireEvent.click(screen.getByRole("button"));
  fireEvent.click(screen.getByRole("button"));
  rerender(<Activity running={false} />);
  expect(
    screen.getByRole("button", { name: "已完成 · 用时 4s" }),
  ).toHaveAttribute("aria-expanded", "true");
});

it("removes the title's status role when the run completes", () => {
  const { container, rerender } = render(<Activity running />);
  const titleSelector = '[data-slot="agent-activity-title"]';
  const runningTitle = container.querySelector(titleSelector);
  expect(runningTitle).toHaveAttribute("role", "status");

  rerender(<Activity running={false} />);
  expect(container.querySelector(titleSelector)).not.toHaveAttribute(
    "role",
    "status",
  );
});

it("identifies the default LoadingState status slot", () => {
  render(<LoadingState>思考中</LoadingState>);
  const state = screen.getByRole("status");
  expect(state).toHaveAttribute("data-slot", "loading-state");
});

it.each([
  ["done", "已完成"],
  ["canceled", "已取消"],
  ["failed", "已中断"],
] as const)("shows a static Zora logo when %s", (status, label) => {
  render(<Activity running={false} status={status} />);
  const button = screen.getByRole("button", { name: `${label} · 用时 4s` });
  const title = button.querySelector('[data-slot="agent-activity-title"]');
  expect(
    title?.firstElementChild?.matches(
      'svg[data-slot="agent-activity-mark"][aria-hidden="true"]',
    ),
  ).toBe(true);
  expect(button.querySelector(".animate-logo-float")).toBeNull();
});

it("shows a static Zora logo while running with reduced motion", () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)",
  }));
  render(<Activity running />);
  const button = screen.getByRole("button", { name: "思考中" });
  expect(
    button.querySelector('svg[data-slot="agent-activity-mark"]'),
  ).toHaveAttribute("aria-hidden", "true");
  expect(button.querySelector(".animate-logo-float")).toBeNull();
  expect(button.querySelector('[data-slot="loading-state-mark"]')).toBeNull();
});
