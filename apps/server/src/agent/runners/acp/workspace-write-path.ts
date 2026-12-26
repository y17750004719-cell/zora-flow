import { lstat, mkdir, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

function within(root: string, target: string) {
  const rel = relative(root, target);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

/**
 * Validate each component before creating it. macOS Node has no openat: this
 * guard assumes no hostile concurrent process can rewrite workspace paths.
 * It is an ACP capability boundary, not an operating-system sandbox.
 */
export async function workspaceWritePath(
  workspace: string,
  target: string,
  createParents: boolean,
) {
  if (!isAbsolute(workspace) || !isAbsolute(target))
    throw new Error("Workspace path denied");
  const lexicalRoot = resolve(workspace);
  const lexicalTarget = resolve(target);
  if (!within(lexicalRoot, lexicalTarget) || lexicalRoot === lexicalTarget)
    throw new Error("Workspace path denied");
  const root = await realpath(lexicalRoot);
  const parts = relative(lexicalRoot, lexicalTarget).split(sep);
  const name = parts.pop();
  if (!name) throw new Error("Workspace path denied");
  let parent = root;
  let absent = false;
  for (const part of parts) {
    const next = join(parent, part);
    if (!within(root, next)) throw new Error("Workspace path denied");
    if (!absent) {
      try {
        const entry = await lstat(next);
        if (
          entry.isSymbolicLink() ||
          !entry.isDirectory() ||
          !within(root, await realpath(next))
        )
          throw new Error("Workspace path denied");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        if (createParents) {
          await mkdir(next, { mode: 0o700 });
          const entry = await lstat(next);
          if (
            entry.isSymbolicLink() ||
            !entry.isDirectory() ||
            !within(root, await realpath(next))
          )
            throw new Error("Workspace path denied");
        } else absent = true;
      }
    }
    parent = next;
  }
  const path = join(parent, name);
  if (!within(root, path)) throw new Error("Workspace path denied");
  if (absent) return { path, exists: false };
  try {
    const entry = await lstat(path);
    if (
      entry.isSymbolicLink() ||
      !entry.isFile() ||
      !within(root, await realpath(path))
    )
      throw new Error("Workspace path denied");
    return { path, exists: true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { path, exists: false };
  }
}
