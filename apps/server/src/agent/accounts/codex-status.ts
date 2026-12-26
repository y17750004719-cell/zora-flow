import { randomUUID } from "node:crypto";
import { structuredLogger } from "../../utils/structured-logger.js";
import { ActiveProcessRegistry } from "../process-registry.js";
import { CodexAppServerClient } from "../runners/codex/app-server-client.js";
import { resolveCodexBinary } from "../runners/codex/probe.js";
import {
  type CodexSpawnPermissionConfig,
  buildCodexSpawnSpec,
} from "../runners/codex/sandbox.js";
import { readCodexUsageAuth } from "./usage-providers/auth-readers.js";

export type CodexAccountIdentityResult = {
  loggedIn: boolean;
  email?: string;
  planType?: string;
  probeFailed?: boolean;
};

export async function readCodexAccountIdentity(
  dataRoot: string,
  config: CodexSpawnPermissionConfig,
  managedHome?: string,
): Promise<CodexAccountIdentityResult> {
  const processes = new ActiveProcessRegistry();
  let client: CodexAppServerClient | undefined;
  let cleanup: (() => Promise<void>) | undefined;
  try {
    const binary = await resolveCodexBinary(config);
    // Status queries are strictly read-only and must never require workspaceDir.
    const spec = await buildCodexSpawnSpec(
      config,
      dataRoot,
      undefined,
      managedHome,
      { effectivePermissionMode: "safe" },
    );
    cleanup = spec.cleanup;
    client = new CodexAppServerClient(
      binary,
      spec,
      processes,
      `status-${randomUUID()}`,
    );
    await client.initialize();
    const result = await client.accountRead<{
      account?: { email?: string; planType?: string } | null;
    }>();
    return {
      loggedIn: Boolean(result.account),
      ...(typeof result.account?.email === "string"
        ? { email: result.account.email }
        : {}),
      ...(typeof result.account?.planType === "string"
        ? { planType: result.account.planType }
        : {}),
    };
  } catch (error) {
    structuredLogger.warn("codex_account_identity_probe_failed", {
      managed: Boolean(managedHome),
      error: error instanceof Error ? error.message : String(error),
    });
    // Fall back to local auth.json identity when codex app-server transiently fails/times out.
    const fallback = await readCodexUsageAuth(managedHome).catch(() => null);
    if (fallback?.loggedIn) {
      return {
        loggedIn: true,
        ...(fallback.email ? { email: fallback.email } : {}),
        ...(fallback.planType ? { planType: fallback.planType } : {}),
        probeFailed: true,
      };
    }
    return { loggedIn: false, probeFailed: true };
  } finally {
    await client?.close().catch(() => undefined);
    await cleanup?.();
    await processes.terminateAll();
  }
}
