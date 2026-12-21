import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_USER_ID, LOCAL_WORKSPACE_ID } from "@zora/shared";
import { expect, it, vi } from "vitest";
import { createImageVision } from "../../../apps/server/src/agent/image-vision.js";
import { closeSqlite } from "../../../apps/server/src/database/sqlite-connection.js";
import { downloadRemoteImageSafely } from "../../../apps/server/src/features/jobs/safe-image-download.js";
import { createUploadService } from "../../../apps/server/src/features/uploads/upload-service.js";
import { WebImageProxyRegistry } from "../../../apps/server/src/features/web-images/proxy-token-registry.js";
import { WebImagePersistService } from "../../../apps/server/src/features/web-images/web-image-persist-service.js";
import { WebImageProxyService } from "../../../apps/server/src/features/web-images/web-image-proxy-service.js";
import { createLocalClient } from "../../../apps/server/src/local-client.js";
import { ONE_PIXEL_PNG } from "../helpers/provider-fixtures.js";

vi.mock(
  "../../../apps/server/src/features/jobs/safe-image-download.js",
  () => ({
    RemoteDownloadError: class extends Error {},
    downloadRemoteImageSafely: vi.fn(),
  }),
);

it("recovers trusted history and views mixed references, deduplicating assets without writing canvas content", async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), "zora-web-vision-"));
  const localStorageRoot = join(dataRoot, "storage");
  const png = Buffer.from(ONE_PIXEL_PNG, "base64");
  const local = createLocalClient({ dataRoot, localStorageRoot, port: 12345 });
  const createUserClient = () => local;
  const registry = new WebImageProxyRegistry();
  const uploads = createUploadService({ createUserClient, localStorageRoot });
  const webImagePersistService = new WebImagePersistService(
    new WebImageProxyService(registry),
    uploads,
    LOCAL_WORKSPACE_ID,
  );
  const vision = createImageVision({
    createUserClient,
    localStorageRoot,
    webImageProxyRegistry: registry,
    webImagePersistService,
  });
  vi.mocked(downloadRemoteImageSafely)
    .mockReset()
    .mockImplementation(async (url) =>
      url.includes("invalid") ? Buffer.from("<svg/>") : png,
    );
  try {
    await local.operation("bootstrap_local_viewer");
    const created = await local.operation("create_project_with_canvas_local", {
      p_user_id: LOCAL_USER_ID,
      p_workspace_id: LOCAL_WORKSPACE_ID,
      p_name: "Fixture",
      p_slug: "fixture",
      p_description: "",
      p_canvas_name: "Fixture canvas",
    });
    const linked = created.data as unknown as {
      canvas: { id: string; content: unknown };
      project: { id: string };
    };
    if (!linked) throw new Error(JSON.stringify(created.error));
    const { canvas, project } = linked;
    const first = await local
      .from("chat_sessions")
      .insert({ canvas_id: canvas.id, created_by: LOCAL_USER_ID })
      .select("id")
      .single();
    const second = await local
      .from("chat_sessions")
      .insert({ canvas_id: canvas.id, created_by: LOCAL_USER_ID })
      .select("id")
      .single();
    if (!first.data || !second.data)
      throw new Error("Fixture sessions were not created");
    const image = {
      id: "chair",
      webRef: "web:chair",
      imageUrl: "https://reference.test/chair.png",
      title: "Chair",
      proxyToken: "previous-process",
    };
    const insert = await local.from("chat_messages").insert({
      id: "reply-reference-fixture",
      role: "assistant",
      session_id: first.data.id,
      content: "",
      content_blocks: [
        {
          type: "tool",
          toolName: "image_search",
          toolCallId: "search",
          status: "completed",
          output: { images: [image] },
        },
      ],
    });
    expect(insert.error).toBeNull();
    const context = {
      configurable: {
        user_id: LOCAL_USER_ID,
        access_token: "local",
        project_id: project.id,
        workspace_id: LOCAL_WORKSPACE_ID,
        canvas_id: canvas.id,
        session_id: first.data.id,
        thread_id: "fixture",
      },
    };
    const view = (refs: string[], overrides = {}) =>
      vision.tools[1].invoke(
        { imageRefs: refs },
        { configurable: { ...context.configurable, ...overrides } },
      );
    const other = {
      ...image,
      id: "copy",
      webRef: "web:copy",
      imageUrl: "https://reference.test/copy.png",
    };
    const bad = {
      ...image,
      id: "bad-image",
      webRef: "web:bad-image",
      imageUrl: "https://reference.test/invalid.png",
    };
    vision.rememberWebImages(context, [other, bad]);
    const hidden = await view([image.webRef], { session_id: second.data.id });
    expect(hidden).toMatchObject({ images: [{ status: "error" }] });
    expect(
      await view([image.webRef], { project_id: "unrelated-project" }),
    ).toMatchObject({ error: expect.any(String) });
    expect(
      await view([image.webRef], { workspace_id: "unrelated-workspace" }),
    ).toMatchObject({ error: expect.any(String) });
    expect(
      await view([image.webRef], { user_id: "another-user" }),
    ).toMatchObject({ error: expect.any(String) });
    expect(downloadRemoteImageSafely).not.toHaveBeenCalled();
    const result = await view([
      image.webRef,
      other.webRef,
      bad.webRef,
      "web:over-limit",
    ]);
    if (!("images" in result)) throw new Error(result.error);
    const [linkedImage, copiedImage] = result.images;
    expect(linkedImage).toMatchObject({
      status: "viewed",
      assetRef: expect.stringMatching(/^asset:/),
    });
    if (!linkedImage || !("assetRef" in linkedImage) || !linkedImage.assetRef)
      throw new Error("Reference was not persisted");
    expect(copiedImage).toMatchObject({
      status: "viewed",
      assetRef: linkedImage.assetRef,
    });
    expect(result.images?.[2]).toMatchObject({ status: "error" });
    expect(result.images?.[3]).toMatchObject({
      status: "error",
      error: expect.stringContaining("three"),
    });
    await expect(
      view([linkedImage.assetRef, image.webRef]),
    ).resolves.toMatchObject({
      images: [{ status: "viewed" }, { status: "viewed" }],
    });
    const wrap = vision.middleware.wrapModelCall;
    if (!wrap) throw new Error("Missing vision middleware");
    const next = vi.fn();
    await wrap({ messages: [], runtime: context } as never, next);
    expect(next.mock.calls[0]?.[0].messages.at(-1).content).toContainEqual(
      expect.objectContaining({ type: "image_url" }),
    );
    expect(await vision.resolveReference(image.webRef, context)).toContain(
      "data:image/png;base64,",
    );
    const assets = await local.from("asset_objects").select("id");
    expect(assets.data).toHaveLength(1);
    const afterCanvas = await local
      .from("canvases")
      .select("content")
      .eq("id", canvas.id)
      .single();
    expect(afterCanvas.data?.content).toEqual(canvas.content);
  } finally {
    vision.dispose();
    closeSqlite(dataRoot);
    await rm(dataRoot, { recursive: true, force: true });
  }
});
