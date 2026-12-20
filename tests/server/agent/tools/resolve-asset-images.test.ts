import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";

import { resolveAssetImages } from "../../../../apps/server/src/agent/tools/resolve-asset-images.js";

describe("resolve asset images", () => {
  it("resolves historical asset IDs from local storage", async () => {
    const root = await mkdtemp(join(tmpdir(), "zora-agent-assets-"));
    const objectPath = "workspace-1/generated/old.png";
    const filePath = join(root, "project-assets", objectPath);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, "old-image");
    const single = vi.fn().mockResolvedValue({
      data: {
        bucket: "project-assets",
        object_path: objectPath,
        mime_type: "image/png",
      },
      error: null,
    });
    const download = vi.fn();
    const client = {
      from: vi.fn(() => ({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        single,
      })),
      storage: { from: vi.fn(() => ({ download })) },
    };

    try {
      const result = await resolveAssetImages(
        ["11111111-1111-4111-8111-111111111111"],
        undefined,
        client as never,
        root,
      );

      expect(result).toEqual({
        resolved: [
          `data:image/png;base64,${Buffer.from("old-image").toString("base64")}`,
        ],
        errors: [],
      });
      expect(download).not.toHaveBeenCalled();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
