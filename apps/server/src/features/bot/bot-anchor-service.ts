import { randomBytes } from "node:crypto";
import {
  BOT_BUDGET,
  type BotVisualAnchor,
  botVisualAnchorSchema,
} from "@zora/shared";
import type { LocalClient } from "../../database/user.js";
import {
  BotError,
  assertNoSecrets,
  validateCanvasId,
} from "./bot-path-guard.js";
import type { BotStorageService } from "./bot-storage-service.js";

export async function validateCanvasWorkspace(
  client: LocalClient,
  canvasId: string,
  workspaceId: string,
) {
  validateCanvasId(canvasId);
  const { data: canvas, error } = await client
    .from("canvases")
    .select("id, project_id, content")
    .eq("id", canvasId)
    .maybeSingle();
  if (error || !canvas)
    throw new BotError("invalid_canvas_id", "画布不可用", 404);
  const project = await client
    .from("projects")
    .select("workspace_id")
    .eq("id", canvas.project_id)
    .eq("workspace_id", workspaceId)
    .maybeSingle();
  if (project.error || !project.data)
    throw new BotError("invalid_canvas_id", "画布不属于当前工作区", 404);
  return canvas;
}
export async function assetExists(
  client: LocalClient,
  workspaceId: string,
  assetRef: string,
): Promise<boolean> {
  if (!/^asset:[A-Za-z0-9_-]{8,64}$/.test(assetRef)) return false;
  const { data, error } = await client
    .from("asset_objects")
    .select("id")
    .eq("id", assetRef.slice(6))
    .eq("workspace_id", workspaceId)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) throw new BotError("asset_lookup_failed", "无法检查图片资产", 500);
  return !!data;
}
export class BotAnchorService {
  constructor(private readonly storage: BotStorageService) {}
  async add(
    canvasId: string,
    input: Omit<BotVisualAnchor, "id" | "createdAt">,
    validate: (assetRef: string) => Promise<boolean>,
  ) {
    validateCanvasId(canvasId);
    if (!(await validate(input.assetRef)))
      throw new BotError("invalid_asset_ref", "图片不属于当前工作区或已被移除");
    return this.storage.transaction(async () => {
      const anchors = await this.storage.anchors(canvasId);
      if (anchors.some((item) => item.assetRef === input.assetRef))
        throw new BotError("duplicate_anchor", "图片已钉选", 409);
      if (anchors.length >= BOT_BUDGET.VISUAL_ANCHORS_MAX_ITEMS)
        throw new BotError("anchor_limit_reached", "视觉锚点已达上限");
      const anchor = botVisualAnchorSchema.parse({
        ...input,
        id: `anc_${randomBytes(6).toString("hex")}`,
        createdAt: new Date().toISOString(),
      });
      assertNoSecrets(JSON.stringify(anchor));
      await this.storage.write(
        ["projects", canvasId, "visual-anchors.json"],
        JSON.stringify([...anchors, anchor], null, 2),
      );
      return anchor;
    });
  }
  async update(
    canvasId: string,
    id: string,
    patch: { label?: string | undefined; roleNote?: string | undefined } | null,
  ) {
    return this.storage.transaction(async () => {
      const anchors = await this.storage.anchors(canvasId);
      const index = anchors.findIndex((item) => item.id === id);
      if (index < 0)
        throw new BotError("anchor_not_found", "视觉锚点不存在", 404);
      const old = anchors[index];
      if (!old) throw new BotError("anchor_not_found", "视觉锚点不存在", 404);
      const anchor = botVisualAnchorSchema.parse({ ...old, ...patch });
      if (patch) anchors[index] = anchor;
      else anchors.splice(index, 1);
      await this.storage.write(
        ["projects", validateCanvasId(canvasId), "visual-anchors.json"],
        JSON.stringify(anchors, null, 2),
      );
      return anchor;
    });
  }
}
