import type { BackgroundJob } from "@zora/shared";
import { getServerBaseUrl } from "./env";
export async function midjourneyRequest<T>(
  token: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const response = await fetch(`${getServerBaseUrl()}/api/midjourney/${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(value.message ?? "Midjourney 请求失败。");
  return value as T;
}
export type MjConnectionSummary = {
  connectionId: string;
  displayName: string;
  defaultSpeedMode: "default" | "fast" | "relax" | "turbo";
};
export const submitMidjourney = (
  token: string,
  operation: "imagine" | "action",
  body: unknown,
) =>
  midjourneyRequest<{ job: BackgroundJob }>(token, `jobs/${operation}`, body);

export const retryMidjourneyDownload = (
  token: string,
  jobId: string,
  body: { canvasId: string; nodeId: string },
) =>
  midjourneyRequest<{ job: BackgroundJob }>(
    token,
    `jobs/${encodeURIComponent(jobId)}/retry-download`,
    body,
  );
