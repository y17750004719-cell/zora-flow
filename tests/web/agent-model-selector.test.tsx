// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentModelSelector } from "@/components/agent-model-selector";
import type { useAgentRunners } from "@/hooks/use-agent-runners";

const fetchModels = vi.hoisted(() => vi.fn());
vi.mock("@/lib/server-api", () => ({ fetchModels }));

const models = [
  { id: "google:gemini-2.5-pro", name: "Gemini 2.5 Pro", provider: "google" },
  {
    id: "change2pro/responses:gpt-6-sol",
    name: "gpt-6-sol",
    model: "gpt-6-sol",
    provider: "change2pro",
    providerId: "change2pro",
    connectionId: "chat-responses",
    protocol: "responses",
  },
  ...["deepseek", "backup"].map((connectionId) => ({
    id: `beeapi/${connectionId}:deepseek-v4.1-flash`,
    name: `DeepSeek ${connectionId}`,
    model: "deepseek-v4.1-flash",
    provider: "beeapi",
    providerId: "beeapi",
    connectionId,
    protocol: "responses",
  })),
];

describe("AgentModelSelector", () => {
  beforeEach(() => {
    localStorage.clear();
    fetchModels.mockResolvedValue({ models });
  });
  afterEach(cleanup);

  it.each(["Gemini 2.5 Pro", "gpt-6-sol", "DeepSeek deepseek"])(
    "shows the chosen model and highlights only %s after selecting and remounting",
    async (name) => {
      const user = userEvent.setup();
      const { unmount } = render(<AgentModelSelector />);
      await user.click(screen.getByRole("button", { name: /^Zora 内置 ·/ }));
      await user.click(await screen.findByRole("button", { name }));
      const trigger = screen.getByRole("button", { name: /^Zora 内置 ·/ });
      expect(trigger).toHaveTextContent(name);
      expect(
        trigger.querySelector('[data-agent-icon="builtin"]'),
      ).toBeInTheDocument();
      unmount();

      render(<AgentModelSelector />);
      await user.click(screen.getByRole("button", { name: /^Zora 内置 ·/ }));
      const selected = await screen.findByRole("button", {
        name,
      });
      expect(selected).toHaveAttribute("aria-pressed", "true");
      expect(selected.querySelector("svg")).not.toHaveClass("invisible");
      for (const other of models.filter((model) => model.name !== name)) {
        const button = screen.getByRole("button", {
          name: other.name,
        });
        expect(button).toHaveAttribute("aria-pressed", "false");
        expect(button.querySelector("svg")).toHaveClass("invisible");
      }
    },
  );
  it("searches custom routes, shows the thinking label, and restores Auto", async () => {
    const user = userEvent.setup();
    fetchModels.mockResolvedValueOnce({
      models: models.map((model) => ({
        ...model,
        thinking:
          model.name === "gpt-6-sol"
            ? {
                supported: true,
                mode: "levels",
                efforts: ["medium"],
                defaultEffort: "default",
              }
            : undefined,
      })),
    });
    render(<AgentModelSelector compact />);
    await user.click(screen.getByRole("button", { name: /^Zora 内置 ·/ }));
    const search = await screen.findByRole("searchbox", {
      name: "搜索所有模型和智能体...",
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "工作区默认模型不可用",
    );
    await user.type(search, "change2pro");
    expect(
      screen.queryByRole("button", { name: "Gemini 2.5 Pro" }),
    ).not.toBeInTheDocument();
    const thinking = screen.getByRole("button", { name: /^gpt-6-sol/ });
    await user.click(thinking);
    expect(
      screen.getByRole("button", { name: "Zora 内置 · gpt-6-sol · 中" }),
    ).toBeVisible();
    expect(localStorage.getItem("zora:agent-model")).toContain("gpt-6-sol");
    await user.click(screen.getByRole("button", { name: /^Zora 内置 ·/ }));
    await user.click(
      screen.getByRole("button", { name: "自动（工作区默认）" }),
    );
    expect(localStorage.getItem("zora:agent-model")).toBeNull();
    await user.click(screen.getByRole("button", { name: /^Zora 内置 ·/ }));
    expect(
      screen.getByRole("button", { name: "自动（工作区默认）" }),
    ).toHaveAttribute("aria-pressed", "true");
  });
  it("refreshes enabled external runners from the builtin pane and global search", async () => {
    const user = userEvent.setup();
    const refreshCatalog = vi.fn(async () => {});
    const runners = {
      token: "fixture",
      codex: { enabled: true, probe: { models: [] } },
      enabledAgents: [
        { id: "claude-acp", name: "Claude", config: { enabled: true } },
      ],
      allExternalModels: {},
      selectedEngine: "builtin",
      refreshCatalog,
    } as unknown as ReturnType<typeof useAgentRunners>;
    render(<AgentModelSelector runners={runners} />);
    await user.click(screen.getByRole("button", { name: /^Zora 内置 ·/ }));
    await user.click(screen.getByRole("button", { name: "刷新模型" }));
    expect(refreshCatalog).toHaveBeenCalledWith("codex");
    expect(refreshCatalog).toHaveBeenCalledWith("claude-acp");
    const search = screen.getByRole("searchbox", {
      name: "搜索所有模型和智能体...",
    });
    await user.type(search, "gpt");
    await user.click(screen.getByRole("button", { name: "刷新模型" }));
    expect(refreshCatalog).toHaveBeenCalledTimes(4);
  });
});
