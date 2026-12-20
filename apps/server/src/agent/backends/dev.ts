import { mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  type BackendFactory,
  type BackendProtocol,
  CompositeBackend,
  type StateAndStore,
  StoreBackend,
} from "deepagents";
import { PROJECT_ROOT, resolveDataRoot } from "../../config/data-root.js";

import type { ServerEnv } from "../../config/env.js";
import type { AgentBackendResult } from "./index.js";
import { ReadOnlyBackend } from "./readonly-backend.js";
import { ReadOnlyFilesystem } from "./readonly-filesystem.js";

type AgentBackendEnv = Pick<ServerEnv, "agentFilesRoot" | "skillsRoot">;

const DEFAULT_DEV_SANDBOX_ROOT = join(resolveDataRoot(), "sandbox-dev");

/**
 * Create a development backend with a temporary filesystem root.
 *
 * Command execution is unavailable. The agent's workspace files
 * are stored locally at agentFilesRoot, and skills are loaded from skillsRoot.
 */
export function createDevelopmentBackend(
  env: AgentBackendEnv,
  options?: {
    /** Canvas ID — used for workspace-skills Store namespace when available. */
    canvasId?: string;
    /** When true, add a /workspace-skills/ route backed by the Store. */
    hasWorkspaceSkills?: boolean;
  },
): AgentBackendResult {
  if (!env.agentFilesRoot) {
    throw new Error(
      "ZORA_AGENT_FILES_ROOT must be set when filesystem backend mode is enabled.",
    );
  }

  const runId = crypto.randomUUID();
  const sandboxDir = join(resolve(DEFAULT_DEV_SANDBOX_ROOT), runId);
  mkdirSync(sandboxDir, { recursive: true });
  const realSandboxDir = realpathSync(sandboxDir);

  const skillsRoot = resolve(
    env.skillsRoot ?? join(env.agentFilesRoot, "skills"),
  );

  const sandbox = new ReadOnlyFilesystem(sandboxDir);
  const skillsBackend = new ReadOnlyFilesystem(skillsRoot);
  const workspaceBackend = new ReadOnlyFilesystem(env.agentFilesRoot);

  const factory: BackendFactory = (stateAndStore: StateAndStore) => {
    const routes: Record<string, BackendProtocol> = {
      "/workspace/": workspaceBackend,
      "/skills/": skillsBackend,
    };

    // In dev mode, workspace skills are served from the Store when available.
    if (
      options?.hasWorkspaceSkills &&
      options.canvasId &&
      stateAndStore.store
    ) {
      routes["/workspace-skills/"] = new StoreBackend(stateAndStore, {
        namespace: ["projects", options.canvasId, "workspace-skills"],
      });
    }

    return new ReadOnlyBackend(new CompositeBackend(sandbox, routes));
  };

  return { factory, sandboxDir: realSandboxDir };
}
