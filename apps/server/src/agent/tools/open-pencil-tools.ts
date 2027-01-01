import { randomUUID } from "node:crypto";
import { DynamicStructuredTool } from "@langchain/core/tools";
import { z } from "zod";
import { openPencilNativeTools } from "../../features/editors/open-pencil-agent-engine.js";
import {
  type OpenPencilSessionManager,
  designFailure,
} from "../../features/editors/open-pencil-session-manager.js";
import type { ImageVision } from "../image-vision.js";

const documentId = z
  .string()
  .min(1)
  .max(200)
  .optional()
  .describe(
    "Project design document ID. May be omitted when a project document is active.",
  );
const title = z.string().trim().min(1).max(200).optional();
const documentSchema = z.object({ documentId });
const imageSchema = z
  .object({
    assetId: z.string().min(1).max(200).optional(),
    imageRef: z.string().min(1).max(200).optional(),
  })
  .refine(({ assetId, imageRef }) => Boolean(assetId) !== Boolean(imageRef), {
    message: "请提供一个已授权的 assetId 或 imageRef。",
  });

const management = [
  {
    name: "design_list_documents",
    description:
      "List OpenPencil design documents in the current canvas project.",
    schema: z.strictObject({}),
  },
  {
    name: "design_create_document",
    description:
      "Create a blank editable OpenPencil document and insert its card on the canvas. Pass the returned id to subsequent design tools.",
    schema: z.strictObject({ title }),
  },
  {
    name: "design_list_local_fonts",
    description:
      "Search local system fonts by English or localized family names.",
    schema: z.strictObject({
      query: z.string().max(100).optional(),
      cjkOnly: z.boolean().default(true),
      limit: z.number().int().min(1).max(100).default(30),
    }),
  },
  {
    name: "design_duplicate_document",
    description:
      "Copy an OpenPencil document to a new canvas card. Use fromCurrentSession to copy uncommitted edits, including edits affected by a revision conflict.",
    schema: z.strictObject({
      documentId,
      title,
      fromCurrentSession: z.boolean().optional(),
    }),
  },
] as const;

export const openPencilToolNames = [
  ...management.map(({ name }) => name),
  ...openPencilNativeTools.map(({ name }) => `design_${name}`),
];

export function createOpenPencilTools(
  sessions: OpenPencilSessionManager,
  vision: ImageVision,
) {
  const managementTools = management.map(
    ({ name, description, schema }) =>
      new DynamicStructuredTool({
        name,
        description,
        schema: z.toJSONSchema(schema, { io: "input" }),
        func: async (input: Record<string, unknown>, _manager, runtime) => {
          try {
            runtime?.signal?.throwIfAborted();
            switch (name) {
              case "design_list_documents":
                schema.parse(input);
                return { documents: sessions.listDocuments() };
              case "design_list_local_fonts": {
                const { query, cjkOnly, limit } =
                  management[2].schema.parse(input);
                const result = await sessions.listLocalFonts({
                  query,
                  cjkOnly,
                  limit,
                });
                return {
                  total: result.total,
                  returned: result.returned,
                  truncated: result.returned < result.total,
                  defaultFamily: "Noto Sans SC",
                  fonts: result.families.map(
                    ({ family, localizedNames, styles, cjk, source }) => ({
                      family,
                      localizedNames,
                      styles,
                      cjk,
                      source,
                    }),
                  ),
                };
              }
              case "design_create_document": {
                const { title } = management[1].schema.parse(input);
                return await sessions.createDocument(title);
              }
              case "design_duplicate_document": {
                const { documentId, title, fromCurrentSession } =
                  management[3].schema.parse(input);
                return await sessions.duplicateDocument(
                  documentId,
                  title,
                  fromCurrentSession,
                );
              }
            }
          } catch (error) {
            runtime?.signal?.throwIfAborted();
            return designFailure(error);
          }
        },
      }),
  );

  return [
    ...managementTools,
    ...openPencilNativeTools.map(
      (entry) =>
        new DynamicStructuredTool({
          func: async (input: Record<string, unknown>, _manager, runtime) => {
            try {
              runtime?.signal?.throwIfAborted();
              const { documentId, assetId, imageRef, ...args } = input;
              const target = documentSchema.parse({ documentId });
              if (
                Object.hasOwn(args, "path") ||
                Object.hasOwn(args, "image_data")
              )
                throw new Error(
                  "设计工具不接受本地 path 或原始 image_data 参数。",
                );
              let image: Buffer | undefined;
              if (entry.name === "set_image_fill") {
                const ref = imageSchema.parse({ assetId, imageRef });
                if (ref.imageRef && !ref.imageRef.startsWith("asset:"))
                  throw new Error(
                    "请先将图片保存到画布，再使用 asset: 图片引用。",
                  );
                image = (
                  await vision.readImageBuffer(
                    ref.imageRef ?? `asset:${ref.assetId}`,
                    runtime,
                    runtime?.signal,
                  )
                ).buffer;
              }
              const result = await sessions.execute(
                entry,
                target.documentId,
                args,
                image,
              );
              if (entry.name !== "export_image" || result.error) return result;
              const { base64, width, height, ...metadata } = result;
              if (
                typeof base64 !== "string" ||
                typeof width !== "number" ||
                typeof height !== "number"
              )
                throw new Error("OpenPencil 未返回有效的 PNG 审图封面。");
              const previewRef = `design-preview:${randomUUID()}`;
              vision.recordTemporaryPreview(runtime, {
                imageRef: previewRef,
                dataUri: `data:image/png;base64,${base64}`,
                width,
                height,
              });
              return {
                ...metadata,
                width,
                height,
                previewRef,
                summary: "已渲染设计稿 PNG，可检查实际排版效果。",
              };
            } catch (error) {
              runtime?.signal?.throwIfAborted();
              return designFailure(error);
            }
          },
          name: `design_${entry.name}`,
          description:
            entry.name === "set_image_fill"
              ? "Embed one authorized canvas image using assetId or an asset: imageRef. Images are normalized for editable .fig export."
              : entry.name === "export_image"
                ? "Render the design in memory as a PNG visual preview for checking layout, overflow and contrast."
                : `OpenPencil design document. ${entry.definition.description}`,
          schema: {
            type: "object" as const,
            properties: {
              ...entry.properties,
              ...z.toJSONSchema(documentSchema, { io: "input" }).properties,
              ...(entry.name === "set_image_fill"
                ? {
                    assetId: {
                      type: "string" as const,
                      description: "Authorized canvas image asset ID",
                    },
                    imageRef: {
                      type: "string" as const,
                      description:
                        "Authorized asset: image reference from list_images",
                    },
                  }
                : {}),
            },
            required: entry.required,
            additionalProperties: false,
          },
        }),
    ),
  ];
}
