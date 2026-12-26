import { getServerBaseUrl } from "../env";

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

export function authHeaders(accessToken: string): Record<string, string> {
  return { Authorization: `Bearer ${accessToken}` };
}

export function authJsonHeaders(accessToken: string): Record<string, string> {
  return {
    Authorization: `Bearer ${accessToken}`,
    "content-type": "application/json",
  };
}

export async function handleErrorResponse(response: Response): Promise<never> {
  if (response.status === 401) {
    throw new ApiAuthError();
  }
  const body = await response.json().catch(() => null);
  const code = body?.error?.code ?? "application_error";
  const message =
    body?.error?.message ?? `Request failed (HTTP ${response.status})`;
  throw new ApiApplicationError(code, message, response.status);
}

export async function apiResponse(
  path: string,
  init?: RequestInit,
): Promise<Response> {
  const response = await fetch(`${getServerBaseUrl()}${path}`, init);
  if (!response.ok) return handleErrorResponse(response);
  return response;
}

export async function apiRequest<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  return (await apiResponse(path, init)).json();
}

export async function apiVoid(path: string, init?: RequestInit): Promise<void> {
  await apiResponse(path, init);
}
