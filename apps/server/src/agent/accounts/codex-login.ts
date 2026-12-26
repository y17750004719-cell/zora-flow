// Adapted from stablyai/orca (src/main/codex-accounts/login/codex-login-session.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
import { randomUUID } from "node:crypto";
import type { ActiveProcessRegistry } from "../process-registry.js";
import { CodexAppServerClient } from "../runners/codex/app-server-client.js";
import { resolveCodexBinary } from "../runners/codex/probe.js";
import {
  type CodexSpawnPermissionConfig,
  buildCodexSpawnSpec,
} from "../runners/codex/sandbox.js";
import { getManagedAccountDirectory } from "./account-dirs.js";
import type { LoginMethod } from "./login-manager.js";

export async function openCodexLogin(
  dataRoot: string,
  config: CodexSpawnPermissionConfig,
  managedHome: string,
  processes: ActiveProcessRegistry,
) {
  const binary = await resolveCodexBinary(config);
  const spec = await buildCodexSpawnSpec(
    config,
    dataRoot,
    undefined,
    managedHome,
    { effectivePermissionMode: "safe" },
  );
  let notify: ((ok: boolean) => void) | undefined;
  let loginId: string | undefined;
  let client: CodexAppServerClient | undefined;
  try {
    client = new CodexAppServerClient(
      binary,
      spec,
      processes,
      `login-${randomUUID()}`,
      (method, params) => {
        if (
          method !== "account/login/completed" ||
          !params ||
          typeof params !== "object"
        )
          return;
        const result = params as { loginId?: unknown; success?: unknown };
        if (
          typeof result.success === "boolean" &&
          (!loginId || result.loginId === loginId)
        )
          notify?.(result.success);
      },
      () => notify?.(false),
    );
    await client.initialize();
  } catch (error) {
    await client?.close().catch(() => undefined);
    await spec.cleanup();
    throw error;
  }
  const connection = client;
  return {
    async start(
      input: { method: LoginMethod; apiKey?: string },
      callback: (ok: boolean) => void,
    ) {
      if (input.method === "claude")
        throw new Error("Unsupported Codex login method");
      notify = callback;
      const result = await connection.request<{
        type: string;
        loginId?: string;
        authUrl?: string;
        verificationUrl?: string;
        userCode?: string;
      }>(
        "account/login/start",
        {
          type: input.method,
          ...(input.method === "apiKey" ? { apiKey: input.apiKey } : {}),
        },
        30_000,
      );
      if (result.type !== input.method)
        throw new Error("Invalid login response");
      loginId = result.loginId;
      if (input.method !== "apiKey" && !loginId)
        throw new Error("Missing login identifier");
      return {
        ...(result.authUrl ? { authUrl: result.authUrl } : {}),
        ...(result.verificationUrl
          ? { verificationUrl: result.verificationUrl }
          : {}),
        ...(result.userCode ? { userCode: result.userCode } : {}),
      };
    },
    async cancel() {
      if (loginId)
        await connection.request("account/login/cancel", { loginId });
    },
    async logout() {
      await connection.request("account/logout");
    },
    async close() {
      notify = undefined;
      try {
        await connection.close();
      } finally {
        await spec.cleanup();
      }
    },
  };
}

export async function logoutManagedCodex(
  dataRoot: string,
  config: CodexSpawnPermissionConfig,
  accountId: string,
  processes: ActiveProcessRegistry,
) {
  const managedHome = await getManagedAccountDirectory(
    dataRoot,
    "codex",
    accountId,
  );
  const transport = await openCodexLogin(
    dataRoot,
    config,
    managedHome,
    processes,
  );
  try {
    await transport.logout();
  } finally {
    await transport.close();
  }
}
