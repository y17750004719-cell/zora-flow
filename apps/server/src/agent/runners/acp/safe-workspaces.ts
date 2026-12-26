import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Per-runner directories preserve ACP cwd affinity without crossing account boundaries. */
export function createSafeWorkspaces() {
  const entries = new Map<string, Promise<string>>();
  let active = 0;
  let closing = false;
  let wake: (() => void) | undefined;
  return {
    async acquire(sessionId: string, accountId: string) {
      if (closing) throw new Error("ACP workspace pool closed");
      active++;
      try {
        const key = JSON.stringify([sessionId, accountId]);
        let directory = entries.get(key);
        if (!directory) {
          directory = mkdtemp(join(tmpdir(), "zora-acp-session-"));
          entries.set(key, directory);
          directory.catch(() => entries.delete(key));
        }
        const path = await directory;
        let released = false;
        return {
          path,
          release() {
            if (!released) {
              released = true;
              active--;
              if (!active) wake?.();
            }
          },
        };
      } catch (error) {
        active--;
        if (!active) wake?.();
        throw error;
      }
    },
    async dispose() {
      closing = true;
      if (active)
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      const paths = await Promise.allSettled(entries.values());
      await Promise.all(
        paths.flatMap((entry) =>
          entry.status === "fulfilled"
            ? [rm(entry.value, { recursive: true, force: true })]
            : [],
        ),
      );
      entries.clear();
    },
  };
}
