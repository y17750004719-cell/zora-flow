import { setTimeout as delay } from "node:timers/promises";
// Adapted from stablyai/orca (src/main/rate-limits/providers/opencode-go/opencode-go-usage-api.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
// Adapted from stablyai/orca (src/main/rate-limits/providers/opencode-go/opencode-go-status-parsing.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
import { resolveConnectionFetch } from "../../../net/outbound-proxy.js";
import { readBoundedText } from "./http-helpers.js";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function window(value: unknown, windowDurationMins: number) {
  if (
    !record(value) ||
    typeof value.percent !== "number" ||
    !Number.isFinite(value.percent)
  )
    return null;
  const reset =
    typeof value.resetsAt === "string"
      ? Date.parse(value.resetsAt)
      : Number.NaN;
  return {
    usedPercent: Math.min(100, Math.max(0, value.percent)),
    windowDurationMins,
    resetsAt: Number.isFinite(reset) ? reset : null,
  };
}
export function parseOpenCodeGoUsagePayload(value: unknown) {
  if (!record(value) || !record(value.usage)) return null;
  const session = window(value.usage.rolling, 300);
  const weekly = window(value.usage.weekly, 10080);
  return session && weekly
    ? { session, weekly, monthly: window(value.usage.monthly, 43200) }
    : null;
}
export async function fetchOpenCodeGoUsage(
  apiKey: string,
  fetcher: typeof fetch = resolveConnectionFetch(undefined),
) {
  try {
    const signal = AbortSignal.timeout(15_000);
    let response: Response | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        response = await fetcher("https://opencode.ai/zen/go/v1/usage", {
          headers: {
            Authorization: `Bearer ${apiKey}`,
            Accept: "application/json",
          },
          redirect: "error",
          signal,
        });
        break;
      } catch (error) {
        const cause = error instanceof Error ? error.cause : undefined;
        const code =
          cause && typeof cause === "object" && "code" in cause
            ? cause.code
            : undefined;
        if (
          attempt === 2 ||
          signal.aborted ||
          typeof code !== "string" ||
          ![
            "ECONNRESET",
            "ECONNABORTED",
            "UND_ERR_SOCKET",
            "UND_ERR_CONNECT_TIMEOUT",
            "ETIMEDOUT",
            "ENETUNREACH",
            "EHOSTUNREACH",
            "EAI_AGAIN",
          ].includes(code)
        )
          throw error;
        await delay(400, undefined, { signal });
      }
    }
    if (!response) return { status: "error" as const };
    if (!response.ok) {
      let errorType: unknown;
      try {
        const body: unknown = JSON.parse(await readBoundedText(response, 4000));
        if (record(body) && record(body.error)) errorType = body.error.type;
      } catch {
        /* Ignore untrusted error bodies. */
      }
      return {
        status:
          errorType === "EntitlementError"
            ? ("unavailable" as const)
            : response.status === 401 || errorType === "AuthError"
              ? ("unauthorized" as const)
              : ("error" as const),
      };
    }
    const contentLength = Number(response.headers.get("content-length"));
    if (contentLength > 1_000_000) {
      await response.body?.cancel();
      return { status: "error" as const };
    }
    const text = await readBoundedText(response, 1_000_000);
    if (text.length > 1_000_000) return { status: "error" as const };
    const windows = parseOpenCodeGoUsagePayload(JSON.parse(text));
    return windows
      ? { status: "available" as const, windows }
      : { status: "error" as const };
  } catch {
    return { status: "error" as const };
  }
}
