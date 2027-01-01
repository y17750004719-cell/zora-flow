import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createDocumentGraph } from "@open-pencil/core";
import { FigmaAPI } from "@open-pencil/core/figma-api";
import { createIconProvider } from "@open-pencil/core/icons";
import { exportFigFile, parseFigFile } from "@open-pencil/core/io/formats/fig";
import {
  headlessRenderNodes,
  measureDocumentText,
  measureTextHeadlessly,
} from "@open-pencil/core/io/formats/raster";
import { computeAllLayouts } from "@open-pencil/core/layout";
import { fontManager } from "@open-pencil/core/text";
import {
  ALL_TOOLS,
  parseToolArgs,
  toolChangesDocument,
  toolJSONSchema,
} from "@open-pencil/core/tools";
import sharp from "sharp";
import { z } from "zod";
import { AGENT_IMAGE_PIXEL_LIMIT } from "../../agent/image-limits.js";
import type { SystemFontService } from "../fonts/system-font-service.js";
import { extractFigThumbnailPng, validateFigBuffer } from "./fig-package.js";

const nativeTools = [
  "get_page_tree",
  "get_node",
  "find_nodes",
  "get_jsx",
  "render",
  "create_shape",
  "import_svg",
  "set_text",
  "set_font",
  "set_fill",
  "set_image_fill",
  "set_stroke",
  "set_radius",
  "set_effects",
  "set_layout",
  "update_node",
  "batch_update",
  "clone_nodes",
  "reparent_node",
  "delete_nodes",
  "boolean",
  "analyze_overlaps",
  "export_image",
] as const;

const fontLayout = z.object({
  line_height: z
    .number()
    .positive()
    .max(10000)
    .optional()
    .describe(
      "Line height in absolute pixels. Omit to keep the current height.",
    ),
});
const nodeAppearance = z.object({
  clips_content: z.boolean().optional(),
  blend_mode: z
    .enum([
      "PASS_THROUGH",
      "NORMAL",
      "DARKEN",
      "MULTIPLY",
      "LINEAR_BURN",
      "COLOR_BURN",
      "LIGHTEN",
      "SCREEN",
      "LINEAR_DODGE",
      "COLOR_DODGE",
      "OVERLAY",
      "SOFT_LIGHT",
      "HARD_LIGHT",
      "DIFFERENCE",
      "EXCLUSION",
      "HUE",
      "SATURATION",
      "COLOR",
      "LUMINOSITY",
    ])
    .optional(),
});
const reparentOrder = z.object({
  index: z
    .number()
    .int()
    .nonnegative()
    .optional()
    .describe("New sibling index, from 0."),
});
const textSearch = z.object({
  text: z
    .string()
    .min(1)
    .max(1000)
    .optional()
    .describe("Match text content, case-insensitive."),
});
const extensions = {
  set_font: fontLayout,
  update_node: nodeAppearance,
  reparent_node: reparentOrder,
  find_nodes: textSearch,
};

export type OpenPencilNativeTool = {
  name: (typeof nativeTools)[number];
  definition: (typeof ALL_TOOLS)[number];
  properties: NonNullable<ReturnType<typeof toolJSONSchema>["properties"]>;
  required: string[];
  writes: boolean;
};

export const openPencilNativeTools: OpenPencilNativeTool[] = nativeTools.map(
  (name): OpenPencilNativeTool => {
    const definition = ALL_TOOLS.find((entry) => entry.name === name);
    if (!definition) throw new Error(`OpenPencil tool is missing: ${name}`);
    const schema = toolJSONSchema(definition.input, {
      typeMode: "input",
      errorMode: "ignore",
    });
    const {
      path: _path,
      format: _format,
      image_data: _imageData,
      ...properties
    } = schema.properties ?? {};
    const extension = Object.hasOwn(extensions, name)
      ? extensions[name as keyof typeof extensions]
      : undefined;
    return {
      name,
      definition,
      properties: {
        ...properties,
        ...(extension
          ? z.toJSONSchema(extension, { io: "input" }).properties
          : {}),
        ...(name === "set_fill"
          ? {
              gradient: {
                type: "string",
                enum: [
                  "top-bottom",
                  "bottom-top",
                  "left-right",
                  "right-left",
                  "radial",
                ],
                description:
                  "Gradient direction or a centered radial gradient.",
              },
            }
          : {}),
      },
      required: (schema.required ?? []).filter((key) => key !== "image_data"),
      writes: toolChangesDocument(definition),
    };
  },
);

const offlineIcons = createIconProvider(async () => {
  throw new Error("设计引擎仅支持离线矢量图。请传入 SVG。");
});
const maxImageBytes = 20 * 1024 * 1024;
const fonts = new Map<string, Promise<ArrayBuffer>>();
const fontAliases = [
  "Noto Sans SC",
  "Noto Sans CJK SC",
  "PingFang SC",
  "Microsoft YaHei",
];

