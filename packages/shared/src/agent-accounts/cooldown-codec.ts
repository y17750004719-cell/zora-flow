// Adapted from stablyai/orca (src/shared/agent-accounts/account-cooldown-codec.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
type P = "codex" | "claude" | "antigravity";
const CODEX_W = /^x\.w\.([1-9]\d{0,6})$/;
const CL_B = new Set(
  "c.5h c.7d c.fableWeekly c.ordinaryWeekly c.credits".split(" "),
);
const AGY_B =
  /^a\.(?:all|gemini|3p|(?:gemini|3p)\.(?:5h|weekly)|id\.(?:all|gemini|3p)\.[A-Za-z0-9._-]{1,64})$/;
const AGY_LEG = ["gemini", "3p", "all"] as const;
export type CooldownMap = Readonly<Record<string, number>>;
export type CooldownPayer =
  | { kind: "system" }
  | { kind: "managed"; id: string };
export type CooldownBucket = string;
export type CooldownMark = {
  key: string;
  bucket: CooldownBucket;
  until: number;
  legacy: boolean;
};
export type ProviderCooldownIndex = Map<string, readonly CooldownMark[]>;
type Payer = CooldownPayer;
const SYS: CooldownPayer = { kind: "system" };
const agySuf = (s: string) =>
  AGY_LEG.find((x) => s.endsWith(`:${x}`) && s.length > x.length + 1);
export const canonicalCooldownPayerId = (p: P, id: string) =>
  p === "antigravity" ? id.replace(/^auth:oauth-business:(?!boot:)/, "") : id;
export const cooldownPayerMapKey = (x: CooldownPayer) =>
  x.kind === "system" ? "s" : `m:${x.id}`;
const canon = canonicalCooldownPayerId;
export const hostCooldownPayer = (p: P, id?: string | null, cov = false) =>
  cov || id === null || id === "system"
    ? SYS
    : id && id.length <= 256
      ? { kind: "managed" as const, id: canon(p, id) }
      : undefined;
function safePart(v: string, dec: boolean): string | undefined {
  try {
    const r = dec ? (v.length <= 3072 ? decodeURIComponent(v) : "") : v;
    const ok = r && r.length <= 256 && (!dec || encodeURIComponent(r) === v);
    return ok ? (dec ? r : encodeURIComponent(r)) : undefined;
  } catch {
    return undefined;
  }
}
const validB = (p: P, t: string) => {
  const cx =
    t === "x.credits" ||
    ((m) => m > 0 && m <= 525_600)(Number(CODEX_W.exec(t)?.[1] ?? 0));
  return (
    t === "all" ||
    (p === "claude" ? CL_B.has(t) : p === "antigravity" ? AGY_B.test(t) : cx)
  );
};
export const encodeAccountCooldownKey = (p: P, x: Payer, b = "all") => {
  const id = x.kind === "managed" ? safePart(canon(p, x.id), false) : undefined;
  const sys = `v1:s:${b}`;
  return !validB(p, b)
    ? undefined
    : x.kind === "system"
      ? sys
      : id && `v1:m:${id}:${b}`;
};
export function decodeAccountCooldownKey(p: P, raw: string) {
  const agy = p === "antigravity";
  if (!raw || raw.length > 3200 || raw === "system") {
    return raw && raw === "system"
      ? { payer: SYS, bucket: "all", legacy: true }
      : undefined;
  }
  if (raw.startsWith("v1:")) {
    const pts = raw.split(":");
    const [, k, a, b] = pts;
    const tok =
      k === "s" && pts.length === 3
        ? a
        : k === "m" && pts.length === 4
          ? b
          : "";
    const id =
      k === "m" && a && tok && validB(p, tok) ? safePart(a, true) : undefined;
    const payer: Payer | undefined =
      k === "s" ? SYS : id ? { kind: "managed", id: canon(p, id) } : undefined;
    return tok && validB(p, tok) && payer
      ? { payer, bucket: tok, legacy: false }
      : undefined;
  }
  const g = agy ? agySuf(raw) : undefined;
  const id = canon(p, g ? raw.slice(0, -(g.length + 1)) : raw);
  const b = g ? `a.${g}` : "all";
  return id
    ? { payer: { kind: "managed" as const, id }, bucket: b, legacy: true }
    : undefined;
}
