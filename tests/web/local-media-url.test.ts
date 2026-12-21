import { localMediaUrl, webImageProxyUrl } from "@/lib/local-media-url";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllEnvs());

it("uses local asset IDs and migrated Storage paths before an image request starts", () => {
  vi.stubEnv("NEXT_PUBLIC_SERVER_BASE_URL", "http://localhost:3001");
  expect(localMediaUrl("https://old.test/image.png", "asset-1")).toBe(
    "http://localhost:3001/api/uploads/asset-1/file",
  );
  for (const access of ["sign", "public"]) {
    expect(
      localMediaUrl(
        `https://old.test/storage/v1/object/${access}/project-assets/folder/image%20one.png?token=expired`,
      ),
    ).toBe(
      "http://localhost:3001/api/local-files/project-assets/folder/image%20one.png",
    );
  }
  for (const url of [
    "/home-seeds/example.png",
    "data:image/png;base64,aGVsbG8=",
    "https://other.test/image.png",
  ]) {
    expect(localMediaUrl(url)).toBe(url);
  }
});

it("resolves migrated assets without a browser auth-mode flag", () => {
  vi.stubEnv("NEXT_PUBLIC_SERVER_BASE_URL", "http://localhost:3001");
  const url =
    "https://old.test/storage/v1/object/sign/project-assets/image.png?token=value";
  expect(localMediaUrl(url, "asset-1")).toBe(
    "http://localhost:3001/api/uploads/asset-1/file",
  );
});

it("constructs thumbnail and full proxy URLs with an encoded token", () => {
  vi.stubEnv("NEXT_PUBLIC_SERVER_BASE_URL", "http://localhost:3101");
  expect(webImageProxyUrl("x?&+ /#")).toBe(
    "http://localhost:3101/api/web-images/proxy?token=x%3F%26%2B%20%2F%23&variant=thumb",
  );
  expect(webImageProxyUrl("x", "full")).toBe(
    "http://localhost:3101/api/web-images/proxy?token=x&variant=full",
  );
});
