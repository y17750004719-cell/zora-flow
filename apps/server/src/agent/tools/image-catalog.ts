import type { ContentBlock } from "@zora/shared";
import type { LocalClient } from "../../database/user.js";
import { assetExists } from "../../features/bot/bot-anchor-service.js";
import type { BotStorageService } from "../../features/bot/bot-storage-service.js";
import { reconcileImageJobBlocks } from "../../features/jobs/image-job-results.js";
import { readLocalAsset } from "../../features/uploads/upload-service.js";
import { downloadImageBuffer } from "../../generation/utils.js";
import type { AgentConfigurable } from "../agent-config.js";
import { workflowImages } from "./workflow-images.js";

export type CatalogImage = {
  imageRef: string;
  source: "upload" | "generated" | "canvas";
  name: string;
  description?: string;
  createdAt: string;
  messageId?: string;
  conversationImageIndex?: number;
  width?: number;
  height?: number;
  assetId?: string;
  webRef?: string;
  url?: string;
  providerOutput?: true;
};

export function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function dimensions(value: Record<string, unknown>) {
  return {
    ...(typeof value.width === "number" ? { width: value.width } : {}),
    ...(typeof value.height === "number" ? { height: value.height } : {}),
  };
}

/** Check ownership explicitly: the local client uses a fixed identity. */
export async function loadImageScope(
  client: LocalClient,
  config: AgentConfigurable,
) {
  if (!config.session_id || !config.canvas_id || !config.user_id) {
    throw new Error(
      "Image access requires the current session, canvas and user.",
    );
  }
  const { data: session, error: sessionError } = await client
    .from("chat_sessions")
    .select("id, canvas_id, created_by")
    .eq("id", config.session_id)
    .eq("canvas_id", config.canvas_id)
    .maybeSingle();
  if (
    sessionError ||
    !session ||
    (session.created_by && session.created_by !== config.user_id)
  )
    throw new Error("Image session is unavailable.");
  const { data: canvas, error: canvasError } = await client
    .from("canvases")
    .select("id, project_id, content, updated_at")
    .eq("id", config.canvas_id)
    .maybeSingle();
  if (canvasError || !canvas) throw new Error("Image canvas is unavailable.");
  const { data: project, error: projectError } = await client
    .from("projects")
    .select("workspace_id")
    .eq("id", canvas.project_id)
    .maybeSingle();
  if (
    projectError ||
    !project ||
    (config.project_id && config.project_id !== canvas.project_id) ||
    (config.workspace_id && config.workspace_id !== project.workspace_id)
  )
    throw new Error("Image workspace is unavailable.");
  const { data: workspace, error: workspaceError } = await client
    .from("workspaces")
    .select("id")
    .eq("id", project.workspace_id)
    .eq("owner_user_id", config.user_id)
    .maybeSingle();
  if (workspaceError || !workspace)
    throw new Error("Image access is not permitted.");
  return {
    canvas,
    workspaceId: project.workspace_id,
    sessionId: config.session_id,
  };
}

