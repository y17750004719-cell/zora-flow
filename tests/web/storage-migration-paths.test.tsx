import {
  clearStoredBotPosition,
  readStoredBotPosition,
} from "@/components/canvas/agent-bot-position";
import { useSelectionTools } from "@/components/workflow/utils/selection-tools";
import { useLastUpscaleResolution } from "@/components/workflow/utils/upscale-resolution";
import { useAgentModel } from "@/hooks/use-agent-model";
import { useImageModelPreference } from "@/hooks/use-image-model-preference";
import { useThinkingEffort } from "@/hooks/use-thinking-effort";
import { useVideoModelPreference } from "@/hooks/use-video-model-preference";
import {
  readCachedAgentAvatar,
  writeCachedAgentAvatar,
} from "@/lib/agent-avatar-sync";
// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { DEFAULT_AGENT_AVATAR_CONFIG } from "@zora/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/auth-context", () => ({ useAuth: () => ({ session: null }) }));
vi.mock("@/lib/server-api", () => ({
  fetchModels: async () => ({ models: [] }),
  fetchImageModels: vi.fn(),
  fetchVideoModels: vi.fn(),
  updateWorkspaceSettings: vi.fn(),
}));
const old = (name: string) => `loomic:${name}`;
const current = (name: string) => `zora:${name}`;
function seed(name: string, value: string) {
  localStorage.setItem(old(name), value);
}
function migrated(name: string, value: string) {
  expect(localStorage.getItem(current(name))).toBe(value);
  expect(localStorage.getItem(old(name))).toBeNull();
}
beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("migrates and clears bot position through its real API", () => {
  const key = "agent-bot-position:v1";
  const value = JSON.stringify({
    anchorX: "left",
    anchorY: "top",
    offsetX: 12,
    offsetY: 20,
  });
  seed(key, value);
  expect(readStoredBotPosition()).not.toBeNull();
  migrated(key, value);
  seed(key, value);
  clearStoredBotPosition();
  expect(readStoredBotPosition()).toBeNull();
  expect(localStorage.getItem(old(key))).toBeNull();
});
it("migrates avatar cache and removes stale legacy cache on write", () => {
  const key = "agent-avatar-cache:v1";
  const value = JSON.stringify(DEFAULT_AGENT_AVATAR_CONFIG);
  seed(key, value);
  expect(readCachedAgentAvatar()).toEqual(DEFAULT_AGENT_AVATAR_CONFIG);
  migrated(key, value);
  seed(key, value);
  writeCachedAgentAvatar(DEFAULT_AGENT_AVATAR_CONFIG);
  expect(localStorage.getItem(old(key))).toBeNull();
});
it("migrates and clears agent model through the hook", () => {
  const key = "agent-model";
  seed(key, "old-model");
  const { result } = renderHook(useAgentModel);
  expect(result.current.model).toBe("old-model");
  migrated(key, "old-model");
  seed(key, "old-model");
  act(() => result.current.setModel(null));
  expect(localStorage.getItem(current(key))).toBeNull();
  expect(localStorage.getItem(old(key))).toBeNull();
});
it("migrates thinking effort and clears stale legacy on write", () => {
  const key = "agent-thinking-effort";
  seed(key, "high");
  const { result } = renderHook(useThinkingEffort);
  expect(result.current[0]).toBe("high");
  migrated(key, "high");
  seed(key, "low");
  act(() => result.current[1]("medium"));
  expect(localStorage.getItem(old(key))).toBeNull();
});
it.each([
  ["image-model-preference", useImageModelPreference],
  ["video-model-preference", useVideoModelPreference],
] as const)("migrates %s through its hook", (key, hook) => {
  const value = JSON.stringify({ mode: "manual", models: ["example"] });
  seed(key, value);
  const { result } = renderHook(() => hook(false, false));
  expect(result.current.preference.mode).toBe("manual");
  migrated(key, value);
  seed(key, value);
  act(() => result.current.setMode("auto"));
  expect(localStorage.getItem(old(key))).toBeNull();
});
it("migrates selection toolbar and removes old value on update", () => {
  const key = "selection-toolbar-preference";
  const value = JSON.stringify({ pinned: ["crop"], showNames: true });
  seed(key, value);
  const { result } = renderHook(useSelectionTools);
  expect(result.current.preference.showNames).toBe(true);
  migrated(key, value);
  seed(key, value);
  act(() =>
    result.current.setPreference({ pinned: ["crop"], showNames: false }),
  );
  expect(localStorage.getItem(old(key))).toBeNull();
});
it("migrates upscale preference and removes old value on update", () => {
  const key = "image-upscale-resolution:v1";
  seed(key, "2k");
  const { result } = renderHook(useLastUpscaleResolution);
  expect(result.current.lastResolution).toBe("2k");
  migrated(key, "2k");
  seed(key, "2k");
  act(() => result.current.saveLastResolution("4k"));
  expect(localStorage.getItem(old(key))).toBeNull();
});
