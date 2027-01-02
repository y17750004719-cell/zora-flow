import { getServerBaseUrl } from "@/lib/env";
import {
  apiResponse,
  authHeaders,
  authJsonHeaders,
  handleErrorResponse,
} from "@/lib/server-api/client";
import {
  OPEN_PENCIL_FIG_MIME,
  type OpenPencilSaveDocumentRequest,
  type OpenPencilStandaloneWorkspace,
  openPencilConflictErrorSchema,
  openPencilDocumentSchema,
  openPencilRevisionSchema,
  openPencilStandaloneCreateDocResponseSchema,
  openPencilStandaloneWorkspaceResponseSchema,
  openPencilStatusResponseSchema,
} from "@zora/shared";

export async function fetchOpenPencilStatus(signal: AbortSignal) {
  const response = await fetch(
    `${getServerBaseUrl()}/api/editors/open-pencil/status`,
    {
      signal,
      cache: "no-store",
      credentials: "omit",
    },
  );
  if (!response.ok)
    throw new Error("无法查询 OpenPencil 状态，请检查 Zora 服务。");
  const status = openPencilStatusResponseSchema.parse(await response.json());
  if (status.available) {
    const url = status.url ? new URL(status.url) : null;
    if (
      !url ||
      url.protocol !== "http:" ||
      url.hostname !== "127.0.0.1" ||
      !url.port ||
      url.origin !== status.origin ||
      url.origin === window.location.origin ||
      url.username ||
      url.password
    ) {
      throw new Error("OpenPencil 未配置独立回环地址。");
    }
  }
  return status;
}

export class OpenPencilConflictError extends Error {
  constructor(
    readonly currentRevision: number,
    message: string,
  ) {
    super(message);
  }
}

const documentPath = (id: string) =>
  `/api/design-documents/${encodeURIComponent(id)}`;

async function parseDocument(response: Response) {
  return openPencilDocumentSchema.parse(await response.json());
}

export async function createOpenPencilDocument(
  accessToken: string,
  projectId: string,
  file?: File,
  canvasId?: string,
  signal?: AbortSignal,
) {
  const query = canvasId ? `?${new URLSearchParams({ canvasId })}` : "";
  const form = file ? new FormData() : null;
  if (form && file) form.set("file", file);
  return parseDocument(
    await apiResponse(
      `/api/projects/${encodeURIComponent(projectId)}/design-documents${query}`,
      {
        method: "POST",
        headers: form ? authHeaders(accessToken) : authJsonHeaders(accessToken),
        body: form ?? "{}",
        ...(signal ? { signal } : {}),
      },
    ),
  );
}

export async function fetchOpenPencilDocument(
  accessToken: string,
  id: string,
  signal: AbortSignal,
) {
  return parseDocument(
    await apiResponse(documentPath(id), {
      headers: authHeaders(accessToken),
      signal,
      cache: "no-store",
    }),
  );
}

export async function fetchOpenPencilSource(
  accessToken: string,
  id: string,
  signal: AbortSignal,
) {
  const response = await apiResponse(`${documentPath(id)}/source`, {
    headers: authHeaders(accessToken),
    signal,
    cache: "no-store",
  });
  return {
    bytes: await response.blob(),
    revision: openPencilRevisionSchema.parse(
      Number(response.headers.get("X-Zora-Document-Revision")),
    ),
  };
}

export async function saveOpenPencilDocument(
  accessToken: string,
  id: string,
  request: OpenPencilSaveDocumentRequest,
  file: File,
  signal: AbortSignal,
) {
  const params = new URLSearchParams({
    baseRevision: String(request.baseRevision),
    commitId: request.commitId,
  });
  const url = `${getServerBaseUrl()}${documentPath(id)}/source?${params}`;
  const init = {
    method: "PUT",
    headers: {
      ...authHeaders(accessToken),
      "Content-Type": OPEN_PENCIL_FIG_MIME,
    },
    body: file,
    signal,
  };
  const response = await fetch(url, init).catch((error: unknown) => {
    if (!(error instanceof TypeError) || signal.aborted) throw error;
    return fetch(url, init);
  });
  if (response.status === 409) {
    const { error } = openPencilConflictErrorSchema.parse(
      await response.json(),
    );
    throw new OpenPencilConflictError(error.currentRevision, error.message);
  }
  if (!response.ok) return handleErrorResponse(response);
  return parseDocument(response);
}

export async function copyOpenPencilDocument(
  accessToken: string,
  id: string,
  file: File,
  signal: AbortSignal,
) {
  return parseDocument(
    await apiResponse(`${documentPath(id)}/copy`, {
      method: "POST",
      headers: {
        ...authHeaders(accessToken),
        "Content-Type": OPEN_PENCIL_FIG_MIME,
      },
      body: file,
      signal,
    }),
  );
}

export async function fetchStandaloneOpenPencilWorkspace(
  accessToken: string,
  signal: AbortSignal,
): Promise<OpenPencilStandaloneWorkspace> {
  const response = await apiResponse(
    "/api/editors/open-pencil/standalone-workspace",
    {
      method: "POST",
      headers: authHeaders(accessToken),
      cache: "no-store",
      signal,
    },
  );
  return openPencilStandaloneWorkspaceResponseSchema.parse(
    await response.json(),
  );
}

export async function createStandaloneOpenPencilDocument(
  accessToken: string,
  input: { title?: string; folderId?: string } = {},
  signal?: AbortSignal,
) {
  const response = await apiResponse(
    "/api/editors/open-pencil/standalone-documents",
    {
      method: "POST",
      headers: authJsonHeaders(accessToken),
      body: JSON.stringify(input),
      ...(signal ? { signal } : {}),
    },
  );
  return openPencilStandaloneCreateDocResponseSchema.parse(
    await response.json(),
  );
}
