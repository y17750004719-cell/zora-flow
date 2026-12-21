import { expect, it, vi } from "vitest";
import { createImageSearchTool } from "../../../../apps/server/src/agent/tools/image-search.js";
import { WebImageProxyRegistry } from "../../../../apps/server/src/features/web-images/proxy-token-registry.js";
import { ImageSearchRouter } from "../../../../apps/server/src/providers/image-search/router.js";
import type { SearchConnection } from "../../../../apps/server/src/providers/image-search/types.js";

it("signs and remembers result references, validates the count and handles no active source", async () => {
  const registry = new WebImageProxyRegistry();
  const rememberWebImages = vi.fn();
  const image = { imageUrl: "https://images.test/chair.png", title: "Chair" };
  const search = vi.fn(async () => [image]);
  const router = new ImageSearchRouter({
    serper: search,
    tavily: search,
    brave: search,
    serpapi: search,
  });
  const connection: SearchConnection = {
    connectionId: "pictures",
    providerId: "pictures",
    protocol: "image-search",
    apiKey: "fixture",
    imageSearchConfig: { engine: "serper", safeSearch: "strict", priority: 10 },
    baseUrl: "https://search.test",
    capabilities: ["search"],
    models: [],
    enabled: true,
  };
  const tool = createImageSearchTool({
    router,
    registry,
    connections: [connection],
    imageVision: { rememberWebImages },
  });
  const output = await tool.invoke({ query: " chair ", count: 12 });
  const [item] = output.images;
  if (!item) throw new Error("Missing search result");
  expect(item.webRef).toBe(`web:${item.id}`);
  expect(registry.resolve(item.proxyToken)).toMatchObject({
    status: "ok",
    value: { imageUrl: image.imageUrl },
  });
  expect(rememberWebImages).toHaveBeenCalledWith(
    expect.anything(),
    output.images,
  );
  await expect(tool.invoke({ query: "chair", count: 13 })).rejects.toThrow();
  const missing = await tool.invoke({ query: "chair", provider: "brave" });
  expect(missing).toMatchObject({
    degraded: true,
    images: [],
    error: expect.any(String),
  });
});
