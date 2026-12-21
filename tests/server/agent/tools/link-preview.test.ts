import { afterEach, expect, it, vi } from "vitest";
import { createLinkPreviewTool } from "../../../../apps/server/src/agent/tools/link-preview.js";
import {
  RemoteDownloadError,
  openRemoteAsset,
} from "../../../../apps/server/src/features/jobs/safe-image-download.js";
import { WebImageProxyRegistry } from "../../../../apps/server/src/features/web-images/proxy-token-registry.js";
import { ONE_PIXEL_PNG } from "../../helpers/provider-fixtures.js";

vi.mock(
  "../../../../apps/server/src/features/jobs/safe-image-download.js",
  async (importOriginal) => ({
    ...(await importOriginal<Record<string, unknown>>()),
    openRemoteAsset: vi.fn(),
  }),
);
const open = vi.mocked(openRemoteAsset);
const url = "https://source.test/entry";
const run = () => {
  const registry = new WebImageProxyRegistry();
  const rememberWebImages = vi.fn();
  const tool = createLinkPreviewTool({
    registry,
    imageVision: { rememberWebImages },
  });
  return { registry, rememberWebImages, preview: () => tool.invoke({ url }) };
};
afterEach(() => open.mockReset());

it("resolves metadata against the final URL and filters icons, scripts, SVG and tiny images", async () => {
  const { preview, registry } = run();
  const response = new Response(
    [
      '<title>Other</title><meta property="og:title" content="Chairs &amp; tables">',
      '<meta name="description" content="Materials"><meta property="og:image" content="cover.png">',
      '<meta name="twitter:image" content="twitter.png"><link rel="image_src" href="social.png">',
      '<script><img src="evil.png"></script><img src="pixel.png"><img width="24" src="small.png">',
      '<img src="vector.svg"><img src="body.png" width="600">',
    ].join(""),
    { headers: { "content-type": "text/html" } },
  );
  Object.defineProperty(response, "url", {
    value: "https://source.test/location/page",
  });
  open.mockResolvedValue(response);
  const result = await preview();
  expect(result).toMatchObject({
    kind: "webpage",
    title: "Chairs & tables",
    description: "Materials",
  });
  expect(
    result.images.map(
      ({ imageUrl }: { imageUrl: string }) => new URL(imageUrl).pathname,
    ),
  ).toEqual([
    "/location/cover.png",
    "/location/twitter.png",
    "/location/social.png",
    "/location/body.png",
  ]);
  const [first] = result.images;
  if (!first) throw new Error("Missing preview image");
  expect(registry.resolve(first.proxyToken).status).toBe("ok");
  expect(open).toHaveBeenCalledWith(url, {
    headersTimeoutMs: 8_000,
    totalTimeoutMs: 12_000,
  });
});

it("recognizes direct raster by bytes even with a generic MIME and rejects a direct SVG", async () => {
  const { preview } = run();
  open.mockResolvedValueOnce(
    new Response(Buffer.from(ONE_PIXEL_PNG, "base64")),
  );
  expect(await preview()).toMatchObject({
    kind: "image",
    images: [expect.objectContaining({ width: 1, height: 1 })],
  });
  open.mockResolvedValueOnce(
    new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } }),
  );
  expect(await preview()).toMatchObject({ degraded: true, images: [], url });
});

it("returns only the link when guarded transport blocks a private target or a redirect, or fetch fails", async () => {
  const { preview } = run();
  for (const fixture of ["private hostname", "redirect to private hostname"])
    open.mockRejectedValueOnce(
      new RemoteDownloadError("download_blocked_address", fixture),
    );
  for (let i = 0; i < 2; i++)
    expect(await preview()).toMatchObject({
      images: [],
      degraded: true,
      degradedReason: expect.stringContaining("安全限制"),
    });
  open.mockRejectedValueOnce(
    new RemoteDownloadError("download_total_timeout", "fixture"),
  );
  open.mockResolvedValueOnce(new Response(null, { status: 403 }));
  for (let i = 0; i < 2; i++)
    expect(await preview()).toMatchObject({ images: [], degraded: true, url });
});
