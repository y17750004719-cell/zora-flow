import { lookup } from "node:dns/promises";
import { EventEmitter } from "node:events";
import { type IncomingMessage, get as httpGet } from "node:http";
import { Readable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { WebImageProxyRegistry } from "../../../../apps/server/src/features/web-images/proxy-token-registry.js";
import { WebImageProxyService } from "../../../../apps/server/src/features/web-images/web-image-proxy-service.js";
import { setRuntimeGlobalOutboundProxy } from "../../../../apps/server/src/net/outbound-proxy.js";
import { ONE_PIXEL_PNG } from "../../helpers/provider-fixtures.js";

vi.mock("node:dns/promises", () => ({ lookup: vi.fn() }));
vi.mock("node:http", () => ({ get: vi.fn() }));
const { request } = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("undici", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  request,
}));

const png = Buffer.from(ONE_PIXEL_PNG, "base64");
const root = "http://cdn.example.test";
const publicIp = { address: "93.184.216.34", family: 4 };
const prepare = () => {
  vi.mocked(lookup).mockResolvedValue([publicIp] as never);
  setRuntimeGlobalOutboundProxy({ managed: true, enabled: false });
  const registry = new WebImageProxyRegistry();
  return { registry, service: new WebImageProxyService(registry) };
};

function responds(
  statusCode: number,
  data = png,
  headers: Record<string, string> = { "content-type": "image/png" },
) {
  return ((
    _: URL,
    _options: unknown,
    accept: (res: IncomingMessage) => void,
  ) => {
    const body = Object.assign(Readable.from([data]), { statusCode, headers });
    queueMicrotask(() => accept(body as unknown as IncomingMessage));
    return new EventEmitter();
  }) as unknown as typeof httpGet;
}

afterEach(() => {
  vi.resetAllMocks();
  setRuntimeGlobalOutboundProxy({ managed: false, enabled: false });
});

it.each(["127.0.0.1", "169.254.169.254", "10.0.0.1", "::1"])(
  "rejects reserved DNS resolution %s before HTTP",
  async (address) => {
    const { service, registry } = prepare();
    vi.mocked(lookup).mockResolvedValueOnce([
      { address, family: address === "::1" ? 6 : 4 },
    ] as never);
    await expect(
      service.fetch(registry.register({ imageUrl: root })),
    ).rejects.toMatchObject({ code: "download_blocked_address" });
    expect(httpGet).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  },
);

it("rejects mixed DNS answers and revalidates redirect targets", async () => {
  const { service, registry } = prepare();
  const privateIp = { address: "10.0.0.1", family: 4 };
  vi.mocked(lookup).mockResolvedValueOnce([publicIp, privateIp] as never);
  const token = registry.register({ imageUrl: root });
  await expect(service.fetch(token)).rejects.toMatchObject({
    code: "download_blocked_address",
  });
  vi.mocked(lookup)
    .mockResolvedValueOnce([publicIp] as never)
    .mockResolvedValueOnce([privateIp] as never);
  vi.mocked(httpGet).mockImplementationOnce(
    responds(302, Buffer.alloc(0), {
      location: "http://private.example.test/image",
    }),
  );
  await expect(service.fetch(token)).rejects.toMatchObject({
    code: "download_blocked_address",
  });
  expect(httpGet).toHaveBeenCalledTimes(1);
});

it("preserves hostname and headers when routing a Fake-IP over the trusted proxy", async () => {
  const { service, registry } = prepare();
  setRuntimeGlobalOutboundProxy({
    managed: true,
    enabled: true,
    url: "http://proxy.test:8080",
  });
  vi.mocked(lookup).mockResolvedValue([
    { address: "198.18.0.24", family: 4 },
  ] as never);
  vi.mocked(request).mockResolvedValue({
    statusCode: 200,
    headers: {},
    body: Readable.from([png]),
  } as never);
  const token = registry.register({
    imageUrl: `${root}/image`,
    sourceUrl: "https://source.test/private?secret=fixture",
  });
  await expect(service.fetch(token)).resolves.toMatchObject({
    mimeType: "image/png",
  });
  const [target, init] = request.mock.calls[0] ?? [];
  expect(String(target)).toBe(`${root}/image`);
  expect(init?.headers).toMatchObject({ referer: "https://source.test" });
});

it.each([
  Buffer.from("<svg/>"),
  Buffer.from("<html></html>"),
  Buffer.alloc(8 * 1024 * 1024 + 1),
])(
  "rejects invalid or oversized bodies even if the declared MIME is PNG",
  async (body) => {
    const { service, registry } = prepare();
    vi.mocked(httpGet).mockImplementationOnce(responds(200, body));
    await expect(
      service.fetch(registry.register({ imageUrl: root })),
    ).rejects.toMatchObject({
      code:
        body.length > png.length ? "download_too_large" : "unsupported_type",
    });
  },
);