export async function collectImages(
  client: LocalClient,
  scope: Awaited<ReturnType<typeof loadImageScope>>,
  botService?: BotStorageService,
): Promise<CatalogImage[]> {
  const { data: jobs, error: jobError } = await client
    .from("background_jobs")
    .select("id, status, result, error_code, error_message")
    .eq("session_id", scope.sessionId)
    .eq("job_type", "image_generation");
  if (jobError) throw new Error("Could not read image generation results.");
  const imageJobs = new Map(
    (jobs ?? []).map((job) => [
      job.id,
      job as unknown as Record<string, unknown>,
    ]),
  );
  const images: CatalogImage[] = [];
  // Read database pages so PostgREST's row limit cannot hide older images.
  for (let offset = 0; ; offset += 100) {
    const { data, error } = await client
      .from("chat_messages")
      .select("id, role, content, content_blocks, created_at")
      .eq("session_id", scope.sessionId)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(offset, offset + 99);
    if (error) throw new Error("Could not read images from this conversation.");
    for (const row of data ?? []) {
      const blocks = Array.isArray(row.content_blocks)
        ? row.content_blocks
        : [];
      let ordinal = 0;
      const add = (
        value: Record<string, unknown>,
        source: CatalogImage["source"],
        name?: string,
        webRef?: string,
      ) => {
        const url = text(value.url) ?? text(value.imageUrl);
        const assetId = text(value.assetId);
        if (!url && !assetId) return;
        images.push({
          imageRef: assetId
            ? `asset:${assetId}`
            : `message:${row.id}:${ordinal}`,
          source,
          name: (
            text(value.name) ??
            text(value.title) ??
            name ??
            row.content ??
            "Image"
          ).slice(0, 480),
          description: (name ?? row.content ?? "").slice(0, 480),
          createdAt: row.created_at,
          messageId: row.id,
          ...dimensions(value),
          ...(url ? { url } : {}),
          ...(assetId ? { assetId } : {}),
          ...(webRef ? { webRef } : {}),
        });
        ordinal++;
      };
      const resolved = reconcileImageJobBlocks(
        blocks as ContentBlock[],
        imageJobs,
      );
      for (const raw of resolved ?? []) {
        const block = record(raw);
        if (
          row.role === "assistant" &&
          row.id.startsWith("reply-") &&
          block.type === "tool" &&
          block.toolName === "view_images" &&
          block.status === "completed"
        ) {
          const output = record(block.output);
          if (Array.isArray(output.images))
            for (const item of output.images) {
              const image = record(item);
              const assetRef = text(image.assetRef);
              const webRef = text(image.imageRef);
              if (
                image.status === "viewed" &&
                webRef?.startsWith("web:") &&
                assetRef?.startsWith("asset:")
              )
                add(
                  { ...image, assetId: assetRef.slice(6) },
                  "upload",
                  undefined,
                  webRef,
                );
            }
        }
        if (block.type === "image")
          add(block, block.source === "canvas-ref" ? "canvas" : "upload");
        const artifacts = Array.isArray(block.artifacts) ? block.artifacts : [];
        for (const rawArtifact of artifacts) {
          const artifact = record(rawArtifact);
          if (artifact.type === "image")
            add(artifact, "generated", text(record(block.input).prompt));
        }
        if (
          ["generate_image", "edit_image"].includes(String(block.toolName)) &&
          !artifacts.some((a) => record(a).type === "image")
        ) {
          add(
            record(block.output),
            "generated",
            text(record(block.input).prompt),
          );
        }
      }
    }
    if (!data || data.length < 100) break;
  }
  // Number conversation images from oldest to newest, preserving order within each message.
  const messageGroups = new Map<string, CatalogImage[]>();
  for (const image of images) {
    const group = messageGroups.get(image.messageId ?? image.imageRef) ?? [];
    group.push(image);
    messageGroups.set(image.messageId ?? image.imageRef, group);
  }
  let conversationImageIndex = 0;
  for (const group of [...messageGroups.values()].reverse())
    for (const image of group)
      image.conversationImageIndex = ++conversationImageIndex;
  const anchors: CatalogImage[] = [];
  if (botService)
    for (const anchor of await botService.anchors(scope.canvas.id)) {
      if (await assetExists(client, scope.workspaceId, anchor.assetRef))
        anchors.push({
          imageRef: anchor.assetRef,
          assetId: anchor.assetRef.slice(6),
          source: "canvas",
          name: anchor.label,
          description: anchor.roleNote,
          createdAt: anchor.createdAt,
        });
    }
  const all = [
    ...anchors,
    ...workflowImages(scope.canvas.content, scope.canvas.updated_at),
    ...images,
  ];
  return [
    ...new Map(
      all
        .reverse()
        .map((image) => [
          image.assetId ? `asset:${image.assetId}` : image.imageRef,
          image,
        ]),
    ).values(),
  ].sort((a, b) => {
    if (a.source === "canvas" && b.source !== "canvas") return 1;
    if (a.source !== "canvas" && b.source === "canvas") return -1;
    return b.createdAt.localeCompare(a.createdAt);
  });
}

