import { mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  type BackendFactory,
  type BackendProtocol,
  CompositeBackend,
  StoreBackend,
} from "deepagents";
import { PROJECT_ROOT, resolveDataRoot } from "../../config/data-root.js";
import { ReadOnlyBackend } from "./readonly-backend.js";
import { ReadOnlyFilesystem } from "./readonly-filesystem.js";

const DEFAULT_SANDBOX_ROOT = join(resolveDataRoot(), "sandbox");
const DEFAULT_SKILLS_ROOT = join(PROJECT_ROOT, "skills");

/**
 * Create a production backend with per-run filesystem access.
 *
 * The default backend has no command execution capability.
 * 每个 canvasId 对应一个独立的工作目录，用完由 runtime.ts 清理。
 *
 * 文件持久化（/workspace/、/memories/）走 StoreBackend (FileStore)，
 * The agent wraps the complete route tree in a read-only backend.
 *
 * Routes:
 *   /workspace/        → StoreBackend (FileStore, per-project)
 *   /memories/         → StoreBackend (FileStore, per-project)
 *   /skills/           → FilesystemBackend (shared, read-only system skills)
 *   /workspace-skills/ → StoreBackend (user-installed workspace skills, optional)
 *   default            → FilesystemBackend (per-run temporary root)
 */
export function createProductionBackendFactory(
  canvasId: string,
  options?: {
    sandboxRoot?: string;
    skillsRoot?: string;
    hasWorkspaceSkills?: boolean;
  },
): { factory: BackendFactory; sandboxDir: string } {
  const sandboxRoot = resolve(options?.sandboxRoot ?? DEFAULT_SANDBOX_ROOT);
  const skillsRoot = resolve(options?.skillsRoot ?? DEFAULT_SKILLS_ROOT);

  // Per-run isolated directory
  const runId = crypto.randomUUID();
  const sandboxDir = join(sandboxRoot, runId);
  mkdirSync(sandboxDir, { recursive: true });
  const realSandboxDir = realpathSync(sandboxDir);

  const sandbox = new ReadOnlyFilesystem(sandboxDir);
  const skillsBackend = new ReadOnlyFilesystem(skillsRoot);

  const factory: BackendFactory = (stateAndStore) => {
    const routes: Record<string, BackendProtocol> = {
      // @deprecated Read-only legacy route; active bot memory lives in data/bot.
      "/memories/": new StoreBackend(stateAndStore, {
        namespace: ["projects", canvasId, "memories"],
      }),
      "/workspace/": new StoreBackend(stateAndStore, {
        namespace: ["projects", canvasId, "workspace"],
      }),
      "/skills/": skillsBackend,
    };

    if (options?.hasWorkspaceSkills) {
      routes["/workspace-skills/"] = new StoreBackend(stateAndStore, {
        namespace: ["projects", canvasId, "workspace-skills"],
      });
    }

    return new ReadOnlyBackend(new CompositeBackend(sandbox, routes));
  };

  return { factory, sandboxDir: realSandboxDir };
}
