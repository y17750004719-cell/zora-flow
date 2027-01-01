import type {
  AssetSignedUrlResponse,
  CreateImageJobRequest,
  CreateVideoJobRequest,
  ImageToolRequest,
  JobResponse,
  UploadResponse,
  WorkflowCanvasContent,
  WorkflowCanvasDetail,
} from "@zora/shared";
import {
  type GenerateCanvasTextRequest,
  generateCanvasTextResponseSchema,
  type layerCompositeRequestSchema,
  layerCompositeResponseSchema,
  layerDecompositionRequestSchema,
  type persistWebImageRequestSchema,
  persistWebImageResponseSchema,
  type refreshWebImageTokensRequestSchema,
  refreshWebImageTokensResponseSchema,
} from "@zora/shared";
import { apiRequest, apiVoid, authHeaders, authJsonHeaders } from "./client";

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

export async function uploadFile(
  accessToken: string,
  file: File,
  projectId?: string,
  canvasId?: string,
  signal?: AbortSignal,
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
    ...(signal ? { signal } : {}),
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
