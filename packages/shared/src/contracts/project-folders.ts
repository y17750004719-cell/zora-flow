import { z } from "zod";

const uuid = z.string().uuid();
const name = z.string().trim().min(1).max(60);
export const treeItemKeySchema = z
  .string()
  .regex(/^(canvas|open-pencil|photocraft):[0-9a-f-]{36}$/i);
export const projectFolderSchema = z.object({
  id: uuid,
  name,
  pinned: z.boolean(),
  collapsed: z.boolean(),
  order: z.number().int().nonnegative(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export const projectFoldersSettingsSchema = z.object({
  version: z.literal(1),
  folders: z.array(projectFolderSchema).max(100),
  itemFolderMap: z.record(treeItemKeySchema, uuid),
  pinnedItems: z.array(treeItemKeySchema),
  unfiledCollapsed: z.boolean(),
  designUnfiledCollapsed: z.boolean().default(false),
});
const item = z.object({
  key: treeItemKeySchema,
  id: uuid,
  title: z.string(),
  updatedAt: z.string().datetime(),
  folderId: uuid.nullable(),
  pinned: z.boolean(),
});
const document = item.extend({
  projectId: uuid,
  revision: z.number().int().positive(),
  origin: z.literal("standalone"),
});
export const projectTreeItemSchema = z
  .discriminatedUnion("kind", [
    item.extend({ kind: z.literal("canvas"), canvasId: uuid }),
    document.extend({
      kind: z.literal("open-pencil"),
      canvasId: uuid.nullable().optional(),
    }),
    document.extend({ kind: z.literal("photocraft") }),
  ])
  .refine((item) => item.key === `${item.kind}:${item.id}`, {
    path: ["key"],
    message: "Project tree key must match the item kind and ID.",
  });
export const projectTreeResponseSchema = projectFoldersSettingsSchema
  .pick({
    version: true,
    folders: true,
    unfiledCollapsed: true,
    designUnfiledCollapsed: true,
  })
  .extend({ items: z.array(projectTreeItemSchema) });
export const projectFolderCreateRequestSchema = z.object({ name });
export const projectFolderUpdateRequestSchema = projectFolderSchema
  .pick({
    name: true,
    pinned: true,
    collapsed: true,
  })
  .partial();
export const projectFolderReorderRequestSchema = z.object({
  folderIds: z.array(uuid).min(1).max(100),
});
export const projectFolderMoveItemRequestSchema = z.object({
  itemKey: treeItemKeySchema,
  folderId: uuid.nullable(),
});
export const projectFolderPinItemRequestSchema = z.object({
  itemKey: treeItemKeySchema,
  pinned: z.boolean(),
});
export const unfiledGroupSchema = z.enum(["canvas", "design"]);
export type UnfiledGroup = z.infer<typeof unfiledGroupSchema>;
export function unfiledGroupForKey(key: string): UnfiledGroup {
  return key.startsWith("canvas:") ? "canvas" : "design";
}

export const projectFolderUnfiledRequestSchema = z.object({
  group: unfiledGroupSchema.default("canvas"),
  collapsed: z.boolean(),
});
export const projectFolderAdoptUnfiledRequestSchema = z.object({
  group: unfiledGroupSchema,
  name,
  pinned: z.boolean().default(false),
});
export const projectFolderAdoptUnfiledResponseSchema = z.object({
  folder: projectFolderSchema.nullable(),
  adoptedCount: z.number().int().nonnegative(),
  tree: projectTreeResponseSchema,
});
export const projectFolderCreateResponseSchema = z.object({
  folder: projectFolderSchema,
  tree: projectTreeResponseSchema,
});

export type ProjectFolder = z.infer<typeof projectFolderSchema>;
export type ProjectFoldersSettings = z.infer<
  typeof projectFoldersSettingsSchema
>;
export type ProjectTreeItem = z.infer<typeof projectTreeItemSchema>;
export type ProjectTreeResponse = z.infer<typeof projectTreeResponseSchema>;
