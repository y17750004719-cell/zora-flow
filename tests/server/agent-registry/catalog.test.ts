import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createAgentCatalog } from "../../../apps/server/src/agent-registry/catalog.js";
import { REGISTRY_URL } from "../../../apps/server/src/agent-registry/remote.js";

const roots: string[] = [];
async function root() {
  const dir = await mkdtemp(join(tmpdir(), "zora-catalog-"));
  roots.push(dir);
  return dir;
}
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
const json = {
  version: "1.0.0",
  agents: [
    { id: "codex-acp", name: "Codex ACP", version: "1.0.0", distribution: {} },
    {
      id: "gemini",
      name: "Gemini",
      version: "1.2.3",
      distribution: { npx: { package: "gemini@1.2.3" } },
    },
  ],
};
it("retains valid agents when an entry is malformed", async () => {
  const catalog = createAgentCatalog(await root(), {
    fetcher: vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            ...json,
            agents: [json.agents[1], { id: "../bad" }],
          }),
        ),
    ) as typeof fetch,
  });
  expect((await catalog.getCatalog()).map((agent) => agent.id)).toEqual([
    "codex",
    "gemini",
    "antigravity-acp",
  ]);
});
it("validates and atomically caches the official catalog, folds Codex and refreshes", async () => {
  const dir = await root();
  let time = 100_000;
  const fetcher = vi.fn(
    async (_url: string | URL | Request) => new Response(JSON.stringify(json)),
  );
  const catalog = createAgentCatalog(dir, {
    fetcher: fetcher as typeof fetch,
    now: () => time,
  });
  expect((await catalog.getCatalog()).map((a) => a.id)).toEqual([
    "codex",
    "gemini",
    "antigravity-acp",
  ]);
  expect(fetcher.mock.calls[0]?.[0]).toBe(REGISTRY_URL);
  expect((await catalog.getCatalog()).map((a) => a.id)).toEqual([
    "codex",
    "gemini",
    "antigravity-acp",
  ]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(
    JSON.parse(await readFile(join(dir, "agent-registry-cache.json"), "utf8"))
      .fetchedAt,
  ).toBe(time);
  await catalog.getCatalog(true);
  time += 24 * 60 * 60 * 1000;
  await catalog.getCatalog();
  expect(fetcher).toHaveBeenCalledTimes(3);
});
it("rejects invalid, redirected, oversized and duplicate responses with offline fallback", async () => {
  for (const response of [
    () =>
      new Response("x", {
        headers: { "content-length": String(6 * 1024 * 1024) },
      }),
    () =>
      new Response(
        JSON.stringify({ ...json, agents: [json.agents[1], json.agents[1]] }),
      ),
    () =>
      new Response(
        JSON.stringify({ version: "1", agents: [{ id: "../bad" }] }),
      ),
    () =>
      new Response(null, {
        status: 302,
        headers: { location: "http://127.0.0.1/" },
      }),
  ]) {
    const dir = await root();
    const catalog = createAgentCatalog(dir, {
      fetcher: vi.fn(async () => response()) as typeof fetch,
    });
    expect((await catalog.getCatalog()).map((a) => a.id)).toEqual([
      "codex",
      "claude-acp",
      "gemini",
      "antigravity-acp",
      "opencode",
    ]);
  }
});
it("ignores corrupt cache and keeps a valid cache if forced refresh fails", async () => {
  const dir = await root();
  await writeFile(join(dir, "agent-registry-cache.json"), "not json");
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(new Response(JSON.stringify(json)))
    .mockRejectedValue(new Error("offline"));
  const catalog = createAgentCatalog(dir, { fetcher: fetcher as typeof fetch });
  expect((await catalog.getCatalog()).map((a) => a.id)).toEqual([
    "codex",
    "gemini",
    "antigravity-acp",
  ]);
  expect((await catalog.getCatalog(true)).map((a) => a.id)).toEqual([
    "codex",
    "gemini",
    "antigravity-acp",
  ]);
});

it("rejects an oversized streamed body without trusting content length", async () => {
  const dir = await root();
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(5 * 1024 * 1024 + 1));
    },
    cancel() {
      cancelled = true;
    },
  });
  const catalog = createAgentCatalog(dir, {
    fetcher: vi.fn(async () => new Response(body)) as typeof fetch,
  });
  expect((await catalog.getCatalog()).map((a) => a.id)).toContain("claude-acp");
  expect(cancelled).toBe(true);
});

it("refuses non-CDN URL variants before invoking a fetcher", async () => {
  const { fetchRegistryBytes } = await import(
    "../../../apps/server/src/agent-registry/remote.js"
  );
  const fetcher = vi.fn();
  for (const url of [
    "http://cdn.agentclientprotocol.com/registry/v1/latest/x.svg",
    "https://cdn.agentclientprotocol.com.evil.test/registry/v1/latest/x.svg",
    "https://cdn.agentclientprotocol.com/registry/v1/latest/%2fsecret",
    "https://cdn.agentclientprotocol.com/registry/v1/latest/x.svg?x=1",
    "https://127.0.0.1/registry/v1/latest/x.svg",
  ])
    await expect(fetchRegistryBytes(url, 100, fetcher)).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});
