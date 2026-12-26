// Adapted from stablyai/orca (src/main/rate-limits/providers/deepseek/deepseek-fetcher.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
import { z } from "zod";
import { resolveConnectionFetch } from "../../../net/outbound-proxy.js";
import { readBoundedText } from "./http-helpers.js";

const numeric = z
  .string()
  .max(64)
  .regex(/^-?\d+(?:\.\d+)?$/);
const payloadSchema = z.object({
  is_available: z.boolean(),
  balance_infos: z
    .array(
      z.object({
        currency: z
          .string()
          .trim()
          .regex(/^[a-z]{3}$/i),
        total_balance: numeric,
        granted_balance: numeric,
        topped_up_balance: numeric,
      }),
    )
    .max(8),
});

export function parseDeepSeekBalancePayload(value: unknown) {
  const parsed = payloadSchema.safeParse(value);
  if (!parsed.success) return null;
  const seen = new Set<string>();
  const balances = [];
  for (const row of parsed.data.balance_infos) {
    const currency = row.currency.toUpperCase();
    const totalBalance = Number(row.total_balance);
    const grantedBalance = Number(row.granted_balance);
    const toppedUpBalance = Number(row.topped_up_balance);
    if (
      seen.has(currency) ||
      ![totalBalance, grantedBalance, toppedUpBalance].every(Number.isFinite)
    )
      return null;
    seen.add(currency);
    balances.push({ currency, totalBalance, grantedBalance, toppedUpBalance });
  }
  if (parsed.data.is_available && !balances.length) return null;
  const rank = (currency: string) =>
    currency === "USD" ? 0 : currency === "CNY" ? 1 : 2;
  balances.sort(
    (a, b) =>
      rank(a.currency) - rank(b.currency) ||
      a.currency.localeCompare(b.currency),
  );
  return { available: parsed.data.is_available, balances };
}

export async function fetchDeepSeekUsage(
  apiKey: string | null,
  fetcher: typeof fetch = resolveConnectionFetch(undefined),
) {
  const base = {
    providerId: "deepseek",
    displayName: "DeepSeek API",
    category: "usage-only" as const,
    checkedAt: new Date().toISOString(),
  };
  if (!apiKey) return { ...base, status: "not-configured" as const };
  try {
    const response = await fetcher("https://api.deepseek.com/user/balance", {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        Accept: "application/json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return {
        ...base,
        status: "error" as const,
        message: `用量查询失败 (HTTP ${response.status})`,
      };
    }
    const value = parseDeepSeekBalancePayload(
      JSON.parse(await readBoundedText(response, 32_768)),
    );
    if (!value) throw new Error("Invalid response");
    return {
      ...base,
      status: "available" as const,
      balanceAvailable: value.available,
      balances: value.balances,
    };
  } catch {
    return { ...base, status: "error" as const, message: "用量查询失败" };
  }
}
