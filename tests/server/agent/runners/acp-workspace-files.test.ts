import {
  access,
  link,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  readWorkspaceText,
  writeWorkspaceText,
} from "../../../../apps/server/src/agent/runners/acp/workspace-files.js";

it("guards workspace file operations against traversal and symlink escapes", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-acp-files-"));
  try {
    const workspace = join(root, "workspace");
    await mkdir(workspace);
    const file = join(workspace, "file");
    const outside = join(root, "outside");
    await writeFile(file, "one\ntwo\nthree");
    await writeFile(outside, "untouched");
    await symlink(outside, join(workspace, "link"));
    expect(await readWorkspaceText(workspace, file, 2, 1)).toBe("two");
    await writeWorkspaceText(workspace, file, "updated");
    expect(await readFile(file, "utf8")).toBe("updated");
    await expect(
      writeWorkspaceText(workspace, join(workspace, "link"), "bad"),
    ).rejects.toThrow();
    await expect(readWorkspaceText(workspace, outside)).rejects.toThrow();
    await writeWorkspaceText(workspace, join(workspace, "new"), "created");
    expect(await readFile(join(workspace, "new"), "utf8")).toBe("created");
    const nested = join(workspace, "a", "b", "file");
    await writeWorkspaceText(workspace, nested, "nested");
    expect(await readFile(nested, "utf8")).toBe("nested");
    await expect(
      writeWorkspaceText(workspace, join(root, "outside-new"), "bad"),
    ).rejects.toThrow();
    await expect(access(join(root, "outside-new"))).rejects.toThrow();
    await symlink(root, join(workspace, "outside-dir"));
    await expect(
      writeWorkspaceText(
        workspace,
        join(workspace, "outside-dir", "new"),
        "bad",
      ),
    ).rejects.toThrow();
    await expect(access(join(root, "new"))).rejects.toThrow();
    await symlink(join(root, "missing"), join(workspace, "dangling"));
    await expect(
      writeWorkspaceText(workspace, join(workspace, "dangling"), "bad"),
    ).rejects.toThrow();
    await expect(access(join(root, "missing"))).rejects.toThrow();
    await link(outside, join(workspace, "hardlink"));
    await expect(
      writeWorkspaceText(workspace, join(workspace, "hardlink"), "bad"),
    ).rejects.toThrow();
    expect(await readFile(outside, "utf8")).toBe("untouched");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
