import { AgentCenterSection } from "@/components/settings/agent-center/agent-center-section";
import {
  fetchAgentInstallStatus,
  operateAgent,
  updateAgentConfig,
} from "@/lib/agent-center-api";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
const fixture = vi.hoisted(() => ({
  refresh: vi.fn(),
  set: vi.fn(),
  overview: {
    defaultEngine: "builtin",
    defaultReasoningEffort: "default",
    globalPermissionMode: "safe",
    agents: [
      {
        id: "codex",
        config: {
          enabled: false,
          defaultReasoningEffort: "default",
          permissionMode: "inherit",
          activeAccountId: "system",
          accounts: [
            {
              id: "system",
              kind: "system",
              paused: false,
              createdAt: "1970-01-01T00:00:00.000Z",
            },
          ],
        },
      },
    ],
    catalog: [
      { id: "codex", name: "Codex", version: "1.0.0", distribution: {} },
      {
        id: "example",
        name: "Example",
        version: "1.0.0",
        distribution: { npx: { package: "example" } },
      },
    ],
    detections: [
      {
        id: "codex",
        sources: [
          {
            source: "native",
            executablePath: "/fixture/codex",
            updateAvailable: false,
          },
        ],
      },
      { id: "example", sources: [] },
    ],
  },
}));
vi.mock("@/hooks/use-agent-center", () => ({
  useAgentCenter: () => ({
    overview: fixture.overview,
    setOverview: fixture.set,
    refresh: fixture.refresh,
    error: "",
  }),
}));
vi.mock("@/lib/agent-center-api", () => ({
  fetchAgentInstallStatus: vi.fn(async () => ({ status: "installing" })),
  updateAgentConfig: vi.fn(async () => fixture.overview),
  updateAgentDefaults: vi.fn(),
  operateAgent: vi.fn(),
}));
vi.mock("@/components/settings/agent-center/agent-icon", () => ({
  AgentIcon: () => null,
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
it("enables detected agents and links to account management", async () => {
  const onAccounts = vi.fn();
  render(<AgentCenterSection token="fixture" onAccounts={onAccounts} />);
  expect(screen.getByText("1 已检测")).toBeTruthy();
  fireEvent.click(screen.getByRole("switch", { name: "启用 Codex" }));
  await waitFor(() =>
    expect(updateAgentConfig).toHaveBeenCalledWith("fixture", "codex", {
      enabled: true,
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "展开 Codex" }));
  fireEvent.click(screen.getByRole("button", { name: "管理账户与用量 →" }));
  expect(onAccounts).toHaveBeenCalledWith("codex");
  expect(screen.queryByText("CLI")).toBeNull();
});
it("filters the installable catalog", () => {
  render(<AgentCenterSection token="fixture" onAccounts={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("搜索智能体"), {
    target: { value: "missing" },
  });
  expect(screen.queryByText("Example")).toBeNull();
});

it("shows install progress and refreshes after completion", async () => {
  let finish: (() => void) | undefined;
  vi.mocked(operateAgent).mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  render(<AgentCenterSection token="fixture" onAccounts={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "安装" }));
  await waitFor(() =>
    expect(fetchAgentInstallStatus).toHaveBeenCalledWith("fixture", "example"),
  );
  expect(await screen.findByText("正在安装…")).toBeTruthy();
  finish?.();
  await waitFor(() => expect(fixture.refresh).toHaveBeenCalledWith(true));
});

it("rolls back the agent switch when saving fails", async () => {
  vi.mocked(updateAgentConfig).mockRejectedValueOnce(new Error("保存失败"));
  render(<AgentCenterSection token="fixture" onAccounts={vi.fn()} />);
  const toggle = screen.getByRole("switch", { name: "启用 Codex" });
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await screen.findByRole("alert");
  expect(toggle.getAttribute("aria-checked")).toBe("false");
});