it("drops the Referer once before falling back to the original image and coalesces requests", async () => {
  const { service, registry } = prepare();
  vi.mocked(httpGet)
    .mockImplementationOnce(responds(403))
    .mockImplementationOnce(responds(401))
    .mockImplementation(responds(200));
  const registration = {
    imageUrl: `${root}/full`,
    thumbnailUrl: `${root}/thumb`,
    sourceUrl: "https://source.test/page",
  };
  const results = await Promise.all([
    service.fetch(registry.register(registration)),
    service.fetch(registry.register(registration)),
  ]);
  expect(results[0]).toBe(results[1]);
  expect(
    vi
      .mocked(httpGet)
      .mock.calls.map(([url, options]) => [String(url), options]),
  ).toEqual([
    [
      registration.thumbnailUrl,
      expect.objectContaining({ headers: { referer: "https://source.test" } }),
    ],
    [
      registration.thumbnailUrl,
      expect.objectContaining({ headers: undefined }),
    ],
    [
      registration.imageUrl,
      expect.objectContaining({ headers: { referer: "https://source.test" } }),
    ],
  ]);
  await expect(
    service.fetchForPersist(registry.register(registration)),
  ).resolves.toBe(results[0]);
  expect(httpGet).toHaveBeenCalledTimes(3);
});

it("evicts the least recently used image at 48 MiB and skips caching >4 MiB", async () => {
  const { service, registry } = prepare();
  const megabytes = 1024 * 1024;
  const image = Buffer.alloc(4 * megabytes);
  png.copy(image);
  vi.mocked(httpGet).mockImplementation(responds(200, image));
  const tokens = Array.from({ length: 13 }, (_, i) =>
    registry.register({ imageUrl: `${root}/${i}` }),
  );
  for (const token of tokens.slice(0, 12)) await service.fetch(token);
  const [first, second] = tokens;
  const last = tokens.at(-1);
  if (!first || !second || !last) throw new Error("Missing tokens");
  await service.fetch(first);
  await service.fetch(last);
  await service.fetch(first);
  await service.fetch(second);
  expect(httpGet).toHaveBeenCalledTimes(14);
  const large = Buffer.alloc(4 * megabytes + 1);
  png.copy(large);
  vi.mocked(httpGet).mockImplementation(responds(200, large));
  const token = registry.register({ imageUrl: `${root}/large` });
  await service.fetch(token);
  await service.fetch(token);
  expect(httpGet).toHaveBeenCalledTimes(16);
});

it.each([
  [403, png],
  [404, png],
  [200, Buffer.from("<html>login</html>")],
])(
  "falls back to the distinct thumbnail on full status %s without changing its cached variant",
  async (status, body) => {
    const { service, registry } = prepare();
    vi.mocked(httpGet)
      .mockImplementationOnce(responds(status, body))
      .mockImplementation(responds(200));
    const token = registry.register({
      imageUrl: `${root}/full`,
      thumbnailUrl: `${root}/thumb`,
    });
    await expect(service.fetch(token, "full")).resolves.toMatchObject({
      fallback: "thumbnail",
      buffer: png,
    });
    expect(await service.fetch(token, "thumb")).not.toHaveProperty("fallback");
    expect(httpGet).toHaveBeenCalledTimes(2);
  },
);

it.each(["download_blocked_address", "download_too_large"])(
  "does not fall back when the full image fails with %s",
  async (code) => {
    const { service, registry } = prepare();
    if (code === "download_blocked_address")
      vi.mocked(lookup).mockResolvedValueOnce([
        { address: "10.0.0.1", family: 4 },
      ] as never);
    else
      vi.mocked(httpGet).mockImplementationOnce(
        responds(200, png, { "content-length": String(9 * 1024 * 1024) }),
      );
    const token = registry.register({
      imageUrl: `${root}/full`,
      thumbnailUrl: `${root}/thumb`,
    });
    await expect(service.fetch(token, "full")).rejects.toMatchObject({ code });
    expect(lookup).toHaveBeenCalledTimes(1);
  },
);

it("surfaces a blocked thumbnail after an eligible full-image failure", async () => {
  const { service, registry } = prepare();
  vi.mocked(lookup)
    .mockResolvedValueOnce([publicIp] as never)
    .mockResolvedValueOnce([{ address: "10.0.0.1", family: 4 }] as never);
  vi.mocked(httpGet).mockImplementationOnce(responds(404));
  const token = registry.register({
    imageUrl: `${root}/full`,
    thumbnailUrl: "http://other.test/thumb",
  });
  await expect(service.fetchForPersist(token)).rejects.toMatchObject({
    code: "download_blocked_address",
  });
  expect(httpGet).toHaveBeenCalledTimes(1);
});
