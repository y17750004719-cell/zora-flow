import {
  AGENT_AVATAR_CHANNEL,
  readCachedAgentAvatar,
  saveGlobalAgentAvatar,
  subscribeAgentAvatarChanges,
} from "@/lib/agent-avatar-sync";
import { updateWorkspaceSettings } from "@/lib/server-api";
import { DEFAULT_AGENT_AVATAR_CONFIG } from "@zora/shared";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/server-api", () => ({ updateWorkspaceSettings: vi.fn() }));

describe("agent avatar synchronization", () => {
  afterEach(() => {
    localStorage.clear();
    vi.clearAllMocks();
  });

  it("caches successful settings and notifies same-page subscribers", async () => {
    const next = { ...DEFAULT_AGENT_AVATAR_CONFIG, type: "cat" as const };
    vi.mocked(updateWorkspaceSettings).mockResolvedValue({
      settings: { defaultModel: "model", agentAvatar: next },
    } as never);
    const onAvatar = vi.fn();
    const unsubscribe = subscribeAgentAvatarChanges({ onAvatar });
    await saveGlobalAgentAvatar("token", next);
    expect(updateWorkspaceSettings).toHaveBeenCalledWith("token", {
      agentAvatar: next,
    });
    expect(onAvatar).toHaveBeenCalledWith(next);
    expect(readCachedAgentAvatar()).toEqual(next);
    unsubscribe();
  });

  it("requires the server to return the saved avatar size before syncing", async () => {
    const next = { ...DEFAULT_AGENT_AVATAR_CONFIG, size: 96 };
    const { size: _size, ...olderAvatar } = DEFAULT_AGENT_AVATAR_CONFIG;
    const update = vi.mocked(updateWorkspaceSettings);
    update
      .mockResolvedValueOnce({ settings: { defaultModel: "model" } })
      .mockResolvedValueOnce({
        settings: { defaultModel: "model", agentAvatar: olderAvatar },
      } as Awaited<ReturnType<typeof updateWorkspaceSettings>>)
      .mockResolvedValueOnce({
        settings: { defaultModel: "model", agentAvatar: next },
      });
    const onAvatar = vi.fn();
    const unsubscribe = subscribeAgentAvatarChanges({ onAvatar });
    try {
      await expect(saveGlobalAgentAvatar("token", next)).rejects.toThrow(
        "当前服务不支持头像设置保存",
      );
      await expect(saveGlobalAgentAvatar("token", next)).rejects.toThrow(
        "当前服务不支持头像设置保存",
      );
      expect(onAvatar).not.toHaveBeenCalled();
      expect(readCachedAgentAvatar()).toEqual(DEFAULT_AGENT_AVATAR_CONFIG);
      await expect(saveGlobalAgentAvatar("token", next)).resolves.toEqual(next);
      expect(onAvatar).toHaveBeenCalledExactlyOnceWith(next);
    } finally {
      unsubscribe();
    }
  });

  it("serializes concurrent writes through the shared queue and navigator lock", async () => {
    const first = { ...DEFAULT_AGENT_AVATAR_CONFIG, type: "cat" as const };
    const second = { ...DEFAULT_AGENT_AVATAR_CONFIG, type: "flower" as const };
    let resolveFirst!: (value: unknown) => void;
    let resolveSecond!: (value: unknown) => void;
    const update = vi.mocked(updateWorkspaceSettings);
    update
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveFirst = resolve;
        }) as never,
      )
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveSecond = resolve;
        }) as never,
      );
    const requestLock = vi.fn(
      async (_name: string, callback: () => Promise<unknown>) => callback(),
    );
    Object.defineProperty(navigator, "locks", {
      configurable: true,
      value: { request: requestLock },
    });
    try {
      const firstSave = saveGlobalAgentAvatar("token", first);
      const secondSave = saveGlobalAgentAvatar("token", second);
      await vi.waitFor(() => expect(update).toHaveBeenCalledOnce());
      expect(requestLock).toHaveBeenCalledOnce();
      resolveFirst({ settings: { defaultModel: "model", agentAvatar: first } });
      await expect(firstSave).resolves.toEqual(first);
      await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(2));
      resolveSecond({
        settings: { defaultModel: "model", agentAvatar: second },
      });
      await expect(secondSave).resolves.toEqual(second);
      expect(requestLock).toHaveBeenCalledTimes(2);
    } finally {
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: undefined,
      });
    }
  });

  it("handles a null settings response as an unsupported server response", async () => {
    vi.mocked(updateWorkspaceSettings).mockResolvedValueOnce(null as never);
    await expect(
      saveGlobalAgentAvatar("token", DEFAULT_AGENT_AVATAR_CONFIG),
    ).rejects.toThrow("当前服务不支持头像设置保存");
    expect(readCachedAgentAvatar()).toEqual(DEFAULT_AGENT_AVATAR_CONFIG);
  });

  it("accepts the local reset event", () => {
    const onResetPosition = vi.fn();
    const unsubscribe = subscribeAgentAvatarChanges({ onResetPosition });
    window.dispatchEvent(
      new CustomEvent(AGENT_AVATAR_CHANNEL, {
        detail: { kind: "reset-position" },
      }),
    );
    expect(onResetPosition).toHaveBeenCalledOnce();
    unsubscribe();
  });

  it("delivers remote messages to each live subscriber", async () => {
    const sender = new BroadcastChannel(AGENT_AVATAR_CHANNEL);
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = subscribeAgentAvatarChanges({ onAvatar: first });
    const stopSecond = subscribeAgentAvatarChanges({ onResetPosition: second });
    try {
      sender.postMessage({
        kind: "avatar",
        config: DEFAULT_AGENT_AVATAR_CONFIG,
      });
      await vi.waitFor(() => expect(first).toHaveBeenCalledOnce());
      stopFirst();
      sender.postMessage({ kind: "reset-position" });
      await vi.waitFor(() => expect(second).toHaveBeenCalledOnce());
    } finally {
      stopFirst();
      stopSecond();
      sender.close();
    }
  });
});
