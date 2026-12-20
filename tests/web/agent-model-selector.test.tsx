// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";

import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AgentModelSelector } from "@/components/agent-model-selector";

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
    "keeps the Agent label and highlights only %s after selecting and remounting",
    async (name) => {
      const user = userEvent.setup();
      const { unmount } = render(<AgentModelSelector />);
      await user.click(screen.getByRole("button", { name: "Agent" }));
      await user.click(await screen.findByRole("button", { name }));
      const trigger = screen.getByRole("button", { name: "Agent" });
      expect(trigger).toHaveClass("bg-accent/10");
      expect(trigger).not.toHaveClass("bg-transparent");
      unmount();

      render(<AgentModelSelector />);
      await user.click(screen.getByRole("button", { name: "Agent" }));
      const selected = await screen.findByRole("button", { name });
      expect(selected).toHaveAttribute("aria-pressed", "true");
      expect(selected).toHaveClass("bg-accent/10");
      expect(selected.querySelector("svg")).toBeInTheDocument();
      for (const other of models.filter((model) => model.name !== name)) {
        const button = screen.getByRole("button", { name: other.name });
        expect(button).toHaveAttribute("aria-pressed", "false");
        expect(button.querySelector("svg")).not.toBeInTheDocument();
      }
    },
  );
  it("searches custom routes, shows the thinking badge, and restores Auto", async () => {
    const user = userEvent.setup();
    fetchModels.mockResolvedValueOnce({
      models: models.map((model) => ({
        ...model,
        thinking: { supported: model.name === "gpt-6-sol" },
      })),
    });
    render(<AgentModelSelector compact />);
    await user.click(screen.getByRole("button", { name: "Agent" }));
    const search = await screen.findByRole("searchbox", { name: "搜索模型" });
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "工作区默认模型不可用",
    );
    await user.type(search, "change2pro");
    expect(
      screen.queryByRole("button", { name: "Gemini 2.5 Pro" }),
    ).not.toBeInTheDocument();
    const thinking = screen.getByRole("button", { name: "gpt-6-sol" });
    expect(thinking).toHaveAccessibleDescription("思考");
    await user.click(thinking);
    expect(localStorage.getItem("zora:agent-model")).toContain("gpt-6-sol");
    await user.click(screen.getByRole("button", { name: "Agent" }));
    await user.click(
      screen.getByRole("button", { name: "Auto (workspace default)" }),
    );
    expect(localStorage.getItem("zora:agent-model")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Agent" }));
    expect(
      screen.getByRole("button", { name: "Auto (workspace default)" }),
    ).toHaveAttribute("aria-pressed", "true");
  });
});
