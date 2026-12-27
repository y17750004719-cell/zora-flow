import "@testing-library/jest-dom/vitest";
import { ZoraBotSettingsSection } from "@/components/bot/zora-bot-settings-section";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  refresh: vi.fn(async () => {}),
  preset: vi.fn(async () => ({})),
}));
vi.mock("@/hooks/use-bot-workspace", () => ({
  useBotWorkspace: () => ({
    profile: null,
    soul: {
      content: "初始",
      bytes: 6,
      maxBytes: 4096,
      updatedAt: "now",
      personaPresetId: null,
    },
    memory: null,
    history: [],
    error: null,
    refresh: state.refresh,
  }),
}));
vi.mock("@/lib/bot-api", () => ({ botApi: { preset: state.preset } }));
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
it("refreshes history after confirming a preset", async () => {
  render(<ZoraBotSettingsSection token="local" initialSection="soul" />);
  fireEvent.click(screen.getByRole("button", { name: "创意总监" }));
  expect(state.preset).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "套用" }));
  await waitFor(() =>
    expect(state.preset).toHaveBeenCalledWith("local", "creative-director"),
  );
  await waitFor(() => expect(state.refresh).toHaveBeenCalled());
});