/** Only resolve server-verified catalog entries, never a tool-supplied URL/path. */
export async function readCatalogImage(
  client: LocalClient,
  image: CatalogImage,
  workspaceId: string,
  localStorageRoot?: string,
  allowProviderUrl = true,
  visited = new Set<string>(),
): Promise<Buffer> {
  const reference = image.assetId
    ? `asset:${image.assetId}`
    : (image.url ?? "");
  if (visited.has(reference))
    throw new Error("Image storage reference contains a cycle.");
  visited.add(reference);
  const download = async (bucket: string, objectPath: string) => {
    if (
      bucket !== "project-assets" ||
      !objectPath.startsWith(`${workspaceId}/`) ||
      objectPath
        .split("/")
        .some((s) => s === "." || s === ".." || s.includes("\\"))
    ) {
      throw new Error("Image storage reference is outside this workspace.");
    }
    if (localStorageRoot) {
      try {
        return await readLocalAsset(localStorageRoot, bucket, objectPath);
      } catch {
        throw new Error("Image file is unavailable or was deleted.");
      }
    }
    const { data, error } = await client.storage
      .from(bucket)
      .download(objectPath);
    if (error || !data)
      throw new Error("Image file is unavailable or was deleted.");
    return Buffer.from(await data.arrayBuffer());
  };
  if (image.assetId) {
    const { data, error } = await client
      .from("asset_objects")
      .select("bucket, object_path")
      .eq("id", image.assetId)
      .eq("workspace_id", workspaceId)
      .maybeSingle();
    if (error) throw new Error("Image asset is unavailable.");
    if (data) return download(data.bucket, data.object_path);
    if (image.source === "generated") {
      const { data: asset, error: assetError } = await client
        .from("assets")
        .select("url")
        .eq("id", image.assetId)
        .eq("workspace_id", workspaceId)
        .maybeSingle();
      if (!assetError && asset?.url) {
        const { assetId: _id, ...rest } = image;
        return readCatalogImage(
          client,
          { ...rest, url: asset.url, providerOutput: true },
          workspaceId,
          localStorageRoot,
          allowProviderUrl,
          visited,
        );
      }
    }
    throw new Error("Image asset is unavailable or was deleted.");
  }
  const url = image.url ?? "";
  if (url.startsWith("data:image/"))
    return downloadImageBuffer(url, "Invalid image");
  if (url.startsWith("oss://")) {
    const ref = url.slice(6);
    const slash = ref.indexOf("/");
    if (slash < 0)
      return readCatalogImage(
        client,
        { ...image, assetId: ref },
        workspaceId,
        localStorageRoot,
        allowProviderUrl,
        visited,
      );
    return download(ref.slice(0, slash), ref.slice(slash + 1));
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("Image content is unavailable.");
  }
  // Resolve storage paths directly instead of fetching an expired signed URL.
  const path = decodeURIComponent(parsed.pathname);
  const stored = path.match(
    /\/(?:api\/local-files|storage\/v1\/object\/(?:sign|public|authenticated))\/([^/]+)\/(.+)$/,
  );
  if (stored?.[1] && stored[2]) return download(stored[1], stored[2]);
  const upload = path.match(/^\/api\/uploads\/([^/]+)\/file$/);
  if (upload?.[1])
    return readCatalogImage(
      client,
      { ...image, assetId: upload[1] },
      workspaceId,
      localStorageRoot,
      allowProviderUrl,
      visited,
    );
  // Provider URLs are accepted only from generated artifacts already in scope.
  if (
    allowProviderUrl &&
    image.providerOutput &&
    parsed.protocol === "https:"
  ) {
    return downloadImageBuffer(url, "Generated image is unavailable");
  }
  throw new Error("Image is not backed by an accessible stored file.");
}

export function imageMetadata(image: CatalogImage) {
  const {
    assetId: _assetId,
    url: _url,
    providerOutput: _providerOutput,
    ...metadata
  } = image;
  return metadata;
}
