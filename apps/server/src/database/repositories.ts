import type { Database } from "@zora/shared";
import type { ServerEnv } from "../config/env.js";
import type { FileDatabase } from "./file-store.js";
import { runOperation } from "./operations.js";
import { FileQuery } from "./query.js";
import { createFileStorage } from "./storage.js";

type Tables = Database["public"]["Tables"] & {
  asset_references: { Row: Record<string, unknown> };
};
type Operations = Database["public"]["Functions"];
type ResultRow<T> = T extends Array<infer Row extends object>
  ? Row
  : Record<string, unknown>;

export function createRepositoryClient(
  env: Pick<ServerEnv, "localStorageRoot" | "port">,
  database: FileDatabase,
) {
  return {
    database,
    localStorageRoot: env.localStorageRoot,
    from<T extends keyof Tables>(table: T) {
      return new FileQuery<Tables[T]["Row"]>(database, table);
    },
    operation<T extends keyof Operations>(
      name: T,
      args?: Operations[T]["Args"],
      _options?: { count?: "exact" },
    ) {
      const tables: Record<string, string[]> = {
        bootstrap_local_viewer: ["profiles", "workspaces"],
        create_project_with_canvas_local: [
          "workspaces",
          "projects",
          "canvases",
        ],
        create_job_and_enqueue: [
          "workspaces",
          "projects",
          "canvases",
          "chat_sessions",
          "background_jobs",
          "queue_messages",
        ],
        increment_job_attempt: ["background_jobs"],
      };
      return new FileQuery<
        ResultRow<Operations[T]["Returns"]>,
        Operations[T]["Returns"]
      >(database, "", (state) => runOperation(state, name, args), tables[name]);
    },
    storage: createFileStorage(
      env.localStorageRoot,
      `http://localhost:${env.port}`,
    ),
  };
}

export type LocalClient = ReturnType<typeof createRepositoryClient>;
