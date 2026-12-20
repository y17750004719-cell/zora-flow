import { stat } from "node:fs/promises";
import { join } from "node:path";
import { FileCheckpointer } from "../src/agent/persistence/file-checkpointer.js";
import { loadServerEnv } from "../src/config/env.js";
import { closeSqlite } from "../src/database/sqlite-connection.js";
import { createLocalClient } from "../src/local-client.js";
import { createFileQueue } from "../src/queue/file-queue.js";

const env = loadServerEnv();
const root = env.dataRoot;
const client = createLocalClient({
  dataRoot: root,
  localStorageRoot: env.localStorageRoot,
  port: env.port,
});
const db = client.database;
async function measure(run: () => Promise<unknown>, iterations = 50) {
  const times: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    await run();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  return {
    iterations,
    p50_ms: times[Math.floor(times.length * 0.5)],
    p95_ms: times[Math.floor(times.length * 0.95)],
    max_ms: times.at(-1),
  };
}
const session = db.sqlite
  .prepare(
    "SELECT session_id FROM chat_messages GROUP BY session_id ORDER BY count(*) DESC LIMIT 1",
  )
  .get() as { session_id: string } | undefined;
const queue = createFileQueue(root);
const results: Record<string, unknown> = {
  sqlite_projects: await measure(async () => {
    const result = await client.from("projects").select("id,name");
    if (result.error) throw result.error;
  }),
  sqlite_empty_queue: await measure(
    () => queue.read("__benchmark_empty__", 30, 1),
    100,
  ),
  sqlite_concurrent_reads: await measure(() =>
    Promise.all(
      Array.from({ length: 10 }, () =>
        client
          .from("chat_messages")
          .select("id,content")
          .eq("session_id", session?.session_id ?? ""),
      ),
    ),
  ),
};
if (session) {
  results.sqlite_chat = await measure(async () => {
    const result = await client
      .from("chat_messages")
      .select("id,role,content,content_blocks,created_at")
      .eq("session_id", session.session_id);
    if (result.error) throw result.error;
  });
}
const thread = db.sqlite
  .prepare(
    "SELECT thread_id,checkpoint_ns,checkpoint_id FROM agent_checkpoints ORDER BY created_at DESC LIMIT 1",
  )
  .get() as
  | { thread_id: string; checkpoint_ns: string; checkpoint_id: string }
  | undefined;
if (thread)
  results.sqlite_checkpoint_restore = await measure(
    () => new FileCheckpointer(db).getTuple({ configurable: thread }),
    10,
  );
results.database_bytes = (await stat(join(root, "zora.db"))).size;
results.sqlite_process_rss_bytes = process.memoryUsage().rss;
console.log(JSON.stringify(results, null, 2));
await queue.shutdown();
closeSqlite();
