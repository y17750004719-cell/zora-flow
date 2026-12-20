import { describe, expect, it, vi } from "vitest";

import { DEFAULT_AGENT_AVATAR_CONFIG } from "@zora/shared";
import type { AuthenticatedUser } from "../../../../apps/server/src/database/user.js";
import { createSettingsService } from "../../../../apps/server/src/features/settings/settings-service.js";

const user: AuthenticatedUser = {
  id: "user-1",
  email: "user@example.test",
  accessToken: "token",
  userMetadata: {},
};

describe("settings service", () => {
  it("reads the configured default model and image action settings", async () => {
    const maybeSingle = vi.fn().mockResolvedValue({
      data: {
        default_model: "custom:configured",
        image_actions: {},
      },
      error: null,
    });
    const service = createSettingsService({
      createUserClient: () =>
        ({
          from: () => ({ select: () => ({ eq: () => ({ maybeSingle }) }) }),
        }) as never,
    });

    await expect(
      service.getWorkspaceSettings(user, "workspace-1"),
    ).resolves.toEqual({
      defaultModel: "custom:configured",
      imageActions: {},
      agentAvatar: DEFAULT_AGENT_AVATAR_CONFIG,
    });
  });

  it("surfaces update failures with a stable service error", async () => {
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      update: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { default_model: "model-0", image_actions: {} },
        error: null,
      }),
      single: vi
        .fn()
        .mockResolvedValue({ error: { message: "database unavailable" } }),
    };
    const service = createSettingsService({
      createUserClient: () => ({ from: () => query }) as never,
    });

    await expect(
      service.updateWorkspaceSettings(user, "workspace-1", {
        defaultModel: "model-1",
      }),
    ).rejects.toMatchObject({
      code: "settings_update_failed",
      statusCode: 500,
    });
  });

  it("falls back for legacy and malformed avatar settings without writing on read", async () => {
    const update = vi.fn().mockReturnThis();
    const maybeSingle = vi.fn().mockResolvedValue({
      data: {
        default_model: "model-0",
        image_actions: {},
        agent_avatar: { type: "future" },
      },
      error: null,
    });
    const service = createSettingsService({
      createUserClient: () =>
        ({
          from: () => ({
            select: () => ({ eq: () => ({ maybeSingle }) }),
            update,
          }),
        }) as never,
    });

    await expect(
      service.getWorkspaceSettings(user, "workspace-1"),
    ).resolves.toMatchObject({
      agentAvatar: DEFAULT_AGENT_AVATAR_CONFIG,
    });
    expect(update).not.toHaveBeenCalled();
  });

  it("persists only the requested avatar field", async () => {
    const custom = { ...DEFAULT_AGENT_AVATAR_CONFIG, type: "cat" as const };
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      update: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: {
          default_model: "model-0",
          image_actions: {},
          agent_avatar: null,
        },
        error: null,
      }),
      single: vi.fn().mockResolvedValue({
        data: {
          default_model: "model-0",
          image_actions: {},
          agent_avatar: custom,
        },
        error: null,
      }),
    };
    const service = createSettingsService({
      createUserClient: () => ({ from: () => query }) as never,
    });

    await expect(
      service.updateWorkspaceSettings(user, "workspace-1", {
        agentAvatar: custom,
      }),
    ).resolves.toMatchObject({ agentAvatar: custom });
    expect(query.update).toHaveBeenCalledWith({ agent_avatar: custom });
  });
});
