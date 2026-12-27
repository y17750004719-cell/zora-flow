import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import {
  BotAnchorService,
  assetExists,
} from "../../../apps/server/src/features/bot/bot-anchor-service.js";
import { BotStorageService } from "../../../apps/server/src/features/bot/bot-storage-service.js";
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
it("checks workspace and deletion state before pinning", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zora-anchor-"));
  dirs.push(dir);
  const query = {
    select: vi.fn(),
    eq: vi.fn(),
    is: vi.fn(),
    maybeSingle: vi.fn(async () => ({ data: null, error: null })),
  };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.is.mockReturnValue(query);
  const client = { from: vi.fn(() => query) } as never;
  expect(await assetExists(client, "workspace-a", "asset:12345678")).toBe(
    false,
  );
  expect(query.eq).toHaveBeenCalledWith("workspace_id", "workspace-a");
  expect(query.is).toHaveBeenCalledWith("deleted_at", null);
  const service = new BotAnchorService(new BotStorageService(dir));
  await expect(
    service.add(
      "canvas-a",
      { assetRef: "asset:12345678", label: "图片", roleNote: "" },
      (ref) => assetExists(client, "workspace-a", ref),
    ),
  ).rejects.toMatchObject({ code: "invalid_asset_ref" });
});
