import {
  DEFAULT_AGENT_AVATAR_CONFIG,
  normalizeAgentAvatarConfig,
  workflowActionsSchema,
} from "@zora/shared";
import type {
  Json,
  WorkspaceSettings,
  WorkspaceSettingsUpdateRequest,
} from "@zora/shared";

import type { AuthenticatedUser, LocalClient } from "../../database/user.js";

const FALLBACK_MODEL = "change2pro/responses:gpt-6-sol";
export class SettingsServiceError extends Error {
  readonly statusCode: number;
  readonly code:
    | "settings_not_found"
    | "settings_read_failed"
    | "settings_update_failed";

  constructor(
    code:
      | "settings_not_found"
      | "settings_read_failed"
      | "settings_update_failed",
    message: string,
    statusCode: number,
  ) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

export type SettingsService = {
  getWorkspaceSettings(
    user: AuthenticatedUser,
    workspaceId: string,
  ): Promise<WorkspaceSettings>;
  updateWorkspaceSettings(
    user: AuthenticatedUser,
    workspaceId: string,
    settings: WorkspaceSettingsUpdateRequest,
  ): Promise<WorkspaceSettings>;
};

export function createSettingsService(options: {
  createUserClient: (accessToken: string) => LocalClient;
  /** Override the fallback model when no workspace setting exists. */
  defaultModel?: string;
}): SettingsService {
  const defaultModel = options.defaultModel ?? FALLBACK_MODEL;

  async function getWorkspaceSettings(
    user: AuthenticatedUser,
    workspaceId: string,
  ) {
    const client = options.createUserClient(user.accessToken);
    const readError = () =>
      new SettingsServiceError(
        "settings_read_failed",
        "Unable to load workspace settings.",
        500,
      );
    const read = () =>
      client
        .from("workspace_settings")
        .select("default_model, image_actions, agent_avatar")
        .eq("workspace_id", workspaceId)
        .maybeSingle();
    const { data, error } = await read();
    if (error) throw readError();
    let row = data;
    if (row?.image_actions == null) {
      const image_actions: Json = {};
      // Conditional writes keep concurrent reads from replacing an explicit save or clear.
      const written = row
        ? await client
            .from("workspace_settings")
            .update({ image_actions })
            .eq("workspace_id", workspaceId)
            .is("image_actions", null)
        : await client.from("workspace_settings").upsert(
            {
              workspace_id: workspaceId,
              default_model: defaultModel,
              image_actions,
              agent_avatar: DEFAULT_AGENT_AVATAR_CONFIG,
            },
            { onConflict: "workspace_id", ignoreDuplicates: true },
          );
      if (written.error) throw readError();
      const current = await read();
      if (current.error || !current.data) throw readError();
      row = current.data;
    }
    return {
      defaultModel: row?.default_model || defaultModel,
      imageActions: workflowActionsSchema.parse(row?.image_actions ?? {}),
      agentAvatar: normalizeAgentAvatarConfig(row?.agent_avatar),
    };
  }

  return {
    getWorkspaceSettings,
    async updateWorkspaceSettings(user, workspaceId, settings) {
      await getWorkspaceSettings(user, workspaceId);
      const client = options.createUserClient(user.accessToken);
      const { data, error } = await client
        .from("workspace_settings")
        .update({
          ...(settings.defaultModel !== undefined
            ? { default_model: settings.defaultModel }
            : {}),
          ...(settings.imageActions !== undefined
            ? { image_actions: settings.imageActions }
            : {}),
          ...(settings.agentAvatar !== undefined
            ? { agent_avatar: normalizeAgentAvatarConfig(settings.agentAvatar) }
            : {}),
        })
        .eq("workspace_id", workspaceId)
        .select("default_model, image_actions, agent_avatar")
        .single();
      if (error) {
        throw new SettingsServiceError(
          "settings_update_failed",
          "Unable to update workspace settings.",
          500,
        );
      }
      return {
        defaultModel: data.default_model || defaultModel,
        imageActions: workflowActionsSchema.parse(data.image_actions ?? {}),
        agentAvatar: normalizeAgentAvatarConfig(data.agent_avatar),
      };
    },
  };
}
