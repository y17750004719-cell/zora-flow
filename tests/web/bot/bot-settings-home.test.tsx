import "@testing-library/jest-dom/vitest";
import type { BotMemoryListPanel } from "@/components/bot/bot-memory-list-panel";
import { ZoraBotSettingsSection } from "@/components/bot/zora-bot-settings-section";
import { BotQuickDrawer } from "@/components/chat/bot-quick-drawer";
import { botApi } from "@/lib/bot-api";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DEFAULT_AGENT_AVATAR_CONFIG } from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";
afterEach(cleanup);
const fixture = vi.hoisted(() => ({
  preset: null as string | null,
  anchors: vi.fn(),
  workspace: vi.fn(),
  memory: vi.fn(),
  fetchWorkflows: vi.fn(),
  fetchProjects: vi.fn(),
}));
vi.mock("@/hooks/use-bot-workspace", () => ({
  useBotWorkspace: (...args: unknown[]) => {
    fixture.workspace(...args);
    return {
      profile: {
        profile: {
          name: "Zora",
          tagline: "助手",
          ghostAvatar: DEFAULT_AGENT_AVATAR_CONFIG,
        },
        avatarUrl: null,
      },
      soul: { content: "灵魂内容", personaPresetId: fixture.preset },
      memory: {
        global: { count: 3, items: [] },
        project: { canvasId: "canvas", count: 2, items: [] },
        anchors: [],
        topics: [{ slug: "test" }],
      },
      history: [{ id: "one", summary: "保存", createdAt: "2026-01-01" }],
      refresh: vi.fn(),
    };
  },
}));
vi.mock("@/lib/server-api", () => ({
  fetchModels: async () => ({ models: [], defaultModel: "fixture" }),
  fetchSkills: async () => ({ skills: [] }),
  fetchProjects: fixture.fetchProjects,
  fetchWorkflows: fixture.fetchWorkflows,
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
  BotMemoryListPanel: (props: unknown) => {
    fixture.memory(props);
    return <p>记忆面板</p>;
  },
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
  for (const name of ["画布悬浮形象", "灵魂", "全局记忆", "变更历史与快照"]) {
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
  expect(screen.getByText("记忆面板")).toBeInTheDocument();
  expect(screen.queryByText("选择项目")).not.toBeInTheDocument();
});

it("keeps global settings free of project pages", () => {
  render(<ZoraBotSettingsSection token="local" initialSection="project" />);
  expect(screen.queryByText("项目记忆")).not.toBeInTheDocument();
  expect(screen.queryByText("项目视觉锚点")).not.toBeInTheDocument();
  expect(screen.getByText("画布悬浮形象")).toBeInTheDocument();
});
it("limits the drawer to its canvas and global soul and memory", () => {
  render(<ZoraBotSettingsSection token="local" initialCanvasId="canvas" />);
  expect(screen.queryByText("画布悬浮形象")).not.toBeInTheDocument();
  expect(screen.getByText("项目记忆")).toBeInTheDocument();
  expect(screen.getByText("项目视觉锚点")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /项目记忆/ }));
  expect(screen.getByText("记忆面板")).toBeInTheDocument();
  expect(screen.queryByText("选择项目")).not.toBeInTheDocument();
});

vi.mock("@/components/bot/bot-visual-anchors-panel", () => ({
  BotVisualAnchorsPanel: (props: unknown) => {
    fixture.anchors(props);
    return <p>锚点面板</p>;
  },
}));
it("binds anchors and workspace to the provided canvas", () => {
  const images: never[] = [];
  const focus = vi.fn();
  render(
    <ZoraBotSettingsSection
      token="local"
      initialCanvasId="canvas"
      images={images}
      onFocusCanvasNode={focus}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: /项目视觉锚点/ }));
  expect(fixture.workspace).toHaveBeenLastCalledWith("local", "canvas");
  expect(fixture.anchors).toHaveBeenCalledWith(
    expect.objectContaining({
      canvasId: "canvas",
      images,
      onFocusCanvasNode: focus,
    }),
  );
  expect(screen.queryByText("选择项目")).not.toBeInTheDocument();
});
it("shows the Chinese persona name and safely falls back", () => {
  fixture.preset = "creative-director";
  const { rerender } = render(<ZoraBotSettingsSection token="local" />);
  expect(screen.getByText(/创意总监/)).toBeInTheDocument();
  fixture.preset = "unknown";
  rerender(<ZoraBotSettingsSection token="local" />);
  expect(screen.getByText(/自定义/)).toBeInTheDocument();
  fixture.preset = null;
});

