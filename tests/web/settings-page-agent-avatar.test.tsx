import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { DEFAULT_AGENT_AVATAR_CONFIG } from "@zora/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  fetchModels: vi.fn(),
  fetchSkills: vi.fn(),
  fetchProjects: vi.fn(),
  fetchViewer: vi.fn(),
  fetchWorkspaceSettings: vi.fn(),
  updateProfile: vi.fn(),
  updateWorkspaceSettings: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams("tab=agent"),
}));
vi.mock("@/lib/auth-context", () => ({
  useAuth: () => ({ session: { access_token: "fixture-token" } }),
}));
vi.mock("@/lib/server-api", () => api);
vi.mock("@/lib/bot-api", async () => {
  const { DEFAULT_AGENT_AVATAR_CONFIG } = await import("@zora/shared");
  let profile = {
    version: 1,
    name: "Zora",
    tagline: "",
    avatarMode: "ghost",
    ghostAvatar: DEFAULT_AGENT_AVATAR_CONFIG,
    customAvatar: null,
    personaPresetId: null,
    updatedAt: "now",
  };
  return {
    botApi: {
      profile: async () => ({ profile, avatarUrl: null }),
      updateProfile: async (_token: string, patch: Partial<typeof profile>) => {
        profile = { ...profile, ...patch };
        return { profile, avatarUrl: null };
      },
      soul: async () => ({
        content: "",
        bytes: 0,
        maxBytes: 4096,
        updatedAt: "now",
        personaPresetId: null,
      }),
      memory: async () => ({
        global: { items: [], count: 0, limit: 40, overflow: 0 },
        topics: [],
        undoneSnapshotIds: [],
      }),
      history: async () => ({ snapshots: [] }),
    },
  };
});
vi.mock("@/components/agent-section", () => ({ AgentSection: () => null }));
vi.mock("@/components/generation-models-section", () => ({
  GenerationModelsSection: () => null,
}));
vi.mock("@/components/image-tools-section", () => ({
  ImageToolsSection: () => null,
}));
vi.mock("@/components/plugins-section", () => ({ PluginsSection: () => null }));
vi.mock("@/components/profile-section", () => ({ ProfileSection: () => null }));
vi.mock("@/components/provider-section", () => ({
  ProviderSection: () => null,
}));
vi.mock("@/components/skeletons/settings-skeleton", () => ({
  SettingsSkeleton: () => <div>Loading</div>,
}));
vi.mock("@/components/ui/separator", () => ({
  Separator: () => <hr />,
}));

import SettingsPage from "@/app/(workspace)/settings/page";

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  api.fetchProjects.mockResolvedValue({ projects: [] });
  api.fetchModels.mockResolvedValue({ models: [] });
  api.fetchSkills.mockResolvedValue({ skills: [] });
  api.fetchViewer.mockResolvedValue({
    profile: { displayName: "Fixture", email: "fixture@example.test" },
  });
  api.fetchWorkspaceSettings.mockResolvedValue({
    settings: {
      defaultModel: "fixture-model",
      agentAvatar: DEFAULT_AGENT_AVATAR_CONFIG,
    },
  });
  api.updateWorkspaceSettings.mockImplementation(
    async (_token: string, update: { agentAvatar: unknown }) => ({
      settings: { defaultModel: "fixture-model", ...update },
    }),
  );
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

it("keeps saved avatar settings across tab changes without stale full-object writes", async () => {
  render(<SettingsPage />);
  fireEvent.click(await screen.findByRole("button", { name: /画布悬浮形象/ }));
  const cat = await screen.findByRole("button", { name: "猫咪" });
  await act(async () => fireEvent.click(cat));
  await waitFor(() =>
    expect(api.updateWorkspaceSettings).toHaveBeenCalledOnce(),
  );

  fireEvent.click(screen.getByRole("button", { name: "个人资料" }));
  fireEvent.click(screen.getByRole("button", { name: "Zora 助手" }));
  fireEvent.click(await screen.findByRole("button", { name: /画布悬浮形象/ }));
  expect(
    (await screen.findByRole("button", { name: "猫咪" })).getAttribute(
      "aria-pressed",
    ),
  ).toBe("true");

  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "皇冠" })),
  );
  expect(api.updateWorkspaceSettings).toHaveBeenLastCalledWith(
    "fixture-token",
    {
      agentAvatar: expect.objectContaining({ type: "cat", hat: "crown" }),
    },
  );
});
