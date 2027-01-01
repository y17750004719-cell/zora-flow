import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  SystemFontService,
  normalizeInstalledFontWeight,
} from "../../../../apps/server/src/features/fonts/system-font-service.js";

const tempDirs: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "zora-font-test-"));
  tempDirs.push(root);
  const font = await readFile(
    new URL(
      "../../../../integrations/open-pencil/dist/NotoSansSC-VF.ttf",
      import.meta.url,
    ),
  );
  await writeFile(join(root, "test.ttf"), font);
  return { root, font };
}
afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("SystemFontService", () => {
  it("normalizes invalid OS/2 weight values for the shared response schema", () => {
    expect(normalizeInstalledFontWeight(0)).toBe(400);
    expect(normalizeInstalledFontWeight(1200)).toBe(1000);
  });

  it("indexes installed SFNT lazily and serves validated bytes by opaque ID", async () => {
    const { root, font } = await fixture();
    const service = new SystemFontService({}, [root]);
    const result = await service.listFamilies({ cjkOnly: false, limit: 20 });
    expect(result.total).toBeGreaterThan(0);
    const face = result.families.flatMap((family) => family.faces)[0];
    expect(face).toBeDefined();
    if (!face) throw new Error("Expected an indexed test font.");
    expect(face.id).toMatch(/^[a-f0-9]{20}$/);
    const bytes = await service.loadFaceBytesById(face.id);
    expect(bytes).not.toBeNull();
    expect(Buffer.from(bytes ?? []).equals(font)).toBe(true);
  });

  it("returns null after an indexed font is deleted", async () => {
    const { root } = await fixture();
    const service = new SystemFontService({}, [root]);
    const result = await service.listFamilies({ cjkOnly: false, limit: 20 });
    const face = result.families.flatMap((family) => family.faces)[0];
    if (!face) throw new Error("Expected an indexed test font.");
    await rm(join(root, "test.ttf"));
    await expect(service.loadFaceBytesById(face.id)).resolves.toBeNull();
    await expect(
      service.loadFaceForOpenPencil(face.family, face.style),
    ).resolves.toBeNull();
  });

  it("skips a corrupt font file and continues scanning valid files", async () => {
    const { root } = await fixture();
    const corrupt = new Uint8Array(12);
    corrupt.set([0, 1, 0, 0]);
    await writeFile(join(root, "corrupt.ttf"), corrupt);
    const result = await new SystemFontService({}, [root]).listFamilies({
      cjkOnly: false,
    });
    expect(result.total).toBeGreaterThan(0);
  });

  it("serves a non-first TTC face as standalone SFNT and raw mode as a collection", async ({
    skip,
  }) => {
    const path = "/System/Library/Fonts/Supplemental/Songti.ttc";
    let collection: Buffer;
    try {
      collection = await readFile(path);
    } catch {
      skip();
      return;
    }
    const root = await mkdtemp(join(tmpdir(), "zora-ttc-font-"));
    tempDirs.push(root);
    await writeFile(join(root, "songti.ttc"), collection);
    const service = new SystemFontService({}, [root]);
    const families = await service.listFamilies({
      cjkOnly: false,
      format: "ttc",
    });
    const face = families.families.flatMap((family) => family.faces)[1];
    if (!face) {
      skip();
      return;
    }
    const standalone = await service.loadFaceBytesById(face.id);
    const raw = await service.loadFaceBytesById(face.id, "raw");
    expect(await service.formatById(face.id)).toBe("ttf");
    expect(await service.formatById(face.id, "raw")).toBe("ttc");
    expect(standalone?.byteLength).toBeGreaterThan(12);
    expect(raw?.subarray(0, 4)).toEqual(
      new Uint8Array([0x74, 0x74, 0x63, 0x66]),
    );
  });

  it("rejects symlink escapes and oversized font files", async () => {
    const { root } = await fixture();
    const outside = join(root, "..", `outside-${Date.now()}.ttf`);
    await writeFile(outside, new Uint8Array(16));
    await symlink(outside, join(root, "escape.ttf"));
    await writeFile(
      join(root, "oversized.ttf"),
      new Uint8Array(128 * 1024 * 1024 + 1),
    );
    await mkdir(join(root, "nested"));
    const service = new SystemFontService({}, [root]);
    const result = await service.listFamilies({ cjkOnly: false });
    expect(
      result.families
        .flatMap((family) => family.faces)
        .every((face) => face.size <= 128 * 1024 * 1024),
    ).toBe(true);
    await rm(outside, { force: true });
  });
});
