import {
  type ImageGenerationPreference,
  type VideoGenerationPreference,
  imageGenerationPreferenceSchema,
  videoGenerationPreferenceSchema,
} from "@zora/shared";
import type { LocalClient } from "../database/user.js";

/** Runtime values passed to agent tools through LangChain's configurable map. */
export type AgentMediaPreferences = {
  mentionedImageModels?: readonly string[] | undefined;
  imageGenerationPreference?: ImageGenerationPreference | undefined;
  videoGenerationPreference?: VideoGenerationPreference | undefined;
};

export type AgentConfigurable = AgentMediaPreferences & {
  access_token?: string;
  canvas_id?: string;
  session_id?: string;
  thread_id?: string;
  user_id?: string;
  workspace_id?: string;
  project_id?: string;
  user_attachment_map?: Record<string, string>;
  user_attachments?: Array<{ assetId: string; dataUri: string; name?: string }>;
  createUserClient?: (accessToken: string) => LocalClient;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Read configurable values without trusting the third-party config shape. */
export function getAgentConfigurable(config: unknown): AgentConfigurable {
  if (!isRecord(config) || !isRecord(config.configurable)) return {};
  const configurable = config.configurable;
  const result: AgentConfigurable = {};
  if (typeof configurable.access_token === "string") {
    result.access_token = configurable.access_token;
  }
  if (typeof configurable.canvas_id === "string") {
    result.canvas_id = configurable.canvas_id;
  }
  if (typeof configurable.session_id === "string") {
    result.session_id = configurable.session_id;
  }
  if (typeof configurable.thread_id === "string") {
    result.thread_id = configurable.thread_id;
  }
  if (typeof configurable.user_id === "string") {
    result.user_id = configurable.user_id;
  }
  if (typeof configurable.workspace_id === "string") {
    result.workspace_id = configurable.workspace_id;
  }
  if (typeof configurable.project_id === "string") {
    result.project_id = configurable.project_id;
  }
  if (isRecord(configurable.user_attachment_map)) {
    result.user_attachment_map = Object.fromEntries(
      Object.entries(configurable.user_attachment_map).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  }
  if (Array.isArray(configurable.user_attachments)) {
    result.user_attachments = configurable.user_attachments.flatMap(
      (item: unknown) => {
        if (
          !isRecord(item) ||
          typeof item.assetId !== "string" ||
          typeof item.dataUri !== "string"
        )
          return [];
        return [
          {
            assetId: item.assetId,
            dataUri: item.dataUri,
            ...(typeof item.name === "string" ? { name: item.name } : {}),
          },
        ];
      },
    );
  }
  if (typeof configurable.createUserClient === "function") {
    result.createUserClient = configurable.createUserClient as (
      accessToken: string,
    ) => LocalClient;
  }
  const image = imageGenerationPreferenceSchema.safeParse(
    configurable.imageGenerationPreference,
  );
  if (image.success) result.imageGenerationPreference = image.data;
  const video = videoGenerationPreferenceSchema.safeParse(
    configurable.videoGenerationPreference,
  );
  if (video.success) result.videoGenerationPreference = video.data;
  return result;
}