async function prepareFont(root: string) {
  const path = join(root, "dist", "NotoSansSC-VF.ttf");
  let loading = fonts.get(path);
  if (!loading) {
    loading = readFile(path)
      .then((bytes) => {
        if (bytes.length < 12 || bytes.readUInt32BE(0) !== 0x00010000)
          throw new Error("离线 Noto Sans SC 字体文件已损坏。");
        return new Uint8Array(bytes).buffer;
      })
      .catch((cause: unknown) => {
        fonts.delete(path);
        throw new Error("无法加载 OpenPencil 离线 Noto Sans SC 字体。", {
          cause,
        });
      });
    fonts.set(path, loading);
  }
  return loading;
}

let rendererPromise: ReturnType<typeof measureTextHeadlessly> | undefined;
let activeSystemFonts: SystemFontService | undefined;
async function rendererFor(root: string, systemFonts?: SystemFontService) {
  const font = await prepareFont(root);
  activeSystemFonts = systemFonts;
  rendererPromise ??= (async () => {
    fontManager.setOnlineFontProviders({
      google: false,
      fontsource: false,
      bunny: false,
      fontshare: false,
    });
    const renderer = await measureTextHeadlessly();
    for (const family of fontAliases.slice(0, 2))
      await fontManager.markLoaded(family, "Regular", font, "registered");
    return renderer;
  })().catch((error: unknown) => {
    rendererPromise = undefined;
    throw error;
  });
  const renderer = await rendererPromise;
  const localFamilies = activeSystemFonts
    ? (await activeSystemFonts.listFamilies({ cjkOnly: false, limit: 2000 }))
        .families
    : [];
  fontManager.setHostFontCatalog([
    ...fontAliases.map((family) => ({
      family,
      faces: [
        { style: "Regular", weight: 400, italic: false },
        { style: "Medium", weight: 500, italic: false },
        { style: "SemiBold", weight: 600, italic: false },
        { style: "Bold", weight: 700, italic: false },
      ],
    })),
    ...localFamilies.map((family) => ({
      family: family.family,
      faces: family.faces.map((face) => ({
        style: face.style,
        weight: face.weight,
        italic: face.italic,
      })),
    })),
  ]);
  fontManager.setHostFontLoader(async (family, style) => {
    if (family === "Noto Sans SC" || family === "Noto Sans CJK SC") return font;
    const local = await activeSystemFonts?.loadFaceForOpenPencil(family, style);
    return local ?? (fontAliases.includes(family) ? font : null);
  });
  fontManager.setHostPostScriptLookup(
    async (postscriptName) =>
      (await activeSystemFonts?.findPostScriptFace(postscriptName)) ?? null,
  );
  renderer.syncFontGeneration();
  return renderer;
}

async function normalizedImage(buffer: Buffer) {
  if (buffer.length > maxImageBytes)
    throw new Error("嵌入图片不能超过 20 MB。");
  const image = sharp(buffer, { limitInputPixels: AGENT_IMAGE_PIXEL_LIMIT });
  const { format, hasAlpha } = await image.metadata();
  if (!format || !["jpeg", "png", "webp", "heif", "gif"].includes(format))
    throw new Error("嵌入图片必须是受支持的位图。");
  const rotated = image.rotate().resize(4096, 4096, {
    fit: "inside",
    withoutEnlargement: true,
  });
  const bytes = await (hasAlpha || format === "png"
    ? rotated.png()
    : rotated.jpeg()
  ).toBuffer();
  if (bytes.length > maxImageBytes)
    throw new Error("归一化后的嵌入图片超过 20 MB。");
  return bytes.toString("base64");
}

