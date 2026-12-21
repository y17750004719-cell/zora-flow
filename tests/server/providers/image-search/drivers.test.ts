import { afterEach, expect, it, vi } from "vitest";
import { searchSerper } from "../../../../apps/server/src/providers/image-search/drivers/serper.js";
import { searchTavily } from "../../../../apps/server/src/providers/image-search/drivers/tavily.js";
import type { SearchConnection } from "../../../../apps/server/src/providers/image-search/types.js";

const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock(
  "../../../../apps/server/src/features/jobs/safe-image-download.js",
  () => ({ guardedProviderProbe: () => request }),
);
afterEach(() => request.mockReset());
const url = "https://reference.example.test/chair.png";
const fixtureKey = "fixture-not-a-real-key";
const connection = (
  engine: SearchConnection["imageSearchConfig"]["engine"],
): SearchConnection => ({
  protocol: "image-search",
  providerId: engine,
  connectionId: engine,
  baseUrl: "https://search.test",
  models: [],
  enabled: true,
  capabilities: ["search"],
  apiKey: fixtureKey,
  imageSearchConfig: { engine, priority: 100, safeSearch: "strict" },
});
const input = { query: "chair", count: 3, site: "reference.example.test" };

it.each([
  [
    "serper",
    searchSerper,
    {
      images: [
        { imageUrl: url, title: "chair" },
        { imageUrl: "https://images.test/invalid.svg" },
      ],
    },
    "/images",
  ],
  [
    "tavily",
    searchTavily,
    {
      images: [{ url, description: "chair" }, { url: "data:image/png,test" }],
      results: [{ url: "https://reference.example.test/page" }],
    },
    "/search",
  ],
] as const)(
  "normalizes %s results and formats site restrictions",
  async (engine, search, payload, path) => {
    request.mockResolvedValueOnce(Response.json(payload));
    const result = await search(connection(engine), input);
    expect(result).toEqual([
      expect.objectContaining({ imageUrl: url, title: "chair" }),
    ]);
    const [target, init] = request.mock.calls[0] ?? [];
    const endpoint = new URL(String(target));
    expect(endpoint.pathname).toBe(path);
    if (engine === "tavily") {
      expect(JSON.parse(init.body)).toMatchObject({
        include_domains: [input.site],
        include_image_descriptions: true,
      });
      expect(result[0]?.sourceUrl).toBe("https://reference.example.test/page");
    } else {
      expect(JSON.parse(init.body).q).toBe("chair site:reference.example.test");
    }
    request.mockResolvedValueOnce(Response.json({}));
    await expect(search(connection(engine), input)).resolves.toEqual([]);
    for (const status of [401, 402, 429, 500]) {
      request.mockResolvedValueOnce(new Response(null, { status }));
      await expect(search(connection(engine), input)).rejects.toMatchObject({
        category: "http",
        status,
        retryable: true,
      });
    }
    request.mockRejectedValueOnce(
      new DOMException(String(target), "TimeoutError"),
    );
    const failure = await search(connection(engine), input).catch(
      (error: unknown) => error,
    );
    expect(failure).toMatchObject({ category: "timeout", retryable: true });
    expect(String(failure)).not.toContain(fixtureKey);
    expect(JSON.stringify(failure)).not.toContain(fixtureKey);
  },
);
