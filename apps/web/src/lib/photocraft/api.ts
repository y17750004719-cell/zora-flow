import { getServerBaseUrl } from "@/lib/env";
import {
  apiResponse,
  authHeaders,
  authJsonHeaders,
  handleErrorResponse,
} from "@/lib/server-api/client";
import {
  PHOTOCRAFT_MIME,
  type PhotoCraftFillRequest,
  type PhotoCraftSaveDocumentRequest,
  photoCraftFillResponseSchema,
  photocraftConflictErrorSchema,
  photocraftDocumentSchema,
  photocraftStandaloneCreateDocResponseSchema,
  photocraftStatusResponseSchema,
} from "@zora/shared";

const prefix = "/api/editors/photocraft";
const path = (id: string) => `${prefix}/documents/${encodeURIComponent(id)}`;

export async function fetchPhotoCraftStatus(signal: AbortSignal) {
  const response = await apiResponse(`${prefix}/status`, {
    signal,
    cache: "no-store",
  });
  const status = photocraftStatusResponseSchema.parse(await response.json());
  if (!status.available || !status.url || !status.origin)
    throw new Error(
      status.reason === "disabled"
        ? "PhotoCraft 已停用，请前往设置 → 设计应用重新启用。"
        : status.reason === "missing_bundle"
          ? "PhotoCraft 资源包缺失，请前往设置 → 设计应用安装运行包。"
          : "PhotoCraft 暂不可用，请校验资源包并检查本地服务。",
    );
  const url = new URL(status.url);
  if (
    url.protocol !== "http:" ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    url.origin !== status.origin ||
    url.origin === location.origin ||
    url.username ||
    url.password
  )
    throw new Error("PhotoCraft 未配置独立回环地址。");
  return url;
}

export async function fetchPhotoCraftSource(
  accessToken: string,
  id: string,
  signal: AbortSignal,
) {
  const options = {
    headers: authHeaders(accessToken),
    signal,
    cache: "no-store" as const,
  };
  const document = photocraftDocumentSchema.parse(
    await (await apiResponse(path(id), options)).json(),
  );
  const response = await apiResponse(`${path(id)}/source`, options);
  if (
    Number(response.headers.get("X-Zora-Document-Revision")) !==
    document.revision
  )
    throw new Error("PhotoCraft 设计稿已更新，请重新打开。");
  return { document, bytes: await response.arrayBuffer() };
}

export async function createStandalonePhotoCraftDocument(
  token: string,
  folderId?: string,
) {
  const response = await apiResponse(`${prefix}/standalone-documents`, {
    method: "POST",
    headers: authJsonHeaders(token),
    body: JSON.stringify({ folderId }),
  });
  return photocraftStandaloneCreateDocResponseSchema.parse(
    await response.json(),
  );
}

export class PhotoCraftConflictError extends Error {}

export async function savePhotoCraftSnapshot(
  accessToken: string,
  id: string,
  request: PhotoCraftSaveDocumentRequest,
  project: ArrayBuffer,
  preview: ArrayBuffer,
  signal: AbortSignal,
) {
  const query = new URLSearchParams({
    ...request,
    baseRevision: String(request.baseRevision),
  });
  const form = new FormData();
  form.set(
    "project",
    new Blob([project], { type: PHOTOCRAFT_MIME }),
    "source.pcraft",
  );
  form.set(
    "preview",
    new Blob([preview], { type: "image/png" }),
    "preview.png",
  );
  const url = `${getServerBaseUrl()}${path(id)}/snapshot?${query}`;
  const init = {
    method: "PUT",
    headers: authHeaders(accessToken),
    body: form,
    signal,
  };
  const response = await fetch(url, init).catch((error: unknown) => {
    if (!(error instanceof TypeError) || signal.aborted) throw error;
    return fetch(url, init);
  });
  if (response.status === 409) {
    const { error } = photocraftConflictErrorSchema.parse(
      await response.json(),
    );
    throw new PhotoCraftConflictError(error.message);
  }
  if (!response.ok) return handleErrorResponse(response);
  return photocraftDocumentSchema.parse(await response.json());
}

export async function submitPhotoCraftFill(
  accessToken: string,
  payload: PhotoCraftFillRequest,
  files: { image: ArrayBuffer; mask: ArrayBuffer; references: File[] },
  signal: AbortSignal,
) {
  const form = new FormData();
  form.set("meta", JSON.stringify(payload));
  for (const key of ["image", "mask"] as const)
    form.set(key, new Blob([files[key]], { type: "image/png" }), `${key}.png`);
  for (const reference of files.references) form.append("reference", reference);
  const response = await apiResponse(`${prefix}/fill`, {
    method: "POST",
    headers: authHeaders(accessToken),
    body: form,
    signal,
  });
  return photoCraftFillResponseSchema.parse(await response.json());
}

export async function fetchPhotoCraftFillResult(
  accessToken: string,
  jobId: string,
  signal: AbortSignal,
) {
  const response = await apiResponse(
    `${prefix}/fill/${encodeURIComponent(jobId)}/result`,
    {
      headers: authHeaders(accessToken),
      cache: "no-store",
      signal,
    },
  );
  return response.arrayBuffer();
}

export async function cancelPhotoCraftFill(accessToken: string, jobId: string) {
  await apiResponse(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: "POST",
    headers: authHeaders(accessToken),
    signal: AbortSignal.timeout(8_000),
    keepalive: true,
  });
}
