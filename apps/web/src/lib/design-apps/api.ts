import {
  apiResponse,
  authHeaders,
  authJsonHeaders,
} from "@/lib/server-api/client";
import {
  type DesignAppId,
  designAppResponseSchema,
  designAppsResponseSchema,
} from "@zora/shared";

const path = "/api/design-apps";

export async function fetchDesignApps(token: string, signal?: AbortSignal) {
  const response = await apiResponse(path, {
    headers: authHeaders(token),
    cache: "no-store",
    ...(signal ? { signal } : {}),
  });
  return designAppsResponseSchema.parse(await response.json()).apps;
}

export async function setDesignAppEnabled(
  token: string,
  id: DesignAppId,
  enabled: boolean,
) {
  const response = await apiResponse(`${path}/${id}`, {
    method: "PATCH",
    headers: authJsonHeaders(token),
    body: JSON.stringify({ enabled }),
  });
  return designAppResponseSchema.parse(await response.json()).app;
}

async function postDesignAppAction(
  token: string,
  id: DesignAppId,
  action: "verify" | "install",
) {
  const response = await apiResponse(`${path}/${id}/${action}`, {
    method: "POST",
    headers: authHeaders(token),
  });
  return designAppResponseSchema.parse(await response.json()).app;
}

export const verifyDesignApp = (token: string, id: DesignAppId) =>
  postDesignAppAction(token, id, "verify");

export const installDesignApp = (token: string, id: DesignAppId) =>
  postDesignAppAction(token, id, "install");
