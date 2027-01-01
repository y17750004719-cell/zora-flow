import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import {
  extractFigThumbnailPng,
  validateFigBuffer,
} from "../../../apps/server/src/features/editors/fig-package.js";
import {
  openPencilAgentEngine,
  openPencilNativeTools,
} from "../../../apps/server/src/features/editors/open-pencil-agent-engine.js";
import { SystemFontService } from "../../../apps/server/src/features/fonts/system-font-service.js";

const root = fileURLToPath(
  new URL("../../../integrations/open-pencil/", import.meta.url),
);
function definition(name: string) {
  const entry = openPencilNativeTools.find((tool) => tool.name === name);
  if (!entry) throw new Error(`Missing tool ${name}`);
  return entry;
}

it("renders offline Chinese text and embeds a normalized bitmap in a valid .fig", async () => {
  const engine = await openPencilAgentEngine(
    root,
    undefined,
    new SystemFontService(),
  );
  const poster = await engine.execute(definition("render"), {
    jsx: `
<Frame name="海报" w={1080} h={1440} bg="#172033">
  <Rectangle name="图像" x={0} y={0} w={1080} h={890} />
  <Text name="标题" x={80} y={970} w={920} color="#ffffff" size={84} lineHeight={115} font="Noto Sans SC">冬日摄影展</Text>
  <Text name="图注" x={80} y={1100} size={36} color="#ffffff" font="Inter">山海之间 · 离线中文</Text>
</Frame>`,
  });
  const result = await engine.execute(definition("find_nodes"), {
    name: "图像",
  });
  const [image] = result.nodes as { id: string }[];
  const webp = await sharp({
    create: { width: 48, height: 32, channels: 3, background: "#408ca0" },
  })
    .webp()
    .toBuffer();
  expect(
    await engine.execute(definition("set_image_fill"), { id: image?.id }, webp),
  ).not.toHaveProperty("error");
  expect(
    await engine.execute(definition("analyze_overlaps"), {}),
  ).not.toHaveProperty("error");
  const png = await engine.execute(definition("export_image"), {
    ids: [poster.id],
    maxEdge: 1440,
  });
  expect(png).toMatchObject({
    width: 1080,
    height: 1440,
    base64: expect.any(String),
  });
  const bytes = await engine.serialize("冬日摄影展");
  await expect(validateFigBuffer(bytes)).resolves.toBeUndefined();
  const cover = await extractFigThumbnailPng(bytes);
  expect(cover).toBeInstanceOf(Buffer);
  if (!cover) throw new Error("Missing cover");
  expect(await sharp(cover).metadata()).toMatchObject({
    width: 384,
    height: 512,
  });
  const reopened = await openPencilAgentEngine(root, bytes);
  expect(
    await reopened.execute(definition("find_nodes"), { name: "标题" }),
  ).toMatchObject({
    nodes: [expect.objectContaining({ name: "标题", type: "TEXT" })],
  });
}, 30_000);

it("keeps a real non-default local font when set_font only changes size", async ({
  skip,
}) => {
  const systemFonts = new SystemFontService();
  const catalog = await systemFonts.listFamilies({
    q: "Songti SC",
    cjkOnly: true,
    limit: 10,
  });
  const family = catalog.families.find(
    (candidate) => candidate.family === "Songti SC",
  );
  if (!family) {
    skip();
    return;
  }
  const engine = await openPencilAgentEngine(root, undefined, systemFonts);
  const created = await engine.execute(definition("render"), {
    jsx: '<Frame name="font" w={500} h={180}><Text name="sample" x={10} y={10} font="Noto Sans SC">中文</Text></Frame>',
  });
  const found = await engine.execute(definition("find_nodes"), {
    name: "sample",
  });
  const [node] = found.nodes as { id: string }[];
  await expect(
    engine.execute(definition("set_font"), {
      id: node?.id,
      family: family.family,
    }),
  ).resolves.not.toHaveProperty("error");
  await expect(
    engine.execute(definition("set_font"), { id: node?.id, size: 28 }),
  ).resolves.not.toHaveProperty("error");
  const bytes = await engine.serialize("font-preserved");
  await expect(validateFigBuffer(bytes)).resolves.toBeUndefined();
  const jsx = await engine.execute(definition("get_jsx"), { id: node?.id });
  expect(jsx).toMatchObject({
    jsx: expect.stringContaining(`font="${family.family}"`),
  });
  expect(created.id).toBeTruthy();
});

it.each(["PingFang SC", "Microsoft YaHei"])(
  "asks the local font service before using the bundled font for %s",
  async (name) => {
    const systemFonts = new SystemFontService();
    const catalog = await systemFonts.listFamilies({ q: name, cjkOnly: false });
    const family = catalog.families.find((item) => item.family === name);
    if (!family) return;
    const load = vi.spyOn(systemFonts, "loadFaceForOpenPencil");
    const engine = await openPencilAgentEngine(root, undefined, systemFonts);
    const created = await engine.execute(definition("render"), {
      jsx: '<Frame name="font" w={300} h={100}><Text name="sample" x={0} y={0} font="Noto Sans SC">中文</Text></Frame>',
    });
    const found = await engine.execute(definition("find_nodes"), {
      name: "sample",
    });
    const [node] = found.nodes as { id: string }[];
    await engine.execute(definition("set_font"), {
      id: node?.id,
      family: family.family,
      style: family.faces[0]?.style,
    });
    expect(load).toHaveBeenCalledWith(family.family, family.faces[0]?.style);
    expect(created.id).toBeTruthy();
  },
);

it("uses a newly supplied system font service after renderer initialization", async () => {
  await openPencilAgentEngine(root);
  const systemFonts = new SystemFontService();
  const catalog = await systemFonts.listFamilies({
    q: "Songti SC",
    cjkOnly: true,
    limit: 10,
  });
  const family = catalog.families.find(
    (candidate) => candidate.family === "Songti SC",
  );
  if (!family) return;
  const load = vi.spyOn(systemFonts, "loadFaceForOpenPencil");
  const engine = await openPencilAgentEngine(root, undefined, systemFonts);
  const created = await engine.execute(definition("render"), {
    jsx: '<Frame name="font" w={300} h={100}><Text name="sample" x={0} y={0} font="Noto Sans SC">中文</Text></Frame>',
  });
  const found = await engine.execute(definition("find_nodes"), {
    name: "sample",
  });
  const [node] = found.nodes as { id: string }[];
  await engine.execute(definition("set_font"), {
    id: node?.id,
    family: family.family,
    style: family.faces[0]?.style,
  });
  expect(load).toHaveBeenCalled();
  expect(created.id).toBeTruthy();
});

it("rejects local path arguments, missing font files and corrupt sources explicitly", async () => {
  const engine = await openPencilAgentEngine(root);
  for (const name of ["get_jsx", "export_image"])
    await expect(
      engine.execute(definition(name), { path: "../local.png" }),
    ).rejects.toThrow("path");
  await expect(openPencilAgentEngine(`${root}/missing`)).rejects.toThrow(
    "离线 Noto Sans SC",
  );
  await expect(
    openPencilAgentEngine(root, Buffer.from("bad fig")),
  ).rejects.toThrow(".fig 文件已损坏");
});
