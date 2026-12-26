// Adapted from stablyai/orca (src/main/codex-accounts/managed-homes/codex-managed-home-path.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
import { randomUUID } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { agentAccountIdSchema, agentEngineIdSchema } from "@zora/shared";

const STAGING_DIR_PREFIX = ".staging-";

async function ensureDirectory(path: string) {
  try {
    await mkdir(path, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  const info = await lstat(path);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    (await realpath(path)) !== path
  )
    throw new Error("Invalid managed account directory");
  await chmod(path, 0o700);
}

async function verifyRealDirectory(path: string) {
  const info = await lstat(path);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    (await realpath(path)) !== path
  )
    throw new Error("Invalid managed account directory");
}

async function checkedProviderRoot(dataRoot: string, agentId: string) {
  agentEngineIdSchema.parse(agentId);
  if (!["codex", "claude"].includes(agentId))
    throw new Error("Managed accounts are not supported");
  const root = await realpath(dataRoot);
  for (const name of [".codex", ".claude"]) {
    const protectedPath = join(await realpath(homedir()), name);
    const rel = relative(protectedPath, root);
    if (
      !rel ||
      (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`))
    )
      throw new Error("Managed storage overlaps a system account");
  }
  return root;
}

async function checkedRoot(
  dataRoot: string,
  agentId: string,
  accountId: string,
) {
  agentAccountIdSchema.parse(accountId);
  if (accountId === "system")
    throw new Error("Managed accounts are not supported");
  return checkedProviderRoot(dataRoot, agentId);
}

export async function createManagedAccountDirectory(
  dataRoot: string,
  agentId: string,
  accountId: string,
) {
  const root = await checkedRoot(dataRoot, agentId, accountId);
  let path = root;
  for (const segment of ["agent-accounts", agentId, accountId]) {
    path = join(path, segment);
    await ensureDirectory(path);
  }
  return path;
}

export async function createStagingAccountDirectory(
  dataRoot: string,
  agentId: string,
) {
  const root = await checkedProviderRoot(dataRoot, agentId);
  let path = root;
  for (const segment of [
    "agent-accounts",
    agentId,
    `${STAGING_DIR_PREFIX}${randomUUID()}`,
  ]) {
    path = join(path, segment);
    await ensureDirectory(path);
  }
  return path;
}

export async function getManagedAccountDirectory(
  dataRoot: string,
  agentId: string,
  accountId: string,
) {
  let path = await checkedRoot(dataRoot, agentId, accountId);
  for (const segment of ["agent-accounts", agentId, accountId]) {
    path = join(path, segment);
    await verifyRealDirectory(path);
  }
  return path;
}

export async function promoteStagingAccountDirectory(
  dataRoot: string,
  agentId: string,
  stagingDir: string,
  targetAccountId: string,
) {
  const root = await checkedRoot(dataRoot, agentId, targetAccountId);
  const accountsDir = join(root, "agent-accounts");
  await verifyRealDirectory(accountsDir);
  const providerDir = join(accountsDir, agentId);
  await verifyRealDirectory(providerDir);
  await verifyRealDirectory(stagingDir);
  const stagingReal = await realpath(stagingDir);
  if (
    dirname(stagingReal) !== providerDir ||
    !basename(stagingReal).startsWith(STAGING_DIR_PREFIX)
  )
    throw new Error("Invalid staging account directory");
  const targetDir = join(providerDir, targetAccountId);
  let existingTarget = false;
  try {
    await verifyRealDirectory(targetDir);
    existingTarget = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (!existingTarget) {
    await rename(stagingReal, targetDir);
    await chmod(targetDir, 0o700);
    return targetDir;
  }
  const quarantine = join(providerDir, `.replace-${randomUUID()}`);
  await rename(targetDir, quarantine);
  try {
    await rename(stagingReal, targetDir);
    await chmod(targetDir, 0o700);
  } catch (error) {
    await rename(quarantine, targetDir).catch(() => undefined);
    throw error;
  }
  await rm(quarantine, { recursive: true, force: true }).catch(() => undefined);
  return targetDir;
}

export async function removeStagingAccountDirectory(stagingDir: string) {
  if (!basename(stagingDir).startsWith(STAGING_DIR_PREFIX))
    throw new Error("Invalid staging account directory");
  try {
    await verifyRealDirectory(stagingDir);
    await rm(stagingDir, { recursive: true, force: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function cleanupStaleStagingDirectories(dataRoot: string) {
  let root: string;
  try {
    root = await realpath(dataRoot);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  const accountsDir = join(root, "agent-accounts");
  try {
    await verifyRealDirectory(accountsDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    return;
  }
  for (const agentId of ["codex", "claude"] as const) {
    const providerDir = join(accountsDir, agentId);
    try {
      await verifyRealDirectory(providerDir);
    } catch {
      continue;
    }
    const entries = await readdir(providerDir).catch(() => []);
    for (const entry of entries) {
      if (!entry.startsWith(STAGING_DIR_PREFIX)) continue;
      await removeStagingAccountDirectory(join(providerDir, entry)).catch(
        () => undefined,
      );
    }
  }
}

export async function removeManagedAccountDirectory(
  dataRoot: string,
  agentId: string,
  accountId: string,
) {
  try {
    const path = await getManagedAccountDirectory(dataRoot, agentId, accountId);
    await rm(path, { recursive: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function quarantineManagedAccountDirectory(
  dataRoot: string,
  agentId: string,
  accountId: string,
) {
  const original = await getManagedAccountDirectory(
    dataRoot,
    agentId,
    accountId,
  );
  const quarantine = join(dirname(original), `.remove-${randomUUID()}`);
  await rename(original, quarantine);
  return {
    commit: () => rm(quarantine, { recursive: true }),
    rollback: () => rename(quarantine, original),
  };
}

export function resolveAccountEnv(
  env: NodeJS.ProcessEnv,
  agentId: string,
  managedHome?: string,
): NodeJS.ProcessEnv {
  const { CODEX_HOME: _codex, CLAUDE_CONFIG_DIR: _claude, ...base } = env;
  if (!managedHome) return base;
  if (agentId === "codex") return { ...base, CODEX_HOME: managedHome };
  if (agentId === "claude") return { ...base, CLAUDE_CONFIG_DIR: managedHome };
  throw new Error("Managed accounts are not supported");
}
