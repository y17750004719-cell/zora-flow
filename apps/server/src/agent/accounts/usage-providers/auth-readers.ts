// Adapted from stablyai/orca (src/main/rate-limits/providers/codex/codex-backend-auth.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
// Adapted from stablyai/orca (src/main/rate-limits/providers/claude/claude-oauth-credentials.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
async function readFileJson(path: string): Promise<unknown> {
  try {
    const handle = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > 128_000) return null;
      return JSON.parse(await handle.readFile("utf8"));
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}
function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}
function decodeJwtPayload(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "string" || raw.length > 32_768) return null;
  const parts = raw.trim().split(".");
  if (parts.length < 2 || !parts[1]) return null;
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    );
    return record(payload) ? payload : null;
  } catch {
    return null;
  }
}

function extractCodexJwtIdentity(tokens: Record<string, unknown>) {
  let email: string | undefined;
  let planType: string | undefined;
  for (const payload of [
    decodeJwtPayload(tokens.id_token),
    decodeJwtPayload(tokens.access_token),
  ]) {
    if (!payload) continue;
    if (!email) {
      if (typeof payload.email === "string" && payload.email.trim()) {
        email = payload.email.trim();
      } else if (
        record(payload["https://api.openai.com/profile"]) &&
        typeof payload["https://api.openai.com/profile"].email === "string" &&
        payload["https://api.openai.com/profile"].email.trim()
      ) {
        email = payload["https://api.openai.com/profile"].email.trim();
      }
    }
    if (!planType) {
      const authClaim = payload["https://api.openai.com/auth"];
      if (
        record(authClaim) &&
        typeof authClaim.chatgpt_plan_type === "string" &&
        authClaim.chatgpt_plan_type.trim()
      ) {
        planType = authClaim.chatgpt_plan_type.trim();
      }
    }
  }
  return {
    ...(email ? { email } : {}),
    ...(planType ? { planType } : {}),
  };
}

export async function readCodexUsageAuth(
  managedHome?: string,
  userHome = homedir(),
): Promise<{
  loggedIn: boolean;
  token?: string;
  accountId?: string;
  email?: string;
  planType?: string;
} | null> {
  const auth = await readFileJson(
    join(managedHome ?? join(userHome, ".codex"), "auth.json"),
  );
  if (!record(auth)) return null;
  if (!record(auth.tokens) || typeof auth.tokens.access_token !== "string")
    return typeof auth.OPENAI_API_KEY === "string" && auth.OPENAI_API_KEY
      ? { loggedIn: true }
      : null;
  const jwtIdentity = extractCodexJwtIdentity(auth.tokens);
  return {
    loggedIn: true,
    token: auth.tokens.access_token,
    ...(typeof auth.tokens.account_id === "string"
      ? { accountId: auth.tokens.account_id }
      : {}),
    ...jwtIdentity,
  };
}
export async function readClaudeOAuthToken(
  managedHome?: string,
  userHome = homedir(),
) {
  const configDir = managedHome ?? join(userHome, ".claude");
  const source = await readFileJson(join(configDir, ".credentials.json"));
  if (!record(source) || !record(source.claudeAiOauth)) return null;
  const oauth = source.claudeAiOauth;
  return typeof oauth.accessToken === "string" &&
    oauth.accessToken &&
    (typeof oauth.expiresAt !== "number" || oauth.expiresAt > Date.now())
    ? oauth.accessToken
    : null;
}

export function parseCursorToken(raw: string | null) {
  if (!raw || raw.length > 32_768) return null;
  const parts = raw.trim().split(".");
  if (parts.length < 2 || !parts[1]) return null;
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    );
    if (
      !record(payload) ||
      typeof payload.sub !== "string" ||
      !payload.sub.trim() ||
      (typeof payload.exp === "number" && payload.exp * 1000 <= Date.now())
    )
      return null;
    return { subject: payload.sub.trim(), token: raw.trim() };
  } catch {
    return null;
  }
}
