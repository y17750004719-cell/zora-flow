import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { LOCAL_USER_ID, LOCAL_WORKSPACE_ID } from "@zora/shared";
import sharp from "sharp";
import { expect, it, vi } from "vitest";
import { buildApp } from "../../apps/server/src/app.js";
import { closeSqlite } from "../../apps/server/src/database/sqlite-connection.js";
import { createTrashService } from "../../apps/server/src/features/cleanup/trash-service.js";
import { validatePhotoCraftPackage } from "../../apps/server/src/features/editors/pcraft-package.js";
import { createPhotoCraftDocumentService } from "../../apps/server/src/features/editors/photocraft-document-service.js";
import { unavailablePhotoCraft } from "../../apps/server/src/features/editors/photocraft-static-server.js";
import { createLocalClient } from "../../apps/server/src/local-client.js";

function fixtureZip(
  name = "manifest.json",
  mode = 0o100644,
  inflated?: number,
) {
  const data = Buffer.from(
    JSON.stringify({
      format_version: 1,
      document: { layers: [], size: { width: 4, height: 5 } },
    }),
  );
  const filename = Buffer.from(name);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc32(data), 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(filename.length, 26);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(0x0314, 4);
  local.copy(central, 6, 4, 28);
  if (inflated) {
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(inflated, 24);
  }
  central.writeUInt32LE(mode * 65536, 38);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + filename.length, 12);
  end.writeUInt32LE(local.length + filename.length + data.length, 16);
  return Buffer.concat([local, filename, data, central, filename, end]);
}

const png = () =>
  sharp({
    create: { width: 4, height: 5, channels: 4, background: "#30303080" },
  })
    .png()
    .toBuffer();

it("rejects unsafe ZIP entries, cumulative size overflow and actual oversized covers", async () => {
  const cover = await png();
  await expect(
    validatePhotoCraftPackage(fixtureZip(), cover),
  ).resolves.toBeUndefined();
  await expect(
    validatePhotoCraftPackage(fixtureZip("../manifest.json"), cover),
  ).rejects.toThrow("无法读取");
  await expect(
    validatePhotoCraftPackage(fixtureZip("manifest.json", 0o120777), cover),
  ).rejects.toThrow("ZIP");
  await expect(
    validatePhotoCraftPackage(
      fixtureZip("manifest.json", 0o100644, 512 * 1024 * 1024 + 1),
      cover,
    ),
  ).rejects.toThrow("ZIP");
  await expect(
    validatePhotoCraftPackage(fixtureZip(), Buffer.alloc(8 * 1024 * 1024 + 1)),
  ).rejects.toThrow("8 MiB");
});

