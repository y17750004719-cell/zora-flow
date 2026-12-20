import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryStore } from "@langchain/langgraph";
import { FilesystemBackend } from "deepagents";
import { afterEach, describe, expect, it } from "vitest";

import { createDevelopmentBackend } from "../../../../apps/server/src/agent/backends/dev.js";
import { createProductionBackendFactory } from "../../../../apps/server/src/agent/backends/prod.js";
import { ReadOnlyBackend } from "../../../../apps/server/src/agent/backends/readonly-backend.js";

describe("ReadOnlyBackend", () => {
  let root: string;

  afterEach(async () => {
    if (root) await rm(root, { force: true, recursive: true });
  });

  it("allows reads and blocks file, edit, upload, and command operations", async () => {
    root = await mkdtemp(join(tmpdir(), "zora-readonly-"));
    await writeFile(join(root, "existing.txt"), "unchanged");
    const backend = new ReadOnlyBackend(
      new FilesystemBackend({ rootDir: root, virtualMode: true }),
    );

    expect(await backend.read("/existing.txt")).toContain("unchanged");
    expect(await backend.lsInfo("/")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "/existing.txt" }),
      ]),
    );
    const rejection = {
      code: "readonly_mode",
      message: "Agent read-only mode: file changes are disabled.",
    };
    expect(await backend.write("/new.txt", "new")).toEqual({
      ...rejection,
      error: rejection.message,
      path: "/new.txt",
    });
    expect(await backend.edit("/existing.txt", "unchanged", "changed")).toEqual(
      {
        ...rejection,
        error: rejection.message,
        path: "/existing.txt",
      },
    );
    expect(
      await backend.uploadFiles([
        ["/upload.txt", new Uint8Array()],
        ["/other.txt", new Uint8Array()],
      ]),
    ).toEqual([
      { ...rejection, path: "/upload.txt", error: "permission_denied" },
      { ...rejection, path: "/other.txt", error: "permission_denied" },
    ]);
    expect(await backend.uploadFiles([])).toEqual([]);
    expect("execute" in backend).toBe(false);
    expect(await readFile(join(root, "existing.txt"), "utf8")).toBe(
      "unchanged",
    );
  });

  it("denies writes across every production storage route", async () => {
    root = await mkdtemp(join(tmpdir(), "zora-readonly-routes-"));
    const { factory } = createProductionBackendFactory("canvas-1", {
      sandboxRoot: root,
      skillsRoot: root,
      hasWorkspaceSkills: true,
    });
    const store = new InMemoryStore();
    const backend = factory({ state: {}, store });
    for (const path of [
      "/file.txt",
      "/workspace/file.txt",
      "/memories/file.txt",
      "/skills/file.txt",
      "/workspace-skills/file.txt",
    ]) {
      expect(await backend.write(path, "changed")).toHaveProperty("error");
      expect(await backend.edit(path, "old", "new")).toHaveProperty("error");
    }
    expect("execute" in backend).toBe(false);
    expect(await store.search(["projects"])).toEqual([]);
  });

  it("keeps local workspace reads available without a command backend", async () => {
    root = await mkdtemp(join(tmpdir(), "zora-readonly-dev-"));
    await mkdir(join(root, "skills"));
    await writeFile(join(root, "package.json"), '{"name":"demo"}');
    const result = createDevelopmentBackend({ agentFilesRoot: root });
    try {
      const backend = result.factory({ state: {} });
      expect(await backend.read("/workspace/package.json")).toContain('"demo"');
      expect(
        await backend.write("/workspace/package.json", "changed"),
      ).toHaveProperty("error");
      expect("execute" in backend).toBe(false);
    } finally {
      if (result.sandboxDir)
        await rm(result.sandboxDir, { force: true, recursive: true });
    }
  });
});
