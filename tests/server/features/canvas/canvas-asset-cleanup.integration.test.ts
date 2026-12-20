import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_WORKSPACE_ID } from "@zora/shared";
import { expect, it } from "vitest";

import { loadServerEnv } from "../../../../apps/server/src/config/env.js";
import { closeSqlite } from "../../../../apps/server/src/database/sqlite-connection.js";
import { createLocalRequestAuthenticator } from "../../../../apps/server/src/database/user.js";
import { createViewerService } from "../../../../apps/server/src/features/bootstrap/ensure-user-foundation.js";
import { createProjectService } from "../../../../apps/server/src/features/projects/project-service.js";
import { writeLocalAsset } from "../../../../apps/server/src/features/uploads/upload-service.js";
import { createLocalClient } from "../../../../apps/server/src/local-client.js";
import { createLocalClientFactory } from "../../../../apps/server/src/local-client.js";

const enabled = true;

it.skipIf(!enabled).each(["local", "storage"] as const)(
  "moves a project into the seven-day recovery period using %s files",
  async (mode) => {
    const root = await mkdtemp(join(tmpdir(), "zora-cleanup-integration-"));
    const env = loadServerEnv({
      dataRoot: join(root, "database"),
      localStorageRoot: root,
    });
    const admin = createLocalClient(env);
    const user = await createLocalRequestAuthenticator().authenticate({
      headers: {},
    });
    if (!user) throw new Error("Local user unavailable");
    const viewerService = createViewerService({ getAdminClient: () => admin });
    const service = createProjectService({
      createUserClient: createLocalClientFactory(env),
      viewerService,
      ...(mode === "local" ? { localStorageRoot: root } : {}),
    });
    const projects: string[] = [];
    const assets = Array.from({ length: 4 }, () => ({
      id: randomUUID(),
      workspace_id: LOCAL_WORKSPACE_ID,
      bucket: "project-assets",
      object_path: `${LOCAL_WORKSPACE_ID}/generated/${randomUUID()}.png`,
    }));
    const [own, shared, chat, recovered] = assets;
    if (!own || !shared || !chat || !recovered)
      throw new Error("Missing fixtures");
    let pathOnly = "";
    try {
      const a = await service.createProject(user, {
        name: "Asset cleanup integration A",
      });
      projects.push(a.id);
      const b = await service.createProject(user, {
        name: "Asset cleanup integration B",
      });
      projects.push(b.id);
      const aCanvas = a.primaryCanvas?.id;
      const bCanvas = b.primaryCanvas?.id;
      if (!aCanvas || !bCanvas) throw new Error("Missing test canvas");
      pathOnly = `${LOCAL_WORKSPACE_ID}/canvas-files/${aCanvas}/unregistered.png`;
      expect(
        (await admin.from("asset_objects").insert(assets)).error,
      ).toBeNull();
      for (const objectPath of [
        ...assets.map((asset) => asset.object_path),
        pathOnly,
      ]) {
        if (mode === "local")
          await writeLocalAsset(
            root,
            "project-assets",
            objectPath,
            Buffer.from("test"),
          );
        else
          expect(
            (
              await admin.storage
                .from("project-assets")
                .upload(objectPath, Buffer.from("test"))
            ).error,
          ).toBeNull();
      }
      expect(
        (
          await admin
            .from("canvases")
            .update({
              content: {
                format: "loomic-workflow",
                version: 1,
                nodes: assets.map((asset) => ({
                  id: asset.id,
                  type: "image-input",
                  position: { x: 0, y: 0 },
                  data: { label: "Image", assetId: asset.id },
                })),
                edges: [],
                viewport: { x: 0, y: 0, zoom: 1 },
              },
            })
            .eq("id", aCanvas)
        ).error,
      ).toBeNull();
      expect(
        (
          await admin
            .from("canvases")
            .update({
              content: {
                format: "loomic-workflow",
                version: 1,
                nodes: [shared, recovered].map((asset) => ({
                  id: asset.id,
                  type: "image-input",
                  position: { x: 0, y: 0 },
                  data: { label: "Image", assetId: asset.id },
                })),
                edges: [],
                viewport: { x: 0, y: 0, zoom: 1 },
              },
            })
            .eq("id", bCanvas)
        ).error,
      ).toBeNull();
      const session = await admin
        .from("chat_sessions")
        .insert({ canvas_id: aCanvas })
        .select("id")
        .single();
      expect(session.error).toBeNull();
      expect(
        (
          await admin.from("chat_messages").insert({
            session_id: session.data?.id as string,
            role: "user",
            content: `Use ${chat.id}`,
          })
        ).error,
      ).toBeNull();

      await service.archiveProject(user, a.id);
      const remaining = await admin
        .from("asset_objects")
        .select("id")
        .in(
          "id",
          assets.map((asset) => asset.id),
        );
      expect(remaining.error).toBeNull();
      expect(remaining.data?.map((asset) => asset.id).sort()).toEqual(
        assets.map((asset) => asset.id).sort(),
      );
      for (const objectPath of [own.object_path, pathOnly]) {
        if (mode === "local")
          await expect(
            readFile(join(root, "project-assets", objectPath), "utf8"),
          ).resolves.toBe("test");
        else
          expect(
            (await admin.storage.from("project-assets").download(objectPath))
              .error,
          ).toBeNull();
      }
      for (const asset of [shared, chat, recovered]) {
        if (mode === "local")
          await expect(
            readFile(join(root, "project-assets", asset.object_path), "utf8"),
          ).resolves.toBe("test");
        else
          expect(
            (
              await admin.storage
                .from("project-assets")
                .download(asset.object_path)
            ).error,
          ).toBeNull();
      }
    } finally {
      if (mode === "storage")
        await admin.storage
          .from("project-assets")
          .remove([
            ...assets.map((asset) => asset.object_path),
            ...(pathOnly ? [pathOnly] : []),
          ]);
      expect(
        (
          await admin
            .from("asset_objects")
            .delete()
            .in(
              "id",
              assets.map((asset) => asset.id),
            )
        ).error,
      ).toBeNull();
      if (projects.length)
        expect(
          (await admin.from("projects").delete().in("id", projects)).error,
        ).toBeNull();
      closeSqlite(env.dataRoot);
      await rm(root, { recursive: true, force: true });
    }
  },
  60_000,
);