it("stores both asset references in the same revision and enforces ownership, retries and conflicts", async () => {
  const root = await mkdtemp(join(tmpdir(), "photocraft-documents-"));
  try {
    const client = createLocalClient({
      dataRoot: root,
      localStorageRoot: join(root, "storage"),
      port: 0,
    });
    await client.operation("bootstrap_local_viewer");
    const created = await client.operation("create_project_with_canvas_local", {
      p_user_id: LOCAL_USER_ID,
      p_workspace_id: LOCAL_WORKSPACE_ID,
      p_name: "PhotoCraft",
      p_slug: "photocraft",
      p_canvas_name: "Canvas",
    });
    if (created.error) throw new Error(created.error.message);
    const { project } = created.data as { project: { id: string } };
    const create = {
      projectId: project.id,
      title: "中文修图",
      baseRevision: 0,
      commitId: randomUUID(),
    };
    const service = createPhotoCraftDocumentService(client.database, vi.fn());
    const id = randomUUID();
    const cover = await png();
    const source = fixtureZip();
    await expect(
      service.saveDocumentSnapshot(
        LOCAL_USER_ID,
        id,
        create,
        source,
        Buffer.from("bad"),
      ),
    ).rejects.toThrow("PNG");
    expect(client.database.rows("asset_objects")).toHaveLength(0);
    const saved = await service.saveDocumentSnapshot(
      LOCAL_USER_ID,
      id,
      create,
      source,
      cover,
    );
    expect(saved.projectId).not.toBe(project.id);
    expect(saved).toMatchObject({
      id,
      appId: "photocraft",
      revision: 1,
      previewRevision: 1,
    });
    expect(
      client.database.rows("asset_objects", [
        saved.sourceAssetId,
        String(saved.previewAssetId),
      ]),
    ).toHaveLength(2);
    const { stream } = await service.openDocumentSource(LOCAL_USER_ID, id);
    const bytes: Buffer[] = [];
    for await (const chunk of stream) bytes.push(chunk);
    expect(Buffer.concat(bytes)).toEqual(source);
    await expect(
      service.saveDocumentSnapshot(LOCAL_USER_ID, id, create, source, cover),
    ).resolves.toEqual(saved);
    await expect(
      service.saveDocumentSnapshot(
        LOCAL_USER_ID,
        id,
        { ...create, commitId: randomUUID() },
        source,
        cover,
      ),
    ).rejects.toMatchObject({ statusCode: 409, currentRevision: 1 });
    expect(() => service.getDocument(randomUUID(), id)).toThrow("找不到");
    expect(service.getDocument(LOCAL_USER_ID, id)).toEqual(saved);
    const app = buildApp({
      env: {
        dataRoot: root,
        localStorageRoot: client.localStorageRoot,
        providerConnections: [],
      },
      photoCraftStatus: unavailablePhotoCraft("disabled"),
    });
    try {
      await createTrashService(client).cleanup(Date.now() + 3 * 86_400_000);
      expect(
        (await app.inject("/api/editors/photocraft/status")).json(),
      ).toMatchObject({ reason: "disabled", enabled: false });
      expect(
        (await app.inject(`/api/editors/photocraft/documents/${id}`))
          .statusCode,
      ).toBe(200);
      expect(
        (await app.inject(`/api/editors/photocraft/documents/${id}/source`))
          .rawPayload,
      ).toEqual(source);
      const preview = await app.inject(`/api/assets/${saved.previewAssetId}`);
      expect(preview.statusCode).toBe(200);
      expect(preview.rawPayload).toEqual(cover);
    } finally {
      await app.close();
    }
  } finally {
    closeSqlite(root);
    await rm(root, { force: true, recursive: true });
  }
});

it("creates standalone PhotoCraft from the WASM template and rolls back a missing folder", async () => {
  const root = await mkdtemp(join(tmpdir(), "photocraft-standalone-"));
  const app = buildApp({ env: { dataRoot: root, providerConnections: [] } });
  try {
    await app.inject("/api/viewer");
    const url = "/api/editors/photocraft/standalone-documents";
    const missing = await app.inject({
      method: "POST",
      url,
      payload: { folderId: randomUUID() },
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json().error.code).toBe("folder_not_found");
    expect(
      (await app.inject("/api/workspace/project-tree")).json().items,
    ).toEqual([]);
    const invalid = await app.inject({
      method: "POST",
      url,
      payload: { title: "" },
    });
    expect(invalid.json().error.code).toBe("invalid_design_document_request");
    const { folder } = (
      await app.inject({
        method: "POST",
        url: "/api/workspace/project-folders",
        payload: { name: "Mixed" },
      })
    ).json();
    const response = await app.inject({
      method: "POST",
      url,
      payload: { folderId: folder.id, title: "Poster" },
    });
    expect(response.statusCode, response.body).toBe(201);
    expect(response.headers["cache-control"]).toBe("no-store");
    const { document, projectId } = response.json();
    expect(document).toMatchObject({
      projectId,
      revision: 1,
      previewRevision: 1,
      title: "Poster",
    });
    const source = await app.inject(
      `/api/editors/photocraft/documents/${document.id}/source`,
    );
    expect(source.rawPayload).toEqual(
      await readFile(
        new URL(
          "../../integrations/photocraft/templates/blank-v0.20.2.pcraft",
          import.meta.url,
        ),
      ),
    );
    expect(
      (await app.inject("/api/workspace/project-tree")).json().items,
    ).toMatchObject([
      { id: document.id, kind: "photocraft", folderId: folder.id },
    ]);
  } finally {
    await app.close();
    closeSqlite(root);
    await rm(root, { force: true, recursive: true });
  }
});
