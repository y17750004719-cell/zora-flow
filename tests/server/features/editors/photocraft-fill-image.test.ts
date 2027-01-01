import { PHOTOCRAFT_FILL_MAX_PIXELS } from "@zora/shared";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  buildPhotoCraftFillPrompt,
  computeFillSquareGeometry,
  preparePhotoCraftFillInputs,
  restorePhotoCraftFillOutput,
  validatePhotoCraftFillPng,
} from "../../../../apps/server/src/features/editors/photocraft-fill-image.js";

const crop = { x: 10, y: 20, width: 300, height: 150 };
const solid = (width: number, height: number, background: string) =>
  sharp({ create: { width, height, channels: 4, background } })
    .png()
    .toBuffer();

async function pixel(image: Buffer, left: number, top: number) {
  return Array.from(
    await sharp(image)
      .extract({ left, top, width: 1, height: 1 })
      .ensureAlpha()
      .raw()
      .toBuffer(),
  );
}

describe("PhotoCraft fill pixel pipeline", () => {
  it("bounds and aligns squares and guards the WASM pixel limit", () => {
    expect(computeFillSquareGeometry(937, 470)).toEqual({
      size: 944,
      scaledWidth: 944,
      scaledHeight: 474,
      left: 0,
      top: 235,
    });
    expect(computeFillSquareGeometry(8192, 4096).size).toBe(2048);
    expect(() =>
      computeFillSquareGeometry(PHOTOCRAFT_FILL_MAX_PIXELS + 1, 1),
    ).toThrow("32 MP");
  });

  it("keeps padding locked and combines grayscale and alpha in both mask modes", async () => {
    const image = await solid(300, 150, "#202020");
    const selection = await solid(300, 150, "#ffffff80");
    const result = await preparePhotoCraftFillInputs(
      image,
      selection,
      crop,
      "mask",
    );
    expect(result.editMask).toBeDefined();
    if (!result.editMask) throw new Error("missing edit mask");
    expect(await pixel(result.source, 256, 10)).toEqual([238, 238, 238, 255]);
    expect(await pixel(result.editMask, 256, 10)).toEqual([0, 0, 0, 255]);
    expect(await pixel(result.editMask, 256, 256)).toEqual([
      128, 128, 128, 127,
    ]);

    const white = await preparePhotoCraftFillInputs(
      image,
      selection,
      crop,
      "mask",
      "white-mask",
    );
    if (!white.editMask) throw new Error("missing edit mask");
    expect(await pixel(white.editMask, 256, 256)).toEqual([128, 128, 128, 255]);
    const guide = await preparePhotoCraftFillInputs(
      image,
      selection,
      crop,
      "reference-images",
    );
    if (!guide.guide) throw new Error("missing guide");
    expect(await pixel(guide.guide, 256, 10)).toEqual([238, 238, 238, 255]);
    const [r, g, b] = await pixel(guide.guide, 256, 256);
    expect(r).toBeGreaterThan(g ?? 0);
    expect(b).toBeGreaterThan(r ?? 0);
    expect(guide.editMask).toBeUndefined();
    await expect(
      preparePhotoCraftFillInputs(
        image,
        selection,
        { ...crop, width: 301 },
        "mask",
      ),
    ).rejects.toThrow("尺寸");
  });

  it("rejects a 16-bit PNG mask before sampling its coverage bytes", async () => {
    const image = await solid(crop.width, crop.height, "#202020");
    const mask = await sharp(image).toColourspace("rgb16").png().toBuffer();
    expect(await sharp(mask).metadata()).toMatchObject({
      format: "png",
      depth: "ushort",
    });
    await expect(validatePhotoCraftFillPng(mask, crop)).rejects.toThrow(
      "8-bit PNG",
    );
    await expect(
      preparePhotoCraftFillInputs(image, mask, crop, "mask"),
    ).rejects.toThrow("8-bit PNG");
  });

  it("unpads independent output axes and restores an exact sRGB PNG", async () => {
    const output = await sharp({
      create: { width: 524, height: 512, channels: 4, background: "#eeeeee" },
    })
      .composite([
        { input: await solid(524, 256, "#123456"), left: 0, top: 128 },
      ])
      .png()
      .toBuffer();
    const result = await restorePhotoCraftFillOutput(output, crop);
    expect(await sharp(result).metadata()).toMatchObject({
      width: 300,
      height: 150,
      format: "png",
      space: "srgb",
    });
    expect(await pixel(result, 150, 0)).toEqual([18, 52, 86, 255]);
    await expect(
      restorePhotoCraftFillOutput(await solid(529, 512, "#123456"), crop),
    ).rejects.toThrow("画幅");
  });

  it("instructs empty prompts to erase and reserves the correct reference slots", () => {
    expect(buildPhotoCraftFillPrompt(" ", "mask", 1)).toContain("第二张起");
    expect(buildPhotoCraftFillPrompt(" ", "mask", 1)).toContain(
      "移除选区内原有内容",
    );
    expect(
      buildPhotoCraftFillPrompt("换成瓷砖", "reference-images", 1),
    ).toContain("第三张起");
    expect(
      buildPhotoCraftFillPrompt("换成瓷砖", "reference-images", 1),
    ).toContain("换成瓷砖");
  });
});
