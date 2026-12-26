import {
  type persistWebImageRequestSchema,
  persistWebImageResponseSchema,
  type refreshWebImageTokensRequestSchema,
  refreshWebImageTokensResponseSchema,
} from "@zora/shared";
import type { SkillFilesResponse } from "@zora/shared";
import {
  type UserQuestionAnswerItem,
  userQuestionRequestSchema,
} from "@zora/shared";
import {
  type GenerateCanvasTextRequest,
  generateCanvasTextResponseSchema,
  type layerCompositeRequestSchema,
  layerCompositeResponseSchema,
  layerDecompositionRequestSchema,
} from "@zora/shared";
import type {
  ImageModelInfo,
  ImageToolRequest,
  VideoModelInfo,
} from "@zora/shared";
export type { ImageModelInfo, VideoModelInfo } from "@zora/shared";
import { sessionStatsSchema } from "@zora/shared";
import type {
  AssetSignedUrlResponse,
  ChatMessageCreateRequest,
  CreateImageJobRequest,
  CreateVideoJobRequest,
  JobResponse,
  MarketplaceDetail,
  MarketplaceSearchResponse,
  MessageCreateResponse,
  MessageListResponse,
  ModelListResponse,
  ProfileUpdateResponse,
  ProjectCreateRequest,
  ProjectCreateResponse,
  ProjectListResponse,
  ProjectUpdateRequest,
  RunCreateRequest,
  RunCreateResponse,
  SessionCreateResponse,
  SessionListResponse,
  SessionStats,
  SkillCreateRequest,
  SkillDetailResponse,
  SkillListResponse,
  SkillUpdateRequest,
  UploadResponse,
  ViewerResponse,
  WorkflowCanvasContent,
  WorkflowCanvasDetail,
  WorkspaceSettingsResponse,
  WorkspaceSettingsUpdateRequest,
  WorkspaceSkillListResponse,
} from "@zora/shared";

import { dedupeRequest } from "./dedupe-request";
import { getServerBaseUrl } from "./env";
import { modelDirectoryRevision } from "./model-directory-sync";

// --- Error types ---

export class ApiAuthError extends Error {
  constructor(message = "unauthorized") {
    super(message);
    this.name = "ApiAuthError";
  }
}

export class ApiApplicationError extends Error {
  code: string;
  constructor(
    code: string,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ApiApplicationError";
    this.code = code;
  }
}

// --- Existing ---

export async function createRun(
  payload: RunCreateRequest,
  options?: { accessToken?: string },
) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (options?.accessToken) {
    headers.Authorization = `Bearer ${options.accessToken}`;
  }

  const response = await fetch(`${getServerBaseUrl()}/api/agent/runs`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw new Error(`Run creation failed with status ${response.status}`);
  }

  return (await response.json()) as RunCreateResponse;
}

// --- Authenticated API ---

function authHeaders(accessToken: string): Record<string, string> {
  return { Authorization: `Bearer ${accessToken}` };
}

function authJsonHeaders(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    "content-type": "application/json",
  };
}

async function handleErrorResponse(response: Response): Promise<never> {
  if (response.status === 401) {
    throw new ApiAuthError();
  }
  const body = await response.json().catch(() => null);
  const code = body?.error?.code ?? "application_error";
  const message =
    body?.error?.message ?? `Request failed (HTTP ${response.status})`;
  throw new ApiApplicationError(code, message, response.status);
}

async function apiResponse(
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const response = await fetch(`${getServerBaseUrl()}${path}`, init);
  if (!response.ok) return handleErrorResponse(response);
  return response;
}

async function apiRequest<T>(path: string, init?: RequestInit): Promise<T> {
  return (await apiResponse(path, init)).json();
}

async function apiVoid(path: string, init?: RequestInit): Promise<void> {
  await apiResponse(path, init);
}

export async function listPendingQuestionsHttp(
  accessToken: string,
  runId: string,
) {
  const result = await apiRequest<{ pendingQuestions: unknown[] }>(
    `/api/agent/runs/${encodeURIComponent(runId)}/questions/pending`,
    { headers: authHeaders(accessToken) },
  );
  return result.pendingQuestions.map((question) =>
    userQuestionRequestSchema.parse(question),
  );
}

