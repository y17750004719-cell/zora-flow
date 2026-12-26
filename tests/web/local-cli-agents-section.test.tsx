import { LocalCliAgentsSection } from "@/components/settings/local-cli-agents-section";
import {
  probeAgentRunner,
  updateAgentRunnerConfig,
} from "@/lib/agent-runners-api";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/hooks/use-agent-runners", () => ({
  useAgentRunners: () => ({
    codex: { enabled: false, config: { permissionMode: "safe" } },
  }),
}));

vi.mock("@/lib/agent-runners-api", () => ({
  fetchAgentRunnerRateLimits: vi.fn(),
  probeAgentRunner: vi.fn(async () => ({
    installed: true,
    authenticated: false,
    version: "codex-cli 1.0",
    models: [],
    loginCommand: "codex login",
  })),
  testAgentRunnerConnection: vi.fn(),
  updateAgentRunnerConfig: vi.fn(async () => ({})),
}));

afterEach(cleanup);

it("starts disabled, detects Codex, and rejects a relative directory", async () => {
  render(<LocalCliAgentsSection token="test" />);
  const toggle = screen.getByRole("switch", { name: "未启用" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(probeAgentRunner).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  await screen.findByText("codex-cli 1.0");
  expect(screen.getByRole("button", { name: "复制 codex login" })).toBeTruthy();
  fireEvent.click(screen.getByRole("switch", { name: "本地目录增强" }));
  const directory = screen.getByLabelText(/请填写绝对路径/);
  fireEvent.change(directory, { target: { value: "relative" } });
  fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
  await screen.findByText("请输入本地目录的绝对路径。");
  expect(updateAgentRunnerConfig).not.toHaveBeenCalled();
  fireEvent.change(directory, { target: { value: "/workspace" } });
  fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
  await waitFor(() =>
    expect(updateAgentRunnerConfig).toHaveBeenCalledWith("test", {
      enabled: true,
      permissionMode: "workspace",
      workspaceDir: "/workspace",
    }),
  );
  fireEvent.click(screen.getByRole("switch", { name: "未启用" }));
  fireEvent.click(screen.getByRole("switch", { name: "本地目录增强" }));
  const cleared = screen.getByLabelText(/请填写绝对路径/);
  fireEvent.change(cleared, { target: { value: "/workspace" } });
  fireEvent.change(cleared, { target: { value: "" } });
  fireEvent.click(screen.getByRole("switch", { name: "本地目录增强" }));
  fireEvent.click(screen.getByRole("button", { name: "保存配置" }));
  await waitFor(() =>
    expect(updateAgentRunnerConfig).toHaveBeenLastCalledWith("test", {
      enabled: true,
      permissionMode: "safe",
      workspaceDir: null,
    }),
  );
});
