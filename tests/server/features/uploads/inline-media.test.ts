import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { expect, it } from "vitest";
import type { RecordData } from "../../../../apps/server/src/database/file-store.js";
import { externalizeMedia } from "../../../../apps/server/src/features/uploads/inline-media.js";

it("preserves matching image bytes and rejects mismatched MIME declarations", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-inline-mime-"));
  try {
    const jpeg = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "red" },
    })
      .jpeg()
      .toBuffer();
    const image = `data:image/png;base64,${jpeg.toString("base64")}`;
    const assets: RecordData[] = [];
    await expect(
      externalizeMedia(image, root, assets, "workspace"),
    ).rejects.toThrow(/mismatch/);
    expect(assets).toEqual([]);
    const stored = await externalizeMedia(
      {
        items: [
          JSON.stringify({ image: image.replace("image/png", "image/jpeg") }),
        ],
      },
      root,
      assets,
      "workspace",
    );
    expect(JSON.stringify(stored)).not.toContain("base64");
    expect(assets).toHaveLength(1);
    expect(assets[0]?.mime_type).toBe("image/jpeg");
    expect(
      await readFile(
        join(root, "project-assets", String(assets[0]?.object_path)),
      ),
    ).toEqual(jpeg);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("restores persisted nested provider media without changing private task IDs", async () => {
  const { restoreJobMedia } = await import(
    "../../../../apps/server/src/features/uploads/inline-media.js"
  );
  const root = await mkdtemp(join(tmpdir(), "zora-addon-media-"));
  try {
    const png = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "red" },
    })
      .png()
      .toBuffer();
    const data = `data:image/png;base64,${png.toString("base64")}`;
    const input = {
      zhenzhen: {
        content: [{ type: "image_url", image_url: { url: data } }],
        metadata: { draft_task_id: "task-1" },
      },
    };
    const assets: RecordData[] = [];
    const stored = await externalizeMedia(input, root, assets, "workspace");
    expect(JSON.stringify(stored)).not.toContain("base64");
    const getAsset = (id: string) => assets.find((asset) => asset.id === id);
    expect(await restoreJobMedia(stored, root, getAsset)).toMatchObject(input);
    await expect(
      restoreJobMedia(stored, root, () => undefined),
    ).rejects.toThrow(/missing/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
