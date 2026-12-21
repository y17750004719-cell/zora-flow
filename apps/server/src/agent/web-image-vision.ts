import type { ContentBlock, WebReferenceImage } from "@zora/shared";
import type { LocalClient } from "../database/user.js";
import type { WebImageProxyRegistry } from "../features/web-images/proxy-token-registry.js";
import type { WebImagePersistService } from "../features/web-images/web-image-persist-service.js";
import {
  isAgentReply,
  readWebImageBlock,
  registerWebImage,
} from "../features/web-images/web-reference-images.js";
import type { AgentConfigurable } from "./agent-config.js";
import type { CatalogImage, loadImageScope } from "./tools/image-catalog.js";

type Scope = Awaited<ReturnType<typeof loadImageScope>>;

export function createWebImageVision(deps: {
  webImageProxyRegistry?: WebImageProxyRegistry | undefined;
  webImagePersistService?: WebImagePersistService | undefined;
}) {
  const remembered = new Map<string, Map<string, WebReferenceImage>>();
  const persisted = new Map<string, Map<string, CatalogImage>>();
  const inflight = new Map<string, Promise<CatalogImage>>();

  function remember(key: string, images: WebReferenceImage[]) {
    if (!images.length) return;
    const entries = remembered.get(key) ?? new Map<string, WebReferenceImage>();
    for (const image of images)
      if (image.webRef) entries.set(image.webRef, image);
    for (const oldest of entries.keys()) {
      if (entries.size <= 128) break;
      entries.delete(oldest);
    }
    rememberContext(remembered, key, entries);
  }

  async function findHistory(
    client: LocalClient,
    sessionId: string,
    ref: string,
  ) {
    for (let offset = 0; ; offset += 100) {
      const { data, error } = await client
        .from("chat_messages")
        .select("id, role, content_blocks")
        .eq("session_id", sessionId)
        .eq("role", "assistant")
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(offset, offset + 99);
      if (error)
        throw new Error(
          "Could not read the reference image from this conversation.",
        );
      for (const row of data ?? []) {
        if (
          !isAgentReply(row.id, row.role) ||
          !Array.isArray(row.content_blocks)
        )
          continue;
        for (const block of row.content_blocks as ContentBlock[]) {
          const image = readWebImageBlock(block).find(
            (item) => item.webRef === ref,
          );
          if (image) return image;
        }
      }
      if (!data || data.length < 100) return;
    }
  }

  async function persist(
    client: LocalClient,
    scope: Scope,
    config: AgentConfigurable,
    key: string,
    ref: string,
  ) {
    const { webImageProxyRegistry: registry, webImagePersistService: service } =
      deps;
    if (!registry || !service || !config.user_id || !config.access_token)
      throw new Error("Web image access is unavailable.");
    const item =
      remembered.get(key)?.get(ref) ??
      (await findHistory(client, scope.sessionId, ref));
    const token = item && registerWebImage(registry, item);
    if (!token)
      throw new Error("Web image is not available in this conversation.");
    const result = await service.persist(
      {
        id: config.user_id,
        accessToken: config.access_token,
        email: "",
        userMetadata: {},
      },
      {
        proxyToken: token,
        projectId: scope.canvas.project_id,
        canvasId: scope.canvas.id,
        title: item?.title ?? "Web image",
      },
      scope.workspaceId,
    );
    const image: CatalogImage = {
      imageRef: ref,
      source: "upload",
      name: item?.title || "Web image",
      createdAt: result.asset.createdAt,
      assetId: result.asset.id,
      width: result.width,
      height: result.height,
    };
    const images = persisted.get(key) ?? new Map<string, CatalogImage>();
    images.set(ref, image);
    for (const oldest of images.keys()) {
      if (images.size <= 128) break;
      images.delete(oldest);
    }
    rememberContext(persisted, key, images);
    return image;
  }

  return {
    remember,
    resolve(key: string, ref: string) {
      return persisted.get(key)?.get(ref);
    },
    assets(key: string) {
      return [...(persisted.get(key)?.values() ?? [])].map((image) => ({
        ...image,
        imageRef: `asset:${image.assetId}`,
      }));
    },
    async view(
      client: LocalClient,
      scope: Scope,
      config: AgentConfigurable,
      key: string,
      ref: string,
    ) {
      const pendingKey = JSON.stringify([key, ref]);
      const current = persisted.get(key)?.get(ref);
      if (current) return current;
      const pending = inflight.get(pendingKey);
      if (pending) return pending;
      const request = persist(client, scope, config, key, ref).finally(() =>
        inflight.delete(pendingKey),
      );
      inflight.set(pendingKey, request);
      return request;
    },
    dispose() {
      remembered.clear();
      persisted.clear();
      inflight.clear();
    },
  };
}

function rememberContext<T>(contexts: Map<string, T>, key: string, value: T) {
  contexts.delete(key);
  contexts.set(key, value);
  for (const oldest of contexts.keys()) {
    if (contexts.size <= 64) break;
    contexts.delete(oldest);
  }
}
