import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createManagedAccountDirectory } from "../../../../apps/server/src/agent/accounts/account-dirs.js";
import { createAccountStatusReader } from "../../../../apps/server/src/agent/accounts/account-status.js";

it("reads Claude ACP managed credentials from the Claude account directory", async () => {
  const root = await mkdtemp(join(tmpdir(), "acp-account-status-"));
  try {
    const home = await createManagedAccountDirectory(
      root,
      "claude",
      "account-a",
    );
    const status = vi.fn(async () => ({ loggedIn: true, authMode: "apiKey" }));
    const reader = createAccountStatusReader({
      dataRoot: root,
      fingerprint: async () => "fixture",
      claudeStatus: status,
      claudeUsage: async () => ({ status: "unavailable" }),
    });
    expect(
      await reader.read("claude-acp", {
        id: "account-a",
        kind: "managed",
        paused: false,
        createdAt: "2026-01-01T00:00:00Z",
      }),
    ).toMatchObject({ loggedIn: true, usageStatus: "unavailable" });
    expect(status).toHaveBeenCalledWith(home);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
