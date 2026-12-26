import { AgentModelSelector } from "@/components/agent-model-selector";
import { MessageQueueRecovery } from "@/components/message-queue-recovery";
import { useAgentRunners } from "@/hooks/use-agent-runners";
import {
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/hooks/use-agent-model", () => ({
  useAgentModel: () => ({
    activeModel: null,
    models: [],
    defaultModelUnavailable: true,
    setModel: vi.fn(),
  }),
}));
vi.mock("@/lib/agent-center-api", () => ({
  fetchAgentCenter: vi.fn(async () => ({
    agents: [{ id: "claude-acp", config: { enabled: false } }],
    catalog: [{ id: "claude-acp", name: "Claude Agent" }],
  })),
}));
vi.mock("@/lib/agent-runners-api", () => ({
  fetchAgentRunners: vi.fn(async () => ({ runners: [] })),
}));
vi.mock("@/lib/provider-accounts-api", () => ({
  fetchProviderAccounts: vi.fn(async () => ({ providers: [] })),
}));

afterEach(cleanup);

it("waits for the catalog before reporting a disabled ACP engine by name", async () => {
  const { result } = renderHook(() =>
    useAgentRunners("fixture", { id: "session", agentEngine: "claude-acp" }),
  );
  expect(result.current.disabledSessionEngine).toBe(false);
  await waitFor(() => expect(result.current.disabledSessionEngine).toBe(true));
  expect(result.current.selectedEngine).toBe("builtin");
  expect(result.current.requestedEngineName).toBe("Claude Agent");
});

it("renders the existing picker without an engine control when Codex is disabled", () => {
  render(<AgentModelSelector />);
  fireEvent.click(
    screen.getByRole("button", { name: /^(?:Zora 内置|Codex|Gemini) ·/ }),
  );
  expect(screen.queryByRole("tab", { name: "Codex" })).toBeNull();
  expect(screen.getByText("自动（工作区默认）")).toBeTruthy();
});

it("shows Codex and links to settings when the CLI is unauthenticated", () => {
  const selectEngine = vi.fn();
  const runners: ReturnType<typeof useAgentRunners> = {
    overview: undefined,
    token: undefined,
    allExternalModels: {},
    refreshCatalog: vi.fn(),
    defaultModelFor: vi.fn(),
    builtinModel: undefined,
    sessionThinkingEffort: undefined,
    selectEffort: vi.fn(),
    enabledAgents: [],
    discoveredModels: [],
    accountProvider: undefined,
    selectedAccount: undefined,
    selectedEngine: "codex",
    requestedEngine: "codex",
    requestedEngineName: "Codex",
    externalModel: undefined,
    disabledSessionEngine: false,
    hasEnabledExternalRunners: true,
    selectEngine,
    codex: {
      id: "codex",
      displayName: "Codex",
      description: "",
      enabled: true,
      config: {
        enabled: true,
        permissionMode: "safe",
        defaultReasoningEffort: "default",
      },
      probe: {
        installed: true,
        authenticated: false,
        models: [],
        probedAt: new Date().toISOString(),
      },
    },
  };
  render(<AgentModelSelector runners={runners} />);
  fireEvent.click(
    screen.getByRole("button", { name: /^(?:Zora 内置|Codex|Gemini) ·/ }),
  );
  expect(screen.getByRole("button", { name: "跟随智能体默认" })).toBeTruthy();
  expect(
    screen.getByRole("link", { name: "管理智能体" }).getAttribute("href"),
  ).toBe("/settings?tab=agents");
  fireEvent.click(screen.getByRole("tab", { name: "Zora 内置" }));
  expect(selectEngine).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "自动（工作区默认）" }));
  expect(selectEngine).toHaveBeenCalledWith("builtin", undefined);
  expect(screen.queryByRole("alert")).toBeNull();
  cleanup();
  render(
    <AgentModelSelector runners={{ ...runners, selectedEngine: "builtin" }} />,
  );
  fireEvent.click(
    screen.getByRole("button", { name: /^(?:Zora 内置|Codex|Gemini) ·/ }),
  );
  expect(screen.getByRole("tab", { name: "Codex" })).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("默认模型不可用");
  expect(document.querySelector('[class~="z-[9999]"]')).toBeTruthy();
});

it("shows the exact failure and prevents fallback without an available model", () => {
  const action = vi.fn();
  render(
    <MessageQueueRecovery
      busy={false}
      recovery={{
        paused: true,
        retry: vi.fn(),
        skip: vi.fn(),
        clear: vi.fn(),
        codexFailure: "Codex 额度已用尽，今日 23:02 重置。",
        continueWithBuiltin: action,
        hasBuiltinModel: false,
      }}
    />,
  );
  expect(screen.getByText("Codex 额度已用尽，今日 23:02 重置。")).toBeTruthy();
  const fallback = screen.getByRole("button", { name: "切回 Zora 内置继续" });
  expect(fallback).toHaveProperty("disabled", true);
  fireEvent.click(fallback);
  expect(action).not.toHaveBeenCalled();
});

it("lists models discovered from the selected ACP agent", () => {
  const selectEngine = vi.fn();
  const runners: ReturnType<typeof useAgentRunners> = {
    overview: undefined,
    token: undefined,
    allExternalModels: {},
    refreshCatalog: vi.fn(),
    defaultModelFor: vi.fn(),
    builtinModel: undefined,
    sessionThinkingEffort: undefined,
    selectEffort: vi.fn(),
    codex: undefined,
    enabledAgents: [
      {
        id: "gemini",
        name: "Gemini",
        config: {
          enabled: true,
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
    discoveredModels: [{ id: "gemini-fixture", displayName: "Gemini Fixture" }],
    accountProvider: undefined,
    selectedAccount: "system",
    selectedEngine: "gemini",
    requestedEngine: "gemini",
    requestedEngineName: "Gemini CLI",
    disabledSessionEngine: false,
    externalModel: undefined,
    hasEnabledExternalRunners: true,
    selectEngine,
  };
  render(<AgentModelSelector runners={runners} />);
  fireEvent.click(
    screen.getByRole("button", { name: /^(?:Zora 内置|Codex|Gemini) ·/ }),
  );
  fireEvent.click(screen.getByText("Gemini Fixture"));
  expect(selectEngine).toHaveBeenCalledWith("gemini", "gemini-fixture");
});
