import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { readCredentialPathsFingerprint } from "../../../../apps/server/src/agent/accounts/account-fingerprint.js";

it("detects credential changes without reading their contents", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zora-fingerprint-"));
  try {
    const file = join(dir, "auth.json");
    expect(await readCredentialPathsFingerprint([file])).toBe("missing");
    await writeFile(file, "one");
    const first = await readCredentialPathsFingerprint([file]);
    await writeFile(file, "changed");
    expect(await readCredentialPathsFingerprint([file])).not.toBe(first);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it("invalidates cached account status on fingerprint change", async () => {
  const { createAccountStatusReader } = await import(
    "../../../../apps/server/src/agent/accounts/account-status.js"
  );
  let fingerprint = "one";
  const codexAuth = vi.fn(async () => ({
    token: "fixture-token",
    loggedIn: true,
  }));
  const codexUsage = vi.fn(async () => ({
    status: "available" as const,
    planType: "plus",
    primary: null,
    secondary: null,
  }));
  const reader = createAccountStatusReader({
    dataRoot: "/unused",
    fingerprint: async () => fingerprint,
    codexAuth,
    codexUsage,
  });
  const account = {
    id: "system",
    kind: "system" as const,
    paused: false,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
  const first = await reader.read("codex", account);
  await reader.read("codex", account);
  expect(codexAuth).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(first)).not.toContain("fixture-token");
  fingerprint = "two";
  await reader.read("codex", account);
  expect(codexAuth).toHaveBeenCalledTimes(2);
});
