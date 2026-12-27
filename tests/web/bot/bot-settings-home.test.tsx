import "@testing-library/jest-dom/vitest";
import { ZoraBotSettingsSection } from "@/components/bot/zora-bot-settings-section";
import { fireEvent, render, screen } from "@testing-library/react";
import { DEFAULT_AGENT_AVATAR_CONFIG } from "@zora/shared";
import { expect, it, vi } from "vitest";
vi.mock("@/hooks/use-bot-workspace", () => ({
  useBotWorkspace: () => ({
    profile: {
      profile: {
        name: "Zora",
        tagline: "助手",
        ghostAvatar: DEFAULT_AGENT_AVATAR_CONFIG,
      },
      avatarUrl: null,
    },
    soul: { content: "灵魂内容", personaPresetId: null },
    memory: { global: { count: 3, items: [] }, topics: [{ slug: "test" }] },
    history: [{ id: "one", summary: "保存", createdAt: "2026-01-01" }],
    refresh: vi.fn(),
  }),
}));
vi.mock("@/lib/server-api", () => ({
  fetchModels: async () => ({ models: [], defaultModel: "fixture" }),
  fetchSkills: async () => ({ skills: [] }),
  fetchProjects: vi.fn(async () => ({ projects: [] })),
}));
vi.mock("@/components/settings/agent-avatar-settings-section", () => ({
  AgentAvatarSettingsSection: () => <p>外观面板</p>,
  agentAvatarTypeLabels: { ghost: "幽灵" },
}));
vi.mock("@/components/bot/bot-identity-avatar", () => ({
  BotIdentityAvatar: () => null,
}));
vi.mock("@/components/bot/bot-soul-editor-panel", () => ({
  BotSoulEditorPanel: () => <p>灵魂面板</p>,
}));
vi.mock("@/components/bot/bot-memory-list-panel", () => ({
  BotMemoryListPanel: () => <p>记忆面板</p>,
}));
vi.mock("@/components/bot/bot-topic-files-panel", () => ({
  BotTopicFilesPanel: () => null,
}));
vi.mock("@/components/bot/bot-history-panel", () => ({
  BotHistoryPanel: () => <p>历史面板</p>,
}));
it("shows real summaries and returns focus from each subpage", () => {
  render(<ZoraBotSettingsSection token="local" />);
  expect(screen.getByText("全局 3 条 · 1 个主题")).toBeInTheDocument();
  expect(screen.getByText("1 个快照")).toBeInTheDocument();
  for (const name of [
    "画布悬浮形象",
    "灵魂",
    "记忆",
    "项目视觉锚点",
    "变更历史与快照",
  ]) {
    const row = screen.getByRole("button", { name: new RegExp(name) });
    fireEvent.click(row);
    const back = screen.getByRole("button", { name: "Zora 助手" });
    expect(back).toHaveFocus();
    fireEvent.click(back);
    expect(
      screen.getByRole("button", { name: new RegExp(name) }),
    ).toHaveFocus();
  }
});

it("opens the requested global scope even with a canvas context", () => {
  render(
    <ZoraBotSettingsSection
      token="local"
      initialCanvasId="canvas"
      initialSection="global"
    />,
  );
  expect(screen.getByRole("button", { name: "全局记忆" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  expect(screen.getByRole("button", { name: "项目记忆" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
});
