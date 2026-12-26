import {
  access,
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

const race = vi.hoisted(() => ({
  beforeOpen: undefined as (() => Promise<void>) | undefined,
}));
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    open: async (...args: Parameters<typeof fs.open>) => {
      const beforeOpen = race.beforeOpen;
      race.beforeOpen = undefined;
      if (beforeOpen) await beforeOpen();
      return fs.open(...args);
    },
  };
});

import { writeWorkspaceText } from "../../../../apps/server/src/agent/runners/acp/workspace-files.js";

it("does not create an outside file when a validated parent is replaced before open", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-acp-swap-"));
  const workspace = join(root, "workspace");
  const parent = join(workspace, "parent");
  const moved = join(root, "moved");
  const outside = join(root, "outside");
  try {
    await mkdir(workspace);
    await mkdir(parent);
    await mkdir(outside);
    await writeFile(join(parent, "file"), "original");
    race.beforeOpen = async () => {
      await rename(parent, moved);
      await symlink(outside, parent);
    };
    await expect(
      writeWorkspaceText(workspace, join(parent, "file"), "replacement"),
    ).rejects.toThrow();
    await expect(access(join(outside, "file"))).rejects.toThrow();
    expect(
      await (await import("node:fs/promises")).readFile(
        join(moved, "file"),
        "utf8",
      ),
    ).toBe("original");
  } finally {
    race.beforeOpen = undefined;
    await rm(root, { recursive: true, force: true });
  }
});
