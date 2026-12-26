// Adapted from stablyai/orca (src/shared/agent-accounts/next-account-in-order.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
/** Candidates after `currentId` in saved order, wrapping around to earlier accounts. */
export function accountsAfterInOrder<T extends { id: string }>(
  ordered: readonly T[],
  currentId: string | null | undefined,
): T[] {
  const index = currentId
    ? ordered.findIndex((account) => account.id === currentId)
    : -1;
  if (index < 0) {
    return ordered.filter((account) => account.id !== currentId);
  }
  return [...ordered.slice(index + 1), ...ordered.slice(0, index)];
}

type QuotaWindow = { usedPercent: number; resetsAt: number | null };
type QuotaReading = {
  status: "ok" | "unavailable" | "error";
  session?: QuotaWindow | null;
  weekly?: QuotaWindow | null;
  monthly?: QuotaWindow | null;
  fableWeekly?: QuotaWindow | null;
};
export function subscriptionSpentUntil(
  reading: QuotaReading | null,
  modelWindow: "fableWeekly" | undefined,
  now: number,
): number | null | undefined {
  if (reading?.status !== "ok") return undefined;
  const spent = [
    reading.session,
    reading.weekly,
    reading.monthly,
    ...(modelWindow ? [reading.fableWeekly] : []),
  ].filter((window): window is QuotaWindow =>
    Boolean(window && window.usedPercent >= 100),
  );
  if (!spent.length) return undefined;
  if (spent.some((window) => window.resetsAt === null)) return null;
  const reset = Math.max(...spent.map((window) => window.resetsAt ?? 0));
  return reset > now ? reset : undefined;
}
type QuotaScope = "fable" | "ordinary" | "gemini" | "3p" | "all" | "unknown";
export type AccountQuotaDemand = {
  provider: "codex" | "claude" | "antigravity";
  scope: QuotaScope;
  integration?: string;
};
export function deriveAccountQuotaDemand(input: {
  provider: AccountQuotaDemand["provider"];
  model?: string;
  group?: string;
  integration?: string;
}): AccountQuotaDemand {
  const group = input.group?.trim();
  const model = input.model?.trim();
  const integration = input.integration?.trim();
  let scope: QuotaScope = group === "unknown" ? "unknown" : "all";
  if (input.provider === "claude") {
    const fable =
      group === "fable" ||
      /^(?:(?:[a-z]+\.)?anthropic[/.])?(?:claude-)?fable(?=$|[-\s\d[])/i.test(
        model || group || "",
      );
    scope =
      group === "unknown" || group === "all"
        ? group
        : fable
          ? "fable"
          : "ordinary";
  } else if (input.provider === "antigravity") {
    const gemini =
      !group &&
      (integration === "google" ||
        /^(?:google\/)?(?:gemini|gemma)-|^tab_/i.test(model ?? ""));
    const thirdParty =
      !group &&
      (["anthropic", "openai"].includes(integration ?? "") ||
        /^(?:anthropic\/|openai\/)?(?:claude-|gpt-|o[134](?:-|$))/i.test(
          model ?? "",
        ));
    scope =
      group === "gemini" || group === "3p"
        ? group
        : gemini
          ? "gemini"
          : thirdParty
            ? "3p"
            : "unknown";
  }
  return {
    provider: input.provider,
    scope,
    ...(integration ? { integration } : {}),
  };
}
