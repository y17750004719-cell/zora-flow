import "@testing-library/jest-dom/vitest";
import { AgentModelSelector } from "@/components/agent-model-selector";
import { useAgentRunners } from "@/hooks/use-agent-runners";
import { fetchAcpModels } from "@/lib/agent-center-api";
import { setProviderAccountsOverview } from "@/lib/provider-accounts-store";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";

const fixtures = vi.hoisted(() => {
  const thinking = {
    supported: true,
    mode: "levels",
    efforts: ["low", "medium", "high", "xhigh"],
    defaultEffort: "default",
  };
  const builtin = {
    id: "local/chat:fixture",
    name: "Local Fixture",
    provider: "local",
    thinking,
  };
  const codex = {
    id: "codex-fixture",
    displayName: "Codex Fixture",
    thinking: {
      ...thinking,
      efforts: [...thinking.efforts, "max", "ultra", "persistent"],
      defaultEffort: "low",
    },
  };
  const gemini = { id: "gemini-fixture", displayName: "Gemini Fixture" };
  const probe = { authenticated: true, models: [codex] };
  return {
    builtin,
    codex,
    gemini,
    probe,
    thinking,
    fetchModels: vi.fn(async () => ({
      models: [builtin],
      defaultModel: builtin.id,
    })),
    probeAgentRunner: vi.fn(async () => probe),
  };
});

vi.mock("@/lib/server-api", () => ({ fetchModels: fixtures.fetchModels }));
vi.mock("@/components/settings/agent-center/agent-icon", () => ({
  AgentIcon: () => null,
}));
vi.mock("@/lib/agent-runners-api", () => ({
  fetchAgentRunners: vi.fn(async () => ({
    defaultEngine: "builtin",
    defaultReasoningEffort: "medium",
    runners: [
      { id: "codex", enabled: true, config: {}, probe: fixtures.probe },
    ],
  })),
  probeAgentRunner: fixtures.probeAgentRunner,
}));
vi.mock("@/lib/agent-center-api", () => ({
  fetchAgentCenter: vi.fn(async () => ({
    agents: [{ id: "gemini", config: { enabled: true } }],
    catalog: [{ id: "gemini", name: "Gemini" }],
  })),
  fetchAcpModels: vi.fn(async () => ({ models: [fixtures.gemini] })),
}));
vi.mock("@/lib/provider-accounts-api", () => ({
  fetchProviderAccounts: vi.fn(async () => ({
    providers: [
      {
        id: "codex",
        activeAccountId: "system",
        accounts: [{ id: "system" }, { id: "secondary", label: "备用账户" }],
      },
      {
        id: "gemini",
        activeAccountId: "system",
      },
    ],
  })),
}));

function Picker({ id }: { id: string }) {
  const runners = useAgentRunners("picker-fixture", {
    id,
    agentEngine: "builtin",
  });
  const active =
    runners.selectedEngine === "builtin"
      ? ({
          thinking: {
            supported: true,
            mode: "levels",
            efforts: ["low", "medium", "high", "xhigh"],
            defaultEffort: "default",
          },
        } as const)
      : runners.allExternalModels[runners.selectedEngine]?.find(
          ({ id }) => id === runners.externalModel,
        );
  return (
    <AgentModelSelector
      activeModelInfo={active}
      runners={runners}
      thinkingEffort={runners.sessionThinkingEffort ?? "default"}
    />
  );
}

afterEach(cleanup);

it("searches catalogs, refreshes both sources, and isolates model and effort by session", async () => {
  localStorage.clear();
  const user = userEvent.setup();
  const { rerender } = render(<Picker id="a" />);
  await user.click(
    await screen.findByRole("button", { name: /Local Fixture/ }),
  );
  const dialog = () =>
    within(screen.getByRole("dialog", { name: "智能体与模型" }));
  const tabs = dialog().getAllByRole("tab");
  expect(tabs[0]).toHaveAccessibleName("Zora 内置");
  expect(tabs[0]?.querySelector('[data-agent-icon="builtin"]')).toBeVisible();
  expect(dialog().getByRole("link", { name: "管理智能体" })).toHaveAttribute(
    "href",
    "/settings?tab=agents",
  );
  const search = dialog().getByRole("searchbox");
  await user.type(search, "fixture");
  expect(
    await dialog().findByRole("button", { name: "Gemini Fixture · Gemini" }),
  ).toBeVisible();
  expect(
    dialog().getByRole("button", { name: "Local Fixture · Zora 内置" }),
  ).toBeVisible();
  expect(
    dialog().getByRole("button", { name: "Codex Fixture · Codex" }),
  ).toBeVisible();
  await user.clear(search);
  await user.type(search, "codex");
  const codexTab = dialog().getByRole("tab", { name: "Codex" });
  expect(codexTab).toHaveAttribute("data-match", "true");
  expect(tabs[0]).toHaveAttribute("data-dim", "true");
  await user.click(dialog().getByRole("button", { name: "清空搜索" }));
  await user.click(codexTab);
  expect(
    dialog().queryByRole("button", { name: "账户" }),
  ).not.toBeInTheDocument();
  await user.click(dialog().getByRole("button", { name: "刷新模型" }));
  await waitFor(() =>
    expect(fixtures.probeAgentRunner).toHaveBeenCalledWith(
      "picker-fixture",
      true,
    ),
  );
  expect(fixtures.fetchModels).toHaveBeenCalledTimes(2);
  await user.click(dialog().getByRole("button", { name: "Codex Fixture" }));
  await user.click(
    screen.getByRole("button", { name: /Codex · Codex Fixture/ }),
  );
  expect(dialog().getByRole("slider")).toHaveAttribute("aria-valuetext", "低");
  fireEvent.keyDown(dialog().getByRole("slider"), { key: "End" });
  expect(dialog().getByRole("slider")).toHaveAttribute(
    "aria-valuetext",
    "持久",
  );
  await user.keyboard("{Escape}");
  rerender(<Picker id="b" />);
  expect(
    screen.getByRole("button", { name: "Zora 内置 · Local Fixture · 中" }),
  ).toBeVisible();
  rerender(<Picker id="a" />);
  await user.click(
    screen.getByRole("button", { name: "Codex · Codex Fixture · 持久" }),
  );
  expect(dialog().queryByText("备用账户")).not.toBeInTheDocument();
  expect(localStorage.getItem("zora:agent-model")).toBeNull();
  expect(localStorage.getItem("zora:agent-thinking-effort")).toBeNull();
});

it("reloads the ACP catalog for the active account with an older session binding", async () => {
  const session = {
    id: "old",
    agentEngine: "gemini",
    agentAccountId: "system",
  };
  renderHook(() => useAgentRunners("account-catalog-fixture", session));
  await waitFor(() =>
    expect(fetchAcpModels).toHaveBeenCalledWith(
      "account-catalog-fixture",
      "gemini",
      "system",
    ),
  );
  act(() => {
    setProviderAccountsOverview(
      "account-catalog-fixture",
      (previous) =>
        previous && {
          ...previous,
          providers: previous.providers.map((provider) =>
            provider.id === "gemini"
              ? { ...provider, activeAccountId: "secondary" }
              : provider,
          ),
        },
    );
  });
  await waitFor(() =>
    expect(fetchAcpModels).toHaveBeenCalledWith(
      "account-catalog-fixture",
      "gemini",
      "secondary",
    ),
  );
});
