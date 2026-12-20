import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.doUnmock("node:path");
  vi.resetModules();
});

it.each(["posix", "win32"] as const)(
  "checks containment with %s path rules",
  async (platform) => {
    vi.doMock("node:path", () => path[platform]);
    const { isWithinRoot } = await import(
      "../../../apps/server/src/lib/path-within.js"
    );
    const root = platform === "win32" ? "C:\\Zora\\data" : "/Zora/data";
    const join = path[platform].join;
    expect(isWithinRoot(root, root)).toBe(true);
    expect(isWithinRoot(root, join(root, "storage", "image.png"))).toBe(true);
    expect(
      isWithinRoot(root, join(root, "..", "data-other", "image.png")),
    ).toBe(false);
    expect(isWithinRoot(root, join(root, "..", "outside.png"))).toBe(false);
    expect(isWithinRoot(root, join(root, "storage", "..", "inside.png"))).toBe(
      true,
    );
    expect(isWithinRoot(platform === "win32" ? "C:\\" : "/", root)).toBe(true);
    if (platform === "win32") {
      expect(isWithinRoot(root, "C:/zora/data/storage/image.png")).toBe(true);
      expect(isWithinRoot(root, "D:\\Zora\\data\\image.png")).toBe(false);
      expect(
        isWithinRoot(
          "\\\\server\\share\\data",
          "\\\\server\\share\\data\\image.png",
        ),
      ).toBe(true);
      expect(
        isWithinRoot("\\\\server\\share\\data", "\\\\server\\other\\image.png"),
      ).toBe(false);
    }
  },
);