export async function listSessionPendingQuestionsHttp(
  accessToken: string,
  sessionId: string,
) {
  const result = await apiRequest<{ pendingQuestions: unknown[] }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/questions/pending`,
    { headers: authHeaders(accessToken) },
  );
  return result.pendingQuestions.map((question) =>
    userQuestionRequestSchema.parse(question),
  );
}

export async function submitQuestionAnswerHttp(
  accessToken: string,
  payload: {
    runId: string;
    sessionId: string;
    questionId: string;
    action: "submit" | "cancel";
    answers?: UserQuestionAnswerItem[];
  },
) {
  return apiRequest<{ status: string }>(
    `/api/agent/runs/${encodeURIComponent(payload.runId)}/questions/${encodeURIComponent(payload.questionId)}/answer`,
    {
      method: "POST",
      headers: authJsonHeaders(accessToken),
      body: JSON.stringify({
        sessionId: payload.sessionId,
        action: payload.action,
        answers: payload.answers,
      }),
    },
  );
}

export async function fetchViewer(
  accessToken: string,
): Promise<ViewerResponse> {
  return apiRequest("/api/viewer", {
    headers: authHeaders(accessToken),
  });
}

export async function fetchProjects(
  accessToken: string,
): Promise<ProjectListResponse> {
  return apiRequest("/api/projects", {
    headers: authHeaders(accessToken),
  });
}

export async function createProject(
  accessToken: string,
  data: ProjectCreateRequest,
): Promise<ProjectCreateResponse> {
  return apiRequest("/api/projects", {
    method: "POST",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify(data),
  });
}

export async function deleteProject(
  accessToken: string,
  projectId: string,
  permanent = false,
): Promise<void> {
  return apiVoid(
    `/api/projects/${projectId}${permanent ? "?permanent=true" : ""}`,
    {
      method: "DELETE",
      headers: authHeaders(accessToken),
    },
  );
}

export async function fetchProject(
  accessToken: string,
  projectId: string,
): Promise<{
  project: { id: string; name: string };
}> {
  return apiRequest(`/api/projects/${projectId}`, {
    headers: authHeaders(accessToken),
  });
}

export async function updateProject(
  accessToken: string,
  projectId: string,
  data: ProjectUpdateRequest,
): Promise<void> {
  return apiVoid(`/api/projects/${projectId}`, {
    method: "PATCH",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify(data),
  });
}

// --- Canvas API ---

export async function fetchWorkflowCanvas(
  accessToken: string,
  canvasId: string,
  recoverJobs = false,
): Promise<{ canvas: WorkflowCanvasDetail }> {
  return apiRequest(
    `/api/workflow-canvases/${canvasId}${recoverJobs ? "?recoverJobs=true" : ""}`,
    { headers: authHeaders(accessToken) },
  );
}

export async function saveWorkflowCanvas(
  accessToken: string,
  canvasId: string,
  content: WorkflowCanvasContent,
  expectedVersion: number,
): Promise<{ version: number }> {
  return apiRequest(`/api/workflow-canvases/${canvasId}`, {
    method: "PUT",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify({ content, expectedVersion }),
  });
}

export async function createImageGenerationJob(
  accessToken: string,
  request: CreateImageJobRequest,
): Promise<JobResponse> {
  return apiRequest("/api/jobs/image-generation", {
    method: "POST",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify(request),
  });
}

export async function createVideoGenerationJob(
  accessToken: string,
  request: CreateVideoJobRequest,
): Promise<JobResponse> {
  return apiRequest("/api/jobs/video-generation", {
    method: "POST",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify(request),
  });
}

export async function generateCanvasText(
  accessToken: string,
  payload: GenerateCanvasTextRequest,
  signal: AbortSignal,
) {
  return generateCanvasTextResponseSchema.parse(
    await apiRequest("/api/generate/text", {
      method: "POST",
      headers: authJsonHeaders(accessToken),
      body: JSON.stringify(payload),
      signal,
    }),
  );
}

export async function uploadThumbnail(
  accessToken: string,
  projectId: string,
  blob: Blob,
): Promise<void> {
  const formData = new FormData();
  formData.append("file", blob, "thumbnail.webp");
  return apiVoid(`/api/projects/${projectId}/thumbnail`, {
    method: "PUT",
    headers: authHeaders(accessToken),
    body: formData,
  });
}

// --- Settings API ---

export async function updateProfile(
  accessToken: string,
  data: { displayName: string },
): Promise<ProfileUpdateResponse> {
  return apiRequest("/api/viewer/profile", {
    method: "PATCH",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify(data),
  });
}

export const imageActionsChannel = "zora:image-actions";

export async function fetchWorkspaceSettings(
  accessToken: string,
): Promise<WorkspaceSettingsResponse> {
  return apiRequest("/api/workspace/settings", {
    headers: authHeaders(accessToken),
  });
}

export async function updateWorkspaceSettings(
  accessToken: string,
  data: WorkspaceSettingsUpdateRequest,
): Promise<WorkspaceSettingsResponse> {
  return apiRequest("/api/workspace/settings", {
    method: "PUT",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify(data),
  });
}

export function fetchModels(accessToken?: string): Promise<ModelListResponse> {
  return dedupeRequest(
    `agent-models:${modelDirectoryRevision()}:${accessToken ?? "anonymous"}`,
    async () => {
      const response = await fetch(`${getServerBaseUrl()}/api/models`, {
        ...(accessToken ? { headers: authHeaders(accessToken) } : {}),
      });
      if (!response.ok) {
        throw new Error(`Failed to fetch models: ${response.status}`);
      }
      return (await response.json()) as ModelListResponse;
    },
  );
}

// --- Chat Session API ---

export function fetchSessions(
  accessToken: string,
  canvasId: string,
): Promise<SessionListResponse> {
  return dedupeRequest(`sessions:${canvasId}`, async () => {
    return apiRequest<SessionListResponse>(
      `/api/canvases/${canvasId}/sessions`,
      { headers: authHeaders(accessToken) },
    );
  });
}

export async function createSession(
  accessToken: string,
  canvasId: string,
  title?: string,
): Promise<SessionCreateResponse> {
  return apiRequest(`/api/canvases/${canvasId}/sessions`, {
    method: "POST",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify(title ? { title } : {}),
  });
}

export async function updateSessionTitle(
  accessToken: string,
  sessionId: string,
  title: string,
): Promise<void> {
  return apiVoid(`/api/sessions/${sessionId}`, {
    method: "PATCH",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify({ title }),
  });
}

export async function deleteSession(
  accessToken: string,
  sessionId: string,
): Promise<void> {
  return apiVoid(`/api/sessions/${sessionId}`, {
    method: "DELETE",
    headers: authHeaders(accessToken),
  });
}

export async function fetchMessages(
  accessToken: string,
  sessionId: string,
  page?: {
    limit?: number | undefined;
    before?: string | undefined;
    after?: string | undefined;
    messageId?: string | undefined;
  },
  signal?: AbortSignal,
): Promise<MessageListResponse> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(page ?? {}))
    if (value !== undefined) query.set(key, String(value));
  return apiRequest(
    `/api/sessions/${sessionId}/messages${query.size ? `?${query}` : ""}`,
    { headers: authHeaders(accessToken), ...(signal ? { signal } : {}) },
  );
}

export async function fetchSessionStats(
  accessToken: string,
  sessionId: string,
): Promise<SessionStats> {
  return sessionStatsSchema.parse(
    await apiRequest(`/api/sessions/${sessionId}/stats`, {
      headers: authHeaders(accessToken),
    }),
  );
}

export async function saveMessage(
  accessToken: string,
  sessionId: string,
  data: ChatMessageCreateRequest,
): Promise<MessageCreateResponse> {
  return apiRequest(`/api/sessions/${sessionId}/messages`, {
    method: "POST",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify(data),
  });
}

// --- Upload API ---

export async function uploadFile(
  accessToken: string,
  file: File,
  projectId?: string,
  canvasId?: string,
): Promise<UploadResponse> {
  const formData = new FormData();
  formData.append("file", file);
  if (projectId) {
    formData.append("projectId", projectId);
  }
  if (canvasId) {
    formData.append("canvasId", canvasId);
  }

  return apiRequest("/api/uploads", {
    method: "POST",
    headers: authHeaders(accessToken),
    body: formData,
  });
}

export async function getAssetUrl(
  accessToken: string,
  assetId: string,
  signal?: AbortSignal,
): Promise<AssetSignedUrlResponse> {
  return apiRequest(`/api/uploads/${assetId}/url`, {
    headers: authHeaders(accessToken),
    ...(signal ? { signal } : {}),
  });
}

export async function deleteAsset(
  accessToken: string,
  assetId: string,
): Promise<void> {
  return apiVoid(`/api/uploads/${assetId}`, {
    method: "DELETE",
    headers: authHeaders(accessToken),
  });
}

// --- Canvas-Native Generation API ---

export async function fetchImageModels(imageTools = false): Promise<{
  models: ImageModelInfo[];
}> {
  return dedupeRequest(
    `${imageTools ? "image-tool-models" : "image-models"}:${modelDirectoryRevision()}`,
    async () => {
      const response = await fetch(
        `${getServerBaseUrl()}/api/image-models${imageTools ? "?imageTools=true" : ""}`,
      );
      if (!response.ok) {
        throw new Error(`Failed to fetch image models: ${response.status}`);
      }
      return (await response.json()) as { models: ImageModelInfo[] };
    },
  );
}

export async function fetchVideoModels(): Promise<{
  models: VideoModelInfo[];
}> {
  const response = await fetch(`${getServerBaseUrl()}/api/video-models`);
  if (!response.ok) {
    throw new Error(`Failed to fetch video models: ${response.status}`);
  }
  return (await response.json()) as { models: VideoModelInfo[] };
}

// --- Jobs API ---

export async function createImageRegionEditJob(
  accessToken: string,
  request: ImageToolRequest,
  signal?: AbortSignal,
): Promise<JobResponse> {
  return apiRequest("/api/jobs/image-region-edit", {
    method: "POST",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify(request),
    ...(signal ? { signal } : {}),
  });
}

export async function fetchJob(
  accessToken: string,
  jobId: string,
  signal?: AbortSignal,
): Promise<JobResponse> {
  return apiRequest(`/api/jobs/${jobId}`, {
    headers: authHeaders(accessToken),
    ...(signal ? { signal } : {}),
  });
}

export async function cancelJob(
  accessToken: string,
  jobId: string,
): Promise<JobResponse> {
  return apiRequest(`/api/jobs/${jobId}/cancel`, {
    method: "POST",
    headers: authHeaders(accessToken),
  });
}

// --- Skills API ---

export async function fetchSkills(
  accessToken: string,
): Promise<SkillListResponse> {
  return apiRequest("/api/skills", {
    headers: authHeaders(accessToken),
  });
}

export async function fetchSkillDetail(
  accessToken: string,
  id: string,
): Promise<SkillDetailResponse> {
  return apiRequest(`/api/skills/${id}`, {
    headers: authHeaders(accessToken),
  });
}

export async function createSkill(
  accessToken: string,
  data: SkillCreateRequest,
): Promise<SkillDetailResponse> {
  return apiRequest("/api/skills", {
    method: "POST",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify(data),
  });
}

export async function updateSkill(
  accessToken: string,
  id: string,
  data: SkillUpdateRequest,
): Promise<SkillDetailResponse> {
  return apiRequest(`/api/skills/${id}`, {
    method: "PUT",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify(data),
  });
}

export async function deleteSkill(
  accessToken: string,
  id: string,
): Promise<void> {
  return apiVoid(`/api/skills/${id}`, {
    method: "DELETE",
    headers: authHeaders(accessToken),
  });
}

export async function fetchSkillFiles(
  accessToken: string,
  skillId: string,
): Promise<SkillFilesResponse> {
  return apiRequest(`/api/skills/${skillId}/files`, {
    headers: authHeaders(accessToken),
  });
}

// --- Workspace Skills API ---

export async function fetchWorkspaceSkills(
  accessToken: string,
): Promise<WorkspaceSkillListResponse> {
  return apiRequest("/api/workspaces/skills", {
    headers: authHeaders(accessToken),
  });
}

export async function installSkill(
  accessToken: string,
  skillId: string,
): Promise<void> {
  return apiVoid("/api/workspaces/skills", {
    method: "POST",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify({ skillId }),
  });
}

export async function uninstallSkill(
  accessToken: string,
  skillId: string,
): Promise<void> {
  return apiVoid(`/api/workspaces/skills/${skillId}`, {
    method: "DELETE",
    headers: authHeaders(accessToken),
  });
}

export async function toggleSkill(
  accessToken: string,
  skillId: string,
  enabled: boolean,
): Promise<void> {
  return apiVoid(`/api/workspaces/skills/${skillId}`, {
    method: "PATCH",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify({ enabled }),
  });
}

// --- Marketplace API ---

export async function searchMarketplace(
  accessToken: string,
  query: string,
  page = 1,
  limit = 20,
): Promise<MarketplaceSearchResponse> {
  const params = new URLSearchParams({
    q: query,
    page: String(page),
    limit: String(limit),
  });
  return apiRequest(`/api/skills/marketplace/search?${params}`, {
    headers: authHeaders(accessToken),
  });
}

export async function getMarketplaceDetail(
  accessToken: string,
  packageName: string,
): Promise<MarketplaceDetail> {
  const params = new URLSearchParams({ name: packageName });
  return apiRequest(`/api/skills/marketplace/detail?${params}`, {
    headers: authHeaders(accessToken),
  });
}

export async function installMarketplaceSkill(
  accessToken: string,
  packageName: string,
): Promise<SkillDetailResponse> {
  return apiRequest("/api/skills/marketplace/install", {
    method: "POST",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify({ packageName }),
  });
}

export async function importSkillFromUrl(
  accessToken: string,
  url: string,
): Promise<SkillDetailResponse> {
  return apiRequest("/api/skills/import", {
    method: "POST",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify({ url }),
  });
}

export async function createLayerDecompositionJob(
  accessToken: string,
  input: ReturnType<typeof layerDecompositionRequestSchema.parse>,
): Promise<JobResponse> {
  const { note, options, ...request } =
    layerDecompositionRequestSchema.parse(input);
  return apiRequest("/api/jobs/layer-decomposition", {
    method: "POST",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify({
      ...request,
      ...(note ? { note } : {}),
      ...(options ? { options } : {}),
    }),
  });
}

export async function compositeLayerFrameApi(
  accessToken: string,
  input: ReturnType<typeof layerCompositeRequestSchema.parse>,
  signal?: AbortSignal,
) {
  return layerCompositeResponseSchema.parse(
    await apiRequest("/api/layer-frames/composite", {
      method: "POST",
      headers: authJsonHeaders(accessToken),
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    }),
  );
}

export async function persistWebImage(
  accessToken: string,
  payload: (typeof persistWebImageRequestSchema)["_output"],
) {
  return persistWebImageResponseSchema.parse(
    await apiRequest("/api/web-images/persist", {
      method: "POST",
      headers: authJsonHeaders(accessToken),
      body: JSON.stringify(payload),
    }),
  );
}

export async function refreshWebImageTokens(
  accessToken: string,
  payload: (typeof refreshWebImageTokensRequestSchema)["_output"],
) {
  return refreshWebImageTokensResponseSchema.parse(
    await apiRequest("/api/web-images/refresh-tokens", {
      method: "POST",
      headers: authJsonHeaders(accessToken),
      body: JSON.stringify(payload),
    }),
  );
}
