import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_USER_ID, LOCAL_WORKSPACE_ID } from "@zora/shared";
import { expect, it } from "vitest";
import { FileDatabase } from "../../../apps/server/src/database/file-store.js";
import { closeSqlite } from "../../../apps/server/src/database/sqlite-connection.js";
import { restoreJobMedia } from "../../../apps/server/src/features/uploads/inline-media.js";
import { createUploadService } from "../../../apps/server/src/features/uploads/upload-service.js";
import { createLocalClient } from "../../../apps/server/src/local-client.js";
import {
  readLocalAsset,
  writeClaimedAsset,
} from "../../../apps/server/src/storage/local-assets.js";
import { ONE_PIXEL_PNG } from "../helpers/provider-fixtures.js";

it("stores only references on new writes, deduplicates uploads against existing media and restores provider inputs", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-media-"));
  const client = createLocalClient({
    dataRoot: root,
    localStorageRoot: join(root, "media"),
    port: 3001,
  });
  try {
    await client.operation("bootstrap_local_viewer");
    const project = await client.operation("create_project_with_canvas_local", {
      p_user_id: LOCAL_USER_ID,
      p_workspace_id: LOCAL_WORKSPACE_ID,
      p_name: "Media",
      p_slug: "media",
    });
    assert(project.data);
    const created = project.data as { canvas: { id: string } };
    const session = await client
      .from("chat_sessions")
      .insert({ canvas_id: created.canvas.id })
      .select("id")
      .single();
    assert(session.data);
    const bytes = Buffer.from(ONE_PIXEL_PNG, "base64");
    const image = `data:image/png;base64,${bytes.toString("base64")}`;
    const message = await client
      .from("chat_messages")
      .insert({
        session_id: session.data.id,
        role: "user",
        content: "image",
        content_blocks: [
          { type: "image", assetId: "old", url: image },
          { type: "tool", input: JSON.stringify({ input_images: [image] }) },
        ],
      })
      .select("*")
      .single();
    expect(message.error).toBeNull();
    expect(JSON.stringify(message.data)).not.toContain("base64");
    const invalid = await client.from("chat_messages").insert({
      session_id: session.data.id,
      role: "user",
      content: "invalid",
      content_blocks: [
        {
          type: "image",
          url: `data:image/png;base64,${Buffer.from("not an image").toString("base64")}`,
        },
      ],
    });
    expect(invalid.error).not.toBeNull();
    expect(client.database.rows("chat_messages")).toHaveLength(1);
    expect(client.database.rows("asset_objects")).toHaveLength(1);
    const uploads = createUploadService({
      createUserClient: () => client,
      localStorageRoot: client.localStorageRoot,
    });
    const user = {
      id: LOCAL_USER_ID,
      accessToken: "local",
      email: "local@test",
      userMetadata: {},
    };
    const input = {
      workspaceId: LOCAL_WORKSPACE_ID,
      bucket: "project-assets" as const,
      fileName: "new.png",
      fileBuffer: bytes,
      mimeType: "image/png",
    };
    const one = await uploads.uploadFile(user, input);
    const two = await uploads.uploadFile(user, input);
    expect(one.asset.id).toBe(two.asset.id);
    expect(client.database.rows("asset_objects")).toHaveLength(1);
    expect(
      await restoreJobMedia([one.url], client.localStorageRoot, (id) =>
        client.database.rows("asset_objects").find((a) => a.id === id),
      ),
    ).toEqual([image]);
    await expect(uploads.deleteAsset(user, one.asset.id)).rejects.toMatchObject(
      { statusCode: 409 },
    );
  } finally {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});

it("cleans interrupted stream staging and protects registered media from replacement", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-stream-staging-"));
  const database = new FileDatabase(root);
  const bucket = "project-assets";
  const objectPath = "fixture/generated.mp4";
  async function* download(body: string, fail = false) {
    yield Buffer.from(body);
    if (fail) throw new Error("fixture: download interrupted");
  }
  try {
    await expect(
      writeClaimedAsset(
        database,
        bucket,
        objectPath,
        download("partial", true),
      ),
    ).rejects.toThrow("download interrupted");
    expect(await readdir(database.storageRoot)).toEqual([]);
    await expect(
      writeClaimedAsset(database, bucket, objectPath, download("complete")),
    ).resolves.toBe(8);
    database.sqlite
      .prepare("INSERT INTO asset_objects(_key,data) VALUES (?,?)")
      .run(
        "fixture",
        JSON.stringify({ id: "fixture", bucket, object_path: objectPath }),
      );
    await expect(
      writeClaimedAsset(database, bucket, objectPath, download("complete")),
    ).resolves.toBe(8);
    await expect(
      writeClaimedAsset(database, bucket, objectPath, download("modified")),
    ).rejects.toThrow("registered with different content");
    expect(
      await readLocalAsset(database.storageRoot, bucket, objectPath),
    ).toEqual(Buffer.from("complete"));
    expect(await readdir(database.storageRoot)).toEqual([bucket]);
  } finally {
    closeSqlite(root);
    await rm(root, { recursive: true, force: true });
  }
});
