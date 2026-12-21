import { afterEach, expect, it, vi } from "vitest";
import {
  ImageSearchRouter,
  searchSite,
} from "../../../../apps/server/src/providers/image-search/router.js";
import {
  type ImageSearchDriver,
  ImageSearchProviderError,
  type SearchConnection,
} from "../../../../apps/server/src/providers/image-search/types.js";

const connection = (
  engine: SearchConnection["imageSearchConfig"]["engine"],
  priority = 100,
  connectionId = engine as string,
): SearchConnection => ({
  protocol: "image-search",
  providerId: engine,
  connectionId,
  baseUrl: "https://search.test",
  models: [],
  enabled: true,
  capabilities: ["search"],
  apiKey: "fixture",
  imageSearchConfig: { engine, priority, safeSearch: "moderate" },
});
const input = { query: "chair", count: 2 };
const image = { imageUrl: "https://image.test/chair.png", title: "Chair" };
function fixture() {
  const search = vi.fn<ImageSearchDriver>().mockResolvedValue([image, image]);
  return {
    search,
    router: new ImageSearchRouter({
      serper: search,
      tavily: search,
      brave: search,
      serpapi: search,
    }),
  };
}
afterEach(() => vi.useRealTimers());

it("orders by priority, engine recommendation and ID; supports an explicit engine", async () => {
  const { search, router } = fixture();
  const connections = [
    connection("brave", 10, "z"),
    connection("serper", 20),
    connection("tavily", 10, "b"),
    connection("tavily", 10, "a"),
  ];
  expect(
    await router.search(connections, {
      ...input,
      site: "https://Reference.Example/path?q=a",
    }),
  ).toMatchObject({
    connectionId: "a",
    site: "reference.example",
    images: [image],
  });
  expect(search.mock.calls[0]?.[1]).toMatchObject({
    site: "reference.example",
  });
  expect(
    await router.search(connections, { ...input, provider: "brave" }),
  ).toMatchObject({ connectionId: "z" });
  expect(searchSite("user@reference.example")).toBeUndefined();
});

it.each([401, 403, 429, 500, undefined])(
  "fails over for status %s, ends on an empty success and bounds attempts",
  async (status) => {
    const { search, router } = fixture();
    const error = new ImageSearchProviderError(
      status ? "http" : "timeout",
      status,
    );
    const connections = [
      connection("serper"),
      connection("tavily"),
      connection("brave"),
      connection("serpapi"),
    ];
    search.mockRejectedValueOnce(error).mockResolvedValueOnce([]);
    expect(await router.search(connections, input)).toMatchObject({
      provider: "tavily",
      images: [],
      degraded: true,
    });
    expect(search).toHaveBeenCalledTimes(2);
    search.mockClear().mockRejectedValue(error);
    expect(
      await router.search(connections, { ...input, query: "table" }),
    ).toMatchObject({ images: [], error: expect.any(String) });
    expect(search).toHaveBeenCalledTimes(3);
  },
);

it("caches results for five minutes and evicts by least recent use at 128 queries", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const { search, router } = fixture();
  const connections = [connection("serper")];
  await router.search(connections, input);
  expect((await router.search(connections, input)).cached).toBe(true);
  expect(search).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() + 5 * 60_000);
  expect((await router.search(connections, input)).cached).toBeUndefined();
  for (let i = 0; i < 128; i++)
    await router.search(connections, { ...input, query: String(i) });
  expect((await router.search(connections, input)).cached).toBeUndefined();
  expect(search).toHaveBeenCalledTimes(131);
});