it.skipIf(!enabled)(
  "cleans 500 assets across 100 canvases in under 30 seconds",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "zora-cleanup-performance-"));
    const env = loadServerEnv({
      dataRoot: join(root, "database"),
      localStorageRoot: root,
    });
    const admin = createLocalClient(env);
    const user = await createLocalRequestAuthenticator().authenticate({
      headers: {},
    });
    if (!user) throw new Error("Local user unavailable");
    const service = createProjectService({
      createUserClient: createLocalClientFactory(env),
      viewerService: createViewerService({ getAdminClient: () => admin }),
      localStorageRoot: root,
    });
    const project = await service.createProject(user, {
      name: "Asset cleanup benchmark",
    });
    const canvases = Array.from({ length: 99 }, (_, i) => ({
      id: randomUUID(),
      project_id: project.id,
      name: `Canvas ${i}`,
    }));
    const canvasIds = [
      project.primaryCanvas?.id as string,
      ...canvases.map((canvas) => canvas.id),
    ];
    const assets = Array.from({ length: 500 }, (_, i) => ({
      id: randomUUID(),
      workspace_id: LOCAL_WORKSPACE_ID,
      project_id: project.id,
      bucket: "project-assets",
      object_path: `${LOCAL_WORKSPACE_ID}/canvas-files/${canvasIds[Math.floor(i / 5)]}/${i}.png`,
    }));
    try {
      expect((await admin.from("canvases").insert(canvases)).error).toBeNull();
      expect(
        (await admin.from("asset_objects").insert(assets)).error,
      ).toBeNull();
      await Promise.all(
        assets.map((asset) =>
          writeLocalAsset(
            root,
            asset.bucket,
            asset.object_path,
            Buffer.from("test"),
          ),
        ),
      );
      const started = performance.now();
      await service.archiveProject(user, project.id, true);
      const duration = performance.now() - started;
      console.info(
        `Asset cleanup benchmark: 100 canvases, 500 files, ${Math.round(duration)}ms`,
      );
      expect(duration).toBeLessThan(30_000);
      const remaining = await admin
        .from("asset_objects")
        .select("id")
        .eq("project_id", project.id);
      expect(remaining.error).toBeNull();
      expect(remaining.data).toEqual([]);
      await expect(
        readFile(
          join(root, "project-assets", assets[0]?.object_path as string),
        ),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      expect(
        (await admin.from("projects").delete().eq("id", project.id)).error,
      ).toBeNull();
      closeSqlite(env.dataRoot);
      await rm(root, { recursive: true, force: true });
    }
  },
  60_000,
);
