import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ReadOnlyFilesystem } from "../../../../apps/server/src/agent/backends/readonly-filesystem.js";

describe("scoped filesystem reads", () => {
  let parent: string;
  afterEach(async () => {
    if (parent) await rm(parent, { recursive: true, force: true });
  });

  it("reads and searches the root without following sibling paths or symlinks", async () => {
    parent = await mkdtemp(join(tmpdir(), "zora-scoped-read-"));
    const root = join(parent, "project");
    const outside = join(parent, "project-secret");
    await mkdir(join(root, "nested"), { recursive: true });
    await mkdir(outside);
    await writeFile(
      join(root, "nested", "ok.ts"),
      "public content\nsecond line",
    );
    await writeFile(join(outside, "secret.txt"), "secret content");
    await symlink(outside, join(root, "escape"));
    await symlink(join(outside, "secret.txt"), join(root, "secret-link.txt"));
    const backend = new ReadOnlyFilesystem(root);

    expect(await backend.read("/nested/ok.ts", 1, 1)).toContain("second line");
    expect(await backend.globInfo("**/*.ts")).toEqual([
      { path: "/nested/ok.ts", is_dir: false },
    ]);
    expect(await backend.grepRaw("public", "/", "**/*.ts")).toEqual([
      { path: "/nested/ok.ts", line: 1, text: "public content" },
    ]);
    for (const path of [
      "/escape/secret.txt",
      "/secret-link.txt",
      "../project-secret/secret.txt",
      outside,
    ]) {
      expect(await backend.read(path)).not.toContain("secret content");
      await expect(backend.readRaw(path)).rejects.toThrow();
    }
    expect(await backend.globInfo("../project-secret/*")).toEqual([]);
    expect(await backend.globInfo("**/*")).toEqual([
      { path: "/nested/ok.ts", is_dir: false },
    ]);
    expect(await backend.grepRaw("secret")).toEqual([]);
    expect(await backend.grepRaw("secret", "/escape")).toEqual([]);
    expect(await backend.lsInfo("/escape")).toEqual([]);
    expect(await backend.downloadFiles(["/escape/secret.txt"])).toMatchObject([
      { content: null, error: "permission_denied" },
    ]);
  });
});
