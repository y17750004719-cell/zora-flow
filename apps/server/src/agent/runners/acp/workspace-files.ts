import { constants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { pathWithinWorkspace } from "./permissions.js";
import { workspaceWritePath } from "./workspace-write-path.js";

const maxBytes = 10 * 1024 * 1024;

/** Recheck the resolved target and its identity after opening, before any I/O. */
async function openWorkspaceFile(
  workspace: string,
  path: string,
  write: boolean,
) {
  if (!isAbsolute(path)) throw new Error("Workspace path denied");
  const target = write
    ? await workspaceWritePath(workspace, path, true)
    : undefined;
  const resolved = target?.path ?? (await realpath(path));
  if (!write && !(await pathWithinWorkspace(workspace, path)))
    throw new Error("Workspace path denied");
  const handle = await open(
    resolved,
    (write ? constants.O_WRONLY : constants.O_RDONLY) |
      constants.O_NOFOLLOW |
      (write && !target?.exists
        ? constants.O_CREAT | constants.O_EXCL | constants.O_TRUNC
        : 0),
    0o600,
  );
  try {
    const [opened, current] = await Promise.all([
      handle.stat(),
      stat(await realpath(path)),
    ]);
    if (
      !opened.isFile() ||
      (write && opened.nlink !== 1) ||
      opened.dev !== current.dev ||
      opened.ino !== current.ino ||
      !(await pathWithinWorkspace(workspace, path))
    )
      throw new Error("Workspace file changed");
    if (opened.size > maxBytes) throw new Error("Workspace file too large");
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function readWorkspaceText(
  workspace: string,
  path: string,
  line?: number | null,
  limit?: number | null,
) {
  if (
    (line != null && (!Number.isSafeInteger(line) || line < 1)) ||
    (limit != null && (!Number.isSafeInteger(limit) || limit < 0))
  )
    throw new Error("Invalid line range");
  const file = await openWorkspaceFile(workspace, path, false);
  try {
    const content = await file.readFile("utf8");
    if (line == null && limit == null) return content;
    return content
      .split("\n")
      .slice(
        (line ?? 1) - 1,
        limit == null ? undefined : (line ?? 1) - 1 + limit,
      )
      .join("\n");
  } finally {
    await file.close();
  }
}

export async function writeWorkspaceText(
  workspace: string,
  path: string,
  content: string,
) {
  if (Buffer.byteLength(content) > maxBytes)
    throw new Error("Workspace file too large");
  const file = await openWorkspaceFile(workspace, path, true);
  try {
    await file.truncate(0);
    await file.writeFile(content, "utf8");
  } finally {
    await file.close();
  }
}