export async function openPencilAgentEngine(
  root: string,
  source?: Buffer,
  systemFonts?: SystemFontService,
) {
  const renderer = await rendererFor(root, systemFonts);
  const graph = source
    ? await decodeFig(source)
    : createDocumentGraph("design", "light");
  const figma = new FigmaAPI(graph);
  figma.setRenderer(renderer);
  figma.icons = offlineIcons;
  // headlessRenderNodes uses OpenPencil's withHeadlessExport queue internally.
  figma.exportImage = (ids, options) =>
    headlessRenderNodes(graph, figma.currentPageId, ids, options);

  async function layout() {
    await measureDocumentText(graph);
    computeAllLayouts(graph);
  }

  async function executeNative(
    entry: OpenPencilNativeTool,
    args: Record<string, unknown>,
  ) {
    const run = async (input: Record<string, unknown>) => {
      await entry.definition.loadFonts(figma, input);
      const result: unknown = await entry.definition.execute(figma, input);
      if (!result || typeof result !== "object" || Array.isArray(result))
        throw new Error("OpenPencil 返回了无法识别的工具结果。");
      return result as Record<string, unknown>;
    };
    const node = () =>
      typeof args.id === "string" ? figma.getNodeById(args.id) : null;
    switch (entry.name) {
      case "set_font": {
        const { line_height, ...native } = args;
        const options = fontLayout.parse({ line_height });
        const target = node();
        if (options.line_height !== undefined && target?.type !== "TEXT")
          return { error: "行高只能设置在文字图层。" };
        const result = await run({
          ...native,
          ...(native.family === undefined &&
          (target?.type !== "TEXT" ||
            typeof target.fontName === "symbol" ||
            !target.fontName?.family)
            ? { family: "Noto Sans SC" }
            : {}),
        });
        if (options.line_height !== undefined && target && !result.error)
          target.lineHeight = { unit: "PIXELS", value: options.line_height };
        return result;
      }
      case "update_node": {
        const { clips_content, blend_mode, ...native } = args;
        const appearance = nodeAppearance.parse({ clips_content, blend_mode });
        const result = await run(native);
        const target = node();
        if (target && !result.error) {
          if (appearance.clips_content !== undefined)
            target.clipsContent = appearance.clips_content;
          if (appearance.blend_mode) target.blendMode = appearance.blend_mode;
        }
        return result;
      }
      case "reparent_node": {
        const { index, ...native } = args;
        const order = reparentOrder.parse({ index });
        if (order.index === undefined) return run(native);
        parseToolArgs(entry.name, entry.definition.input, native);
        const target = node();
        const parent =
          typeof args.parent_id === "string"
            ? figma.getNodeById(args.parent_id)
            : null;
        if (!target || !parent) return { error: "找不到图层或父图层。" };
        parent.insertChild(order.index, target);
        return { id: target.id, parent_id: parent.id, index: order.index };
      }
      case "find_nodes": {
        const { text, ...native } = args;
        const query = textSearch.parse({ text }).text?.toLowerCase();
        const { limit: _limit, ...filters } = native;
        const parsed = parseToolArgs(
          entry.name,
          entry.definition.input,
          native,
        );
        const result = await run(query ? filters : native);
        if (!Array.isArray(result.nodes)) return result;
        const nodes = result.nodes.flatMap(({ id }: { id: string }) => {
          const target = figma.getNodeById(id);
          if (
            !target ||
            (query &&
              (target.type !== "TEXT" ||
                !target.characters.toLowerCase().includes(query)))
          )
            return [];
          return [
            {
              id,
              name: target.name,
              type: target.type,
              bounds: target.absoluteBoundingBox,
            },
          ];
        });
        if (!query) return { ...result, nodes };
        const maximum =
          typeof parsed.limit === "number" ? parsed.limit : undefined;
        return { count: nodes.length, nodes: nodes.slice(0, maximum) };
      }
      case "set_fill": {
        if (args.gradient !== "radial") return run(args);
        if (typeof args.color_end !== "string")
          return { error: "径向渐变需要起点色和终点色。" };
        const result = await run({ ...args, gradient: "left-right" });
        const target = node();
        const fills = target?.fills;
        if (result.error || !target || typeof fills === "symbol" || !fills)
          return result;
        target.fills = fills.map((fill) =>
          fill.type === "GRADIENT_LINEAR"
            ? {
                ...fill,
                type: "GRADIENT_RADIAL",
                gradientTransform: [
                  [1, 0, 0],
                  [0, 1, 0],
                ],
              }
            : fill,
        );
        return { ...result, gradient: "radial" };
      }
      default:
        return run(args);
    }
  }

  return {
    async execute(
      entry: OpenPencilNativeTool,
      input: Record<string, unknown>,
      image?: Buffer,
    ) {
      if (Object.hasOwn(input, "path"))
        throw new Error("设计工具不接受本地 path 参数。");
      const args = { ...input };
      if (entry.name === "set_image_fill") {
        if (!image || Object.hasOwn(args, "image_data"))
          throw new Error("请使用已授权的画布图片引用。");
        args.image_data = await normalizedImage(image);
      }
      if (entry.name === "export_image") {
        await layout();
        args.format = "PNG";
      }
      const result = await executeNative(entry, args);
      if (entry.writes && !result.error) await layout();
      return result;
    },
    async serialize(title: string) {
      await layout();
      const bytes = Buffer.from(
        await exportFigFile(graph, {
          documentName: title,
          renderHeadlessThumbnail: true,
        }),
      );
      await validateFigBuffer(bytes);
      if (!(await extractFigThumbnailPng(bytes)))
        throw new Error(
          "无法生成有效的 OpenPencil 封面，请至少保留一个可见图层。",
        );
      return bytes;
    },
  };
}

async function decodeFig(source: Buffer) {
  try {
    await validateFigBuffer(source);
    return await parseFigFile(source);
  } catch (cause) {
    throw new Error("无法读取 OpenPencil 设计稿，.fig 文件已损坏或不兼容。", {
      cause,
    });
  }
}
