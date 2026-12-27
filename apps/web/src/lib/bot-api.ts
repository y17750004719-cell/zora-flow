import type {
  BotHistorySnapshotMeta,
  BotMemoryCategory,
  BotMemoryItem,
  BotMemoryScope,
  BotPersonaPresetId,
  BotProfile,
  BotVisualAnchor,
  TidyUpOperation,
  TidyUpProposal,
} from "@zora/shared";
import { notifyBotProfileChanged } from "./bot-profile-sync";
import { apiRequest, authHeaders, authJsonHeaders } from "./server-api/client";

export type BotMemoryState = {
  global: MemoryGroup;
  project?: MemoryGroup & { canvasId: string };
  topics: BotTopic[];
  anchors?: BotAnchor[];
  undoneSnapshotIds: string[];
};
type MemoryGroup = {
  items: BotMemoryItem[];
  count: number;
  limit: number;
  overflow: number;
  raw: string;
  rawHash: string;
};
export type BotTopic = {
  slug: string;
  lines: number;
  bytes: number;
  updatedAt: string;
};
export type BotAnchor = BotVisualAnchor & {
  exists: boolean;
  nodeAlive: boolean;
  previewUrl: string | null;
};
export type BotProfileResponse = {
  profile: BotProfile;
  avatarUrl: string | null;
};
export type BotSoul = {
  content: string;
  bytes: number;
  maxBytes: number;
  updatedAt: string;
  personaPresetId: BotPersonaPresetId | null;
};
const pathId = encodeURIComponent;
async function request<T>(
  token: string,
  path: string,
  method = "GET",
  body?: unknown,
) {
  const result = await apiRequest<T>(`/api/bot${path}`, {
    method,
    headers: body === undefined ? authHeaders(token) : authJsonHeaders(token),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (method !== "GET" && path !== "/tidy-up/propose")
    notifyBotProfileChanged();
  return result;
}
export const botApi = {
  profile: (token: string) => request<BotProfileResponse>(token, "/profile"),
  updateProfile: (
    token: string,
    patch: Partial<
      Pick<
        BotProfile,
        "name" | "tagline" | "avatarMode" | "ghostAvatar" | "personaPresetId"
      >
    >,
  ) => request<BotProfileResponse>(token, "/profile", "PUT", patch),
  uploadAvatar: async (token: string, file: File) => {
    const body = new FormData();
    body.append("file", file);
    const result = await apiRequest<BotProfileResponse>("/api/bot/avatar", {
      method: "POST",
      headers: authHeaders(token),
      body,
    });
    notifyBotProfileChanged();
    return result;
  },
  deleteAvatar: (token: string) =>
    request<BotProfileResponse>(token, "/avatar", "DELETE"),
  soul: (token: string) => request<BotSoul>(token, "/soul"),
  saveSoul: (token: string, content: string, expectedUpdatedAt?: string) =>
    request<unknown>(token, "/soul", "PUT", { content, expectedUpdatedAt }),
  preset: (token: string, presetId: BotPersonaPresetId) =>
    request<unknown>(token, "/soul/preset", "POST", { presetId }),
  memory: (token: string, canvasId?: string) =>
    request<BotMemoryState>(
      token,
      `/memory${canvasId ? `?canvasId=${pathId(canvasId)}` : ""}`,
    ),
  addMemory: (
    token: string,
    input: {
      scope: BotMemoryScope;
      canvasId?: string | undefined;
      category: BotMemoryCategory;
      content: string;
    },
  ) => request<unknown>(token, "/memory/items", "POST", input),
  editMemory: (
    token: string,
    id: string,
    input: {
      scope: BotMemoryScope;
      canvasId?: string | undefined;
      category?: BotMemoryCategory;
      content?: string;
    },
  ) => request<unknown>(token, `/memory/items/${pathId(id)}`, "PATCH", input),
  deleteMemory: (
    token: string,
    id: string,
    scope: BotMemoryScope,
    canvasId?: string,
  ) =>
    request<unknown>(
      token,
      `/memory/items/${pathId(id)}?${new URLSearchParams({ scope, ...(canvasId ? { canvasId } : {}) })}`,
      "DELETE",
    ),
  moveMemory: (
    token: string,
    id: string,
    fromScope: BotMemoryScope,
    toScope: BotMemoryScope,
    canvasId: string,
  ) =>
    request<unknown>(token, `/memory/items/${pathId(id)}/move`, "POST", {
      fromScope,
      toScope,
      canvasId,
    }),
  topics: (token: string) =>
    request<{ topics: BotTopic[] }>(token, "/memory/topics"),
  topic: (token: string, slug: string) =>
    request<BotTopic & { content: string }>(
      token,
      `/memory/topics/${pathId(slug)}`,
    ),
  saveTopic: (token: string, slug: string, content: string) =>
    request<unknown>(token, `/memory/topics/${pathId(slug)}`, "PUT", {
      content,
    }),
  deleteTopic: (token: string, slug: string) =>
    request<unknown>(token, `/memory/topics/${pathId(slug)}`, "DELETE"),
  anchors: (token: string, canvasId: string) =>
    request<{ anchors: BotAnchor[]; limit: number }>(
      token,
      `/projects/${pathId(canvasId)}/anchors`,
    ),
  addAnchor: (
    token: string,
    canvasId: string,
    input: {
      assetRef: string;
      nodeId?: string | undefined;
      uploadId?: string;
      label: string;
      roleNote: string;
    },
  ) =>
    request<unknown>(
      token,
      `/projects/${pathId(canvasId)}/anchors`,
      "POST",
      input,
    ),
  editAnchor: (
    token: string,
    canvasId: string,
    id: string,
    input: { label: string; roleNote: string },
  ) =>
    request<unknown>(
      token,
      `/projects/${pathId(canvasId)}/anchors/${pathId(id)}`,
      "PATCH",
      input,
    ),
  deleteAnchor: (token: string, canvasId: string, id: string) =>
    request<unknown>(
      token,
      `/projects/${pathId(canvasId)}/anchors/${pathId(id)}`,
      "DELETE",
    ),
  propose: (token: string, scope: BotMemoryScope, canvasId?: string) =>
    request<{ proposal: TidyUpProposal }>(token, "/tidy-up/propose", "POST", {
      scope,
      canvasId,
    }),
  apply: (
    token: string,
    proposal: TidyUpProposal,
    operations: TidyUpOperation[],
  ) =>
    request<unknown>(token, "/tidy-up/apply", "POST", {
      scope: proposal.scope,
      canvasId: proposal.canvasId,
      baseHash: proposal.baseHash,
      operations,
    }),
  history: (token: string) =>
    request<{ snapshots: BotHistorySnapshotMeta[] }>(token, "/history"),
  snapshot: (token: string, id: string) =>
    request<{
      meta: BotHistorySnapshotMeta;
      files: Record<string, string | null>;
    }>(token, `/history/${pathId(id)}`),
  restore: (token: string, id: string) =>
    request<unknown>(token, `/history/${pathId(id)}/restore`, "POST"),
};
