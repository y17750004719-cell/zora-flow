import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_USER_ID, LOCAL_WORKSPACE_ID } from "@zora/shared";
import { closeSqlite } from "../src/database/sqlite-connection.js";
import { createLocalClient } from "../src/local-client.js";

// Synthetic data only: never opens the user's database or contacts a provider.
async function benchmark(messages: number, canvases: number, assets: number) {
  const root = await mkdtemp(join(tmpdir(), "zora-media-benchmark-"));
  try {
    const client = createLocalClient({
      dataRoot: root,
      localStorageRoot: join(root, "storage"),
      port: 4001,
    });
    const db = client.database;
    await client.operation("bootstrap_local_viewer");
    await db.transaction((state) => {
      state.projects = [
        {
          id: "project",
          workspace_id: LOCAL_WORKSPACE_ID,
          name: "Benchmark",
          slug: "benchmark",
        },
      ];
      state.canvases = Array.from({ length: canvases }, (_, i) => ({
        id: `canvas-${i}`,
        project_id: "project",
        name: `Canvas ${i}`,
        version: 1,
        content: {
          elements: [{ id: "image", type: "image", fileId: "image" }],
          files: {
            image: { dataURL: `/api/uploads/asset-${i % assets}/file` },
          },
        },
      }));
      state.chat_sessions = [
        { id: "session", canvas_id: "canvas-0", title: "Benchmark" },
      ];
      state.chat_messages = Array.from({ length: messages }, (_, i) => ({
        id: `message-${i}`,
        session_id: "session",
        role: "user",
        content: `Message ${i} /api/uploads/asset-${i % assets}/file ${"history ".repeat(30)}`,
      }));
      state.asset_objects = Array.from({ length: assets }, (_, i) => ({
        id: `asset-${i}`,
        workspace_id: LOCAL_WORKSPACE_ID,
        bucket: "project-assets",
        object_path: `${LOCAL_WORKSPACE_ID}/image-${i}.png`,
      }));
    });
    const loaded: Record<string, number> = {};
    const rows = db.rows.bind(db);
    db.rows = (table, ids) => {
      const result = rows(table, ids);
      loaded[table] = (loaded[table] ?? 0) + result.length;
      return result;
    };
    const samples: number[] = [];
    for (let i = 0; i < 20; i++) {
      const start = performance.now();
      const result = await client
        .from("chat_messages")
        .update({ content: `Updated ${i} /api/uploads/asset-0/file` })
        .eq("id", "message-0");
      assert.equal(result.error, null);
      samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    const concurrentStart = performance.now();
    await Promise.all(
      Array.from({ length: 10 }, async (_, i) => {
        const result = await client
          .from("chat_messages")
          .update({ content: `Concurrent ${i} /api/uploads/asset-0/file` })
          .eq("id", `message-${i}`);
        assert.equal(result.error, null);
      }),
    );
    const concurrentMs = performance.now() - concurrentStart;
    for (let i = 0; i < 10; i++) {
      const result = await client
        .from("chat_messages")
        .select("content")
        .eq("id", `message-${i}`)
        .single();
      assert.equal(
        result.data?.content,
        `Concurrent ${i} /api/uploads/asset-0/file`,
      );
    }
    const messageLoaded = { ...loaded };
    const canvasSamples: number[] = [];
    for (let i = 0; i < 20; i++) {
      const start = performance.now();
      const saved = await client
        .from("canvases")
        .update({
          version: i + 2,
          content: {
            elements: [{ id: "image", type: "image", fileId: "image" }],
            files: { image: { dataURL: "/api/uploads/asset-0/file" } },
            appState: { scrollX: i },
          },
        })
        .eq("id", "canvas-0")
        .eq("version", i + 1)
        .select("version")
        .single();
      assert.equal(saved.error, null);
      assert.equal(saved.data?.version, i + 2);
      canvasSamples.push(performance.now() - start);
    }
    canvasSamples.sort((a, b) => a - b);
    return {
      messages,
      canvases,
      assets,
      writes: 30,
      average_ms: samples.reduce((a, b) => a + b, 0) / samples.length,
      p50_ms: samples[10],
      p95_ms: samples[19],
      concurrent_10_ms: concurrentMs,
      loaded_rows: messageLoaded,
      canvas_save: {
        writes: canvasSamples.length,
        p50_ms: canvasSamples[10],
        p95_ms: canvasSamples[19],
        loaded_rows: Object.fromEntries(
          Object.entries(loaded).map(([table, count]) => [
            table,
            count - (messageLoaded[table] ?? 0),
          ]),
        ),
      },
      rss_bytes: process.memoryUsage().rss,
      user: LOCAL_USER_ID,
    };
  } finally {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
}

console.log(
  JSON.stringify(
    {
      small: await benchmark(100, 50, 20),
      large: await benchmark(1000, 500, 100),
    },
    null,
    2,
  ),
);
