import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { expect, it } from "vitest";
import {
  extractFigThumbnailPng,
  validateFigBuffer,
} from "../../../apps/server/src/features/editors/fig-package.js";
import {
  openPencilAgentEngine,
  openPencilNativeTools,
} from "../../../apps/server/src/features/editors/open-pencil-agent-engine.js";

const root = fileURLToPath(
  new URL("../../../integrations/open-pencil/", import.meta.url),
);
function definition(name: string) {
  const entry = openPencilNativeTools.find((tool) => tool.name === name);
  if (!entry) throw new Error(`Missing tool ${name}`);
  return entry;
}

it("renders offline Chinese text and embeds a normalized bitmap in a valid .fig", async () => {
  const engine = await openPencilAgentEngine(root);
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
