import { setTimeout as delay } from "node:timers/promises";

export class ActiveProcessRegistry {
  private readonly groups = new Map<string, number>();
  private readonly stopping = new Map<string, Promise<void>>();
  private closed = false;

  register(runId: string, pid: number) {
    if (
      this.closed ||
      this.groups.has(runId) ||
      !Number.isSafeInteger(pid) ||
      pid <= 1
    ) {
      throw new Error("Cannot register process group.");
    }
    this.groups.set(runId, pid);
    return () => {
      if (!this.stopping.has(runId) && this.groups.get(runId) === pid) {
        this.groups.delete(runId);
      }
    };
  }

  terminateRun(runId: string): Promise<void> {
    const pending = this.stopping.get(runId);
    if (pending) return pending;
    const pid = this.groups.get(runId);
    if (!pid) return Promise.resolve();

    const stop = async () => {
      for (const signal of ["SIGINT", "SIGTERM", "SIGKILL"] as const) {
        try {
          process.kill(-pid, signal);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
          throw error;
        }
        if (signal === "SIGKILL") break;
        for (let elapsed = 0; elapsed < 1500; elapsed += 50) {
          await delay(50);
          try {
            process.kill(-pid, 0);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
            throw error;
          }
        }
      }
    };
    const result = stop()
      .then(() => {
        this.groups.delete(runId);
      })
      .finally(() => {
        this.stopping.delete(runId);
      });
    this.stopping.set(runId, result);
    return result;
  }

  async terminateAll() {
    this.closed = true;
    const results = await Promise.allSettled(
      [...this.groups.keys()].map((id) => this.terminateRun(id)),
    );
    const errors = results.flatMap((result) =>
      result.status === "rejected" ? [result.reason] : [],
    );
    if (errors.length)
      throw new AggregateError(errors, "Failed to terminate process groups.");
  }
}