it("never fetches workflows or projects in global settings, including subpages", () => {
  fixture.fetchWorkflows.mockClear();
  fixture.fetchProjects.mockClear();
  render(<ZoraBotSettingsSection token="local" />);
  for (const name of ["灵魂", "全局记忆", "变更历史与快照"]) {
    fireEvent.click(screen.getByRole("button", { name: new RegExp(name) }));
    fireEvent.click(screen.getByRole("button", { name: "Zora 助手" }));
  }
  expect(fixture.fetchWorkflows).not.toHaveBeenCalled();
  expect(fixture.fetchProjects).not.toHaveBeenCalled();
  expect(fixture.workspace).toHaveBeenLastCalledWith("local", undefined);
});
it("locks project memory operations to the supplied canvas and hides selection", async () => {
  const add = vi.spyOn(botApi, "addMemory").mockResolvedValue({} as never);
  const edit = vi.spyOn(botApi, "editMemory").mockResolvedValue({} as never);
  const remove = vi
    .spyOn(botApi, "deleteMemory")
    .mockResolvedValue({} as never);
  const move = vi.spyOn(botApi, "moveMemory").mockResolvedValue({} as never);
  render(
    <ZoraBotSettingsSection
      token="local"
      initialCanvasId="canvas"
      initialSection="project"
    />,
  );
  const props = fixture.memory.mock.lastCall?.[0] as Parameters<
    typeof BotMemoryListPanel
  >[0];
  expect(props.scope).toBe("project");
  expect(props.canvasId).toBe("canvas");
  expect(props.group).toEqual(
    expect.objectContaining({ canvasId: "canvas", count: 2 }),
  );
  expect(
    screen.queryByRole("combobox", { name: /项目/ }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("选择项目")).not.toBeInTheDocument();
  await props.add("fact", "内容");
  await props.edit("m1", "fact", "修改");
  await props.remove("m1");
  await props.move("m1");
  expect(add).toHaveBeenCalledWith(
    "local",
    expect.objectContaining({ scope: "project", canvasId: "canvas" }),
  );
  expect(edit).toHaveBeenCalledWith(
    "local",
    "m1",
    expect.objectContaining({ scope: "project", canvasId: "canvas" }),
  );
  expect(remove).toHaveBeenCalledWith("local", "m1", "project", "canvas");
  expect(move).toHaveBeenCalledWith(
    "local",
    "m1",
    "project",
    "global",
    "canvas",
  );
  vi.restoreAllMocks();
});
it("does not display stale project memory when the canvas changes", () => {
  const { rerender } = render(
    <ZoraBotSettingsSection
      token="local"
      initialCanvasId="canvas"
      initialSection="project"
    />,
  );
  expect(screen.getByText("记忆面板")).toBeInTheDocument();
  rerender(
    <ZoraBotSettingsSection
      token="local"
      initialCanvasId="other"
      initialSection="project"
    />,
  );
  expect(screen.queryByText("记忆面板")).not.toBeInTheDocument();
  expect(fixture.workspace).toHaveBeenLastCalledWith("local", "other");
});
it.each(["project", "anchors", "unexpected"])(
  "falls back to global home for invalid project section %s",
  (section) => {
    render(<ZoraBotSettingsSection token="local" initialSection={section} />);
    expect(screen.getByText("画布悬浮形象")).toBeInTheDocument();
    expect(screen.queryByText("项目记忆")).not.toBeInTheDocument();
    expect(screen.queryByText("项目视觉锚点")).not.toBeInTheDocument();
    expect(screen.queryByText("记忆面板")).not.toBeInTheDocument();
  },
);

it("keeps drawer navigation in the fixed header and restores the triggering row", () => {
  const close = vi.fn();
  render(
    <BotQuickDrawer
      token="local"
      canvasId="canvas"
      images={[]}
      onClose={close}
    />,
  );
  const header = screen.getByText("Zora 助手").closest("header");
  expect(
    header?.parentElement?.querySelector(".overflow-y-auto"),
  ).not.toContainElement(header);
  for (const [rowName, title] of [
    ["灵魂", "灵魂"],
    ["全局记忆", "记忆"],
    ["项目记忆", "记忆"],
    ["项目视觉锚点", "项目视觉锚点"],
  ] as const) {
    fireEvent.click(screen.getByRole("button", { name: new RegExp(rowName) }));
    const back = screen.getByRole("button", { name: "返回设置首页" });
    expect(back).toHaveFocus();
    expect(header).toHaveTextContent(title);
    const parent = screen.getByRole("button", { name: "Zora 助手" });
    expect(header).toContainElement(parent);
    fireEvent.click(rowName === "灵魂" ? parent : back);
    expect(
      screen.getByRole("button", { name: new RegExp(rowName) }),
    ).toHaveFocus();
  }
  fireEvent.click(screen.getByRole("button", { name: /灵魂/ }));
  fireEvent.click(screen.getByRole("button", { name: "关闭" }));
  expect(close).toHaveBeenCalledOnce();
});
