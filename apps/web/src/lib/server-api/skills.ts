import type {
  MarketplaceDetail,
  MarketplaceSearchResponse,
  SkillCreateRequest,
  SkillDetailResponse,
  SkillFilesResponse,
  SkillListResponse,
  SkillUpdateRequest,
  WorkspaceSkillListResponse,
} from "@zora/shared";
import { apiRequest, apiVoid, authHeaders, authJsonHeaders } from "./client";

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
