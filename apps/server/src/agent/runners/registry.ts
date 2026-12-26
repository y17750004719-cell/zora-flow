import type { AgentEngineId } from "@zora/shared";
import type { createBuiltinRunner } from "./builtin/index.js";
import type { ExternalAgentRunner } from "./types.js";

type DynamicRunner = Pick<ExternalAgentRunner, "run" | "dispose"> & {
  id: AgentEngineId;
  revision?: string;
};

export class AgentRunnerRegistry {
  private readonly external = new Map<AgentEngineId, DynamicRunner>();
  private readonly nativeIds = new Set<AgentEngineId>();
  private readonly pendingDisposals = new Set<Promise<void>>();

  private retire(runner: DynamicRunner) {
    const task = Promise.resolve()
      .then(() => runner.dispose())
      .catch(() => {
        console.warn("[agent-runner] Failed to dispose dynamic runner");
      });
    this.pendingDisposals.add(task);
    void task.finally(() => this.pendingDisposals.delete(task));
  }

  constructor(
    readonly builtin: ReturnType<typeof createBuiltinRunner>,
    runners: readonly ExternalAgentRunner[] = [],
    private readonly dynamic?: (id: AgentEngineId) => DynamicRunner | undefined,
  ) {
    for (const runner of runners) {
      if (this.external.has(runner.id))
        throw new Error("Duplicate agent runner.");
      this.external.set(runner.id, runner);
      this.nativeIds.add(runner.id);
    }
  }

  get(id: AgentEngineId) {
    if (id === "builtin") return this.builtin;
    const current = this.external.get(id);
    if (this.nativeIds.has(id)) return current;
    const next = this.dynamic?.(id);
    if (!next) {
      if (current) {
        this.external.delete(id);
        this.retire(current);
      }
      return undefined;
    }
    if (current && current.revision === next.revision) return current;
    if (current) {
      this.external.delete(id);
      this.retire(current);
    }
    this.external.set(id, next);
    return next;
  }

  invalidateDynamic() {
    for (const id of [...this.external.keys()]) {
      if (!this.nativeIds.has(id)) this.get(id);
    }
  }

  async dispose() {
    await Promise.all(
      [...this.external.values()].map(async (runner) => runner.dispose()),
    );
    await Promise.all(this.pendingDisposals);
  }
}

export class AgentRunnerDisabledError extends Error {
  readonly code = "agent_runner_disabled";
  constructor() {
    super("The requested agent runner is disabled or unavailable.");
  }
}
