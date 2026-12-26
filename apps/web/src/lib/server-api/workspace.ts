import type {
  ImageModelInfo,
  ModelListResponse,
  ProfileUpdateResponse,
  ProjectCreateRequest,
  ProjectCreateResponse,
  ProjectListResponse,
  ProjectUpdateRequest,
  VideoModelInfo,
  ViewerResponse,
  WorkspaceSettingsResponse,
  WorkspaceSettingsUpdateRequest,
} from "@zora/shared";
import { dedupeRequest } from "../dedupe-request";
import { getServerBaseUrl } from "../env";
import { modelDirectoryRevision } from "../model-directory-sync";
import { apiRequest, apiVoid, authHeaders, authJsonHeaders } from "./client";
export type { ImageModelInfo, VideoModelInfo } from "@zora/shared";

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
