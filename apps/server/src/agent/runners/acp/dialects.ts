// Adapted from stablyai/orca src/main/acp/acp-dialects/gemini-dialect.ts,
// opencode-dialect.ts, provider-billing-refusal.ts and provider-usage-limit-ending.ts
// Source revision: d79403de. MIT License, Copyright (c) 2026 Lovecast Inc.
import { z } from "zod";

const billingRefusal =
  /\b(?:insufficient[ _-]?(?:balance|quota|credits?|account funds)|credit limit exceeded|payment required|account invoice is overdue|billing_(?:error|not_configured)|deactivated_workspace|usage_not_included|please add or update your payment method to continue)\b/i;
const openCodeFailure = z.object({
  errorName: z.enum(["provider.quota", "provider.rate-limit"]),
  status: z.number().optional(),
  resetsAt: z.number().optional(),
  retryAfterMs: z.number().nonnegative().optional(),
});

/** Only recognized quota failures are eligible for account switching. */
export function classifyAcpFailure(
  agentId: string,
  error: { code?: number; message?: string; data?: unknown },
  now = Date.now(),
) {
  const message = error.message ?? "";
  if (error.code === 402 || billingRefusal.test(message))
    return { kind: "billing" as const };
  // Copilot CLI issue #2843 documents this message in ACP mode; do not match arbitrary model prose.
  if (
    (agentId === "copilot" ||
      agentId === "copilot-acp" ||
      agentId === "github-copilot-cli") &&
    (error.code === 429 ||
      /^You(?:’|'|’)ve reached your weekly rate limit\./i.test(message) ||
      /^Error: You have exceeded your monthly quota\b/i.test(message))
  )
    return { kind: "rate_limit" as const };
  if (
    (agentId === "antigravity" || agentId === "antigravity-acp") &&
    (error.code === 429 || /\bRESOURCE_EXHAUSTED\b/.test(message))
  )
    return { kind: "rate_limit" as const };
  if (["gemini", "claude-acp"].includes(agentId) && error.code === 429)
    return { kind: "rate_limit" as const };
  if (agentId === "opencode" || agentId === "opencode-v2") {
    const parsed = openCodeFailure.safeParse(error.data);
    if (parsed.success && parsed.data.status !== 402) {
      const reset =
        parsed.data.resetsAt ??
        (parsed.data.retryAfterMs === undefined
          ? undefined
          : now + parsed.data.retryAfterMs);
      return {
        kind: "rate_limit" as const,
        ...(reset !== undefined && Number.isSafeInteger(reset) && reset > now
          ? { resetsAt: reset }
          : {}),
      };
    }
  }
  return { kind: "other" as const };
}

// Adapted from stablyai/orca src/main/acp/acp-dialects/antigravity-quota-notice.ts
// MIT License, Copyright (c) 2026 Lovecast Inc.
const antigravityQuotaNotice =
  /^\u26a0 (?:(?:Individual|Third-party|Weekly) quota reached|(?:5-hour|Weekly) (?:third-party )?(?:(?:usage|quota) )?limit reached|(?:Third-party (?:usage|quota)|Usage|Quota) limit reached|You have exhausted your (?:quota|capacity) on this model)\b/;

/** Only the CLI's single-line warning frame is a reliable quota signal. */
export function isAntigravityQuotaNotice(agentId: string, update: unknown) {
  if (agentId !== "antigravity-acp" && agentId !== "antigravity") return false;
  const parsed = z
    .object({
      sessionUpdate: z.literal("agent_message_chunk"),
      content: z.object({
        type: z.literal("text"),
        text: z.string().max(2048),
      }),
    })
    .safeParse(update);
  if (!parsed.success) return false;
  const text = parsed.data.content.text.trim();
  return !text.includes("\n") && antigravityQuotaNotice.test(text);
}

/** Copilot reports this specific provider notice as an ACP assistant chunk in some releases. */
export function isCopilotQuotaNotice(agentId: string, update: unknown) {
  if (
    agentId !== "copilot" &&
    agentId !== "copilot-acp" &&
    agentId !== "github-copilot-cli"
  )
    return false;
  const parsed = z
    .object({
      sessionUpdate: z.literal("agent_message_chunk"),
      content: z.object({
        type: z.literal("text"),
        text: z.string().max(2048),
      }),
    })
    .safeParse(update);
  if (!parsed.success) return false;
  const text = parsed.data.content.text.trim();
  return (
    !text.includes("\n") &&
    /^(?:You(?:'|’)ve reached your weekly rate limit\.|Error: You have exceeded your monthly quota\b)/i.test(
      text,
    )
  );
}

// Adapted from stablyai/orca src/main/acp/acp-dialects/provider-reset-wait.ts
// MIT License, Copyright (c) 2026 Lovecast Inc.
export function providerResetAt(
  text: string,
  now = Date.now(),
): number | undefined {
  const lead =
    /\b(?:resets? (?:in|after)|(?:retry|try again) in)\s+~?\s*/i.exec(text);
  if (!lead) return undefined;
  let rest = text.slice(lead.index + lead[0].length);
  let total = 0;
  for (let index = 0; index < 6; index++) {
    const part =
      /^(\d{1,9}(?:\.\d{1,12})?)\s*(milliseconds?|ms|days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])(?:\s*,)?(?:\s*and)?\s*/i.exec(
        rest,
      );
    if (!part) break;
    const unit = part[2]?.toLowerCase() ?? "";
    const scale =
      unit === "ms" || unit.startsWith("milli")
        ? 1
        : unit === "m" || unit.startsWith("mi")
          ? 60_000
          : unit.startsWith("h")
            ? 3_600_000
            : unit.startsWith("d")
              ? 86_400_000
              : 1_000;
    total += Number(part[1]) * scale;
    rest = rest.slice(part[0].length);
  }
  const result = Math.round(now + total);
  return total > 0 && Number.isSafeInteger(result) && total <= 366 * 86_400_000
    ? result
    : undefined;
}
