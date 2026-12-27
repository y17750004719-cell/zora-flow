import "@testing-library/jest-dom/vitest";
import { ZoraBotSettingsSection } from "@/components/bot/zora-bot-settings-section";
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  propose: vi.fn(async () => {
    throw Object.assign(
      new Error("文本模型调用失败，原记忆未修改，请检查供应商连接。"),
      { status: 502 },
    );
  }),
  apply: vi.fn(),
}));
vi.mock("@/hooks/use-bot-workspace", () => ({
  useBotWorkspace: () => ({
    profile: null,
    soul: null,
    memory: {
      global: { items: [], count: 0, limit: 40, overflow: 0 },
      topics: [],
    },
    history: [],
    error: null,
    refresh: vi.fn(),
  }),
}));
vi.mock("@/lib/bot-api", () => ({ botApi: state }));
vi.mock("@/lib/server-api", () => ({
  fetchModels: async () => ({ models: [], defaultModel: "fixture" }),
  fetchSkills: async () => ({ skills: [] }),
  fetchProjects: async () => ({ projects: [] }),
}));
vi.mock("@/components/bot/bot-identity-panel", () => ({
  BotIdentityPanel: () => null,
}));
vi.mock("@/components/bot/bot-visual-anchors-panel", () => ({
  BotVisualAnchorsPanel: () => null,
}));
it("shows a model failure without offering an apply operation", async () => {
  render(<ZoraBotSettingsSection token="local" initialSection="global" />);
  fireEvent.click(screen.getByRole("button", { name: "整理记忆" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "文本模型调用失败，原记忆未修改",
  );
  expect(state.apply).not.toHaveBeenCalled();
});
