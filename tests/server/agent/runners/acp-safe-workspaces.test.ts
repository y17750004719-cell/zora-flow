import { access } from "node:fs/promises";
import { expect, it } from "vitest";
import { createSafeWorkspaces } from "../../../../apps/server/src/agent/runners/acp/safe-workspaces.js";

it("reuses a session cwd only for the same account and removes it after active runs finish", async () => {
  const pool = createSafeWorkspaces();
  const a = await pool.acquire("session", "system");
  const b = await pool.acquire("session", "system");
  const c = await pool.acquire("session", "other");
  expect(a.path).toBe(b.path);
  expect(c.path).not.toBe(a.path);
  const closing = pool.dispose();
  await access(a.path);
  a.release();
  b.release();
  c.release();
  await closing;
  await expect(access(a.path)).rejects.toThrow();
  await expect(pool.acquire("session", "system")).rejects.toThrow();
});
