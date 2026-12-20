import { statSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ONE_PIXEL_PNG } from "../../helpers/provider-fixtures.js";

import type { FileDatabase } from "../../../../apps/server/src/database/file-store.js";
import type { AuthenticatedUser } from "../../../../apps/server/src/database/user.js";
import { createUploadService } from "../../../../apps/server/src/features/uploads/upload-service.js";
import { writeClaimedAsset } from "../../../../apps/server/src/storage/local-assets.js";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  return { ...fs, statSync: vi.fn(fs.statSync) };
});

const user: AuthenticatedUser = {
  id: "user-1",
  email: "user@example.test",
  accessToken: "token",
  userMetadata: {},
};

describe("upload service", () => {
  it("returns the local file route for an authorized asset", async () => {
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValue({
        data: { bucket: "project-assets", object_path: "clip.mp4" },
      }),
    };
    const service = createUploadService({
      createUserClient: () => ({ from: () => query }) as never,
      localStorageRoot: tmpdir(),
      localBaseUrl: "http://127.0.0.1:43161",
    });
    await expect(service.getAssetUrl(user, "known-video")).resolves.toBe(
      "http://127.0.0.1:43161/api/uploads/known-video/file",
    );
    expect(query.eq).toHaveBeenCalledWith("id", "known-video");
  });
  it("maps missing assets to 404 when deleting them", async () => {
    const transaction = vi.fn(async (mutate) =>
      mutate({ asset_objects: [], asset_references: [] }),
    );
    const service = createUploadService({
      createUserClient: () =>
        ({ database: { root: tmpdir(), transaction } }) as never,
    });
    await expect(service.deleteAsset(user, "missing")).rejects.toMatchObject({
      code: "asset_not_found",
      statusCode: 404,
    });
  });
  it("rejects SVG uploads over 10 MiB before parsing or accessing storage", async () => {
    const createUserClient = vi.fn();
    const service = createUploadService({ createUserClient });
    await expect(
      service.uploadFile(user, {
        bucket: "project-assets",
        fileName: "oversized.svg",
        fileBuffer: Buffer.alloc(10 * 1024 * 1024 + 1),
        mimeType: "image/svg+xml",
        workspaceId: "workspace-1",
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringContaining("exceeds maximum of 10485760 bytes"),
    });
    expect(createUserClient).not.toHaveBeenCalled();
  });
  it("requires a canvas to belong to the supplied project before upload", async () => {
    const upload = vi.fn();
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({
        data: { project_id: "project-other" },
        error: null,
      }),
    };
    const service = createUploadService({
      createUserClient: () =>
        ({
          from: () => query,
          storage: { from: () => ({ upload }) },
        }) as never,
    });

    await expect(
      service.uploadFile(user, {
        bucket: "project-assets",
        fileName: "image.png",
        fileBuffer: Buffer.from("png"),
        mimeType: "image/png",
        workspaceId: "workspace-1",
        projectId: "project-1",
        canvasId: "canvas-1",
      }),
    ).rejects.toMatchObject({ code: "upload_failed", statusCode: 400 });
    expect(upload).not.toHaveBeenCalled();
  });

  it("rejects an untrusted MIME type before touching storage", async () => {
    const upload = vi.fn();
    const service = createUploadService({
      createUserClient: () =>
        ({
          storage: { from: () => ({ upload }) },
        }) as never,
    });

    await expect(
      service.uploadFile(user, {
        bucket: "project-assets",
        fileName: "payload.txt",
        fileBuffer: Buffer.from("not an image"),
        mimeType: "text/plain",
        workspaceId: "workspace-1",
      }),
    ).rejects.toMatchObject({
      code: "upload_failed",
      statusCode: 400,
    });
    expect(upload).not.toHaveBeenCalled();
  });

  it("removes the object and metadata when signed URL creation fails", async () => {
    const remove = vi.fn().mockResolvedValue({ error: null });
    const deleteAsset = vi.fn().mockReturnThis();
    const client = {
      storage: {
        from: vi.fn(() => ({
          upload: vi.fn().mockResolvedValue({ error: null }),
          remove,
          createSignedUrl: vi.fn().mockResolvedValue({
            data: null,
            error: { message: "storage unavailable" },
          }),
        })),
      },
      from: vi.fn(() => ({
        insert: vi.fn().mockReturnThis(),
        select: vi.fn().mockReturnThis(),
        single: vi.fn().mockResolvedValue({
          data: {
            id: "asset-1",
            bucket: "project-assets",
            object_path: "workspace-1/1-image.png",
            mime_type: "image/png",
            byte_size: 68,
            workspace_id: "workspace-1",
            project_id: null,
            created_at: new Date().toISOString(),
          },
          error: null,
        }),
        delete: deleteAsset,
        eq: vi.fn().mockResolvedValue({ error: null }),
      })),
    };
    const service = createUploadService({
      createUserClient: () => client as never,
    });
    const png = Buffer.from(ONE_PIXEL_PNG, "base64");

    await expect(
      service.uploadFile(user, {
        bucket: "project-assets",
        fileName: "image.png",
        fileBuffer: png,
        mimeType: "image/png",
        workspaceId: "workspace-1",
      }),
    ).rejects.toMatchObject({ code: "upload_failed" });
    expect(remove).toHaveBeenCalledWith([expect.stringContaining("image.png")]);
    expect(deleteAsset).toHaveBeenCalled();
  });
});

it("rejects a registered asset when only its size changes inside the write lock", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-claimed-asset-"));
  const bucket = "project-assets";
  const objectPath = "video.mp4";
  const target = join(root, bucket, objectPath);
  const content = Buffer.from("original");
  const database = {
    storageRoot: root,
    sqlite: { prepare: () => ({ get: () => ({ registered: 1 }) }) },
    withWriteLock: async (write: () => void) => write(),
  } as unknown as FileDatabase;
  try {
    await mkdir(join(root, bucket));
    await writeFile(target, content);
    await expect(
      writeClaimedAsset(database, bucket, objectPath, content),
    ).resolves.toBe(content.length);
    const existing = await stat(target);
    vi.mocked(statSync).mockReturnValueOnce(
      Object.assign(existing, { size: existing.size + 1 }),
    );
    await expect(
      writeClaimedAsset(database, bucket, objectPath, content),
    ).rejects.toThrow("already registered with different content");
    expect(await readFile(target)).toEqual(content);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("binds file identity and range metadata to the opened descriptor across replacement", async () => {
  const root = await mkdtemp(join(tmpdir(), "zora-asset-identity-"));
  const bucket = "project-assets";
  const object_path = "video.mp4";
  const target = join(root, bucket, object_path);
  const query = {
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue({
      data: { bucket, object_path, mime_type: "video/mp4" },
    }),
  };
  const service = createUploadService({
    localStorageRoot: root,
    createUserClient: () => ({ from: () => query }) as never,
  });
  try {
    await mkdir(join(root, bucket));
    await writeFile(target, "first");
    const original = await service.openAssetFile(user, "video");
    try {
      await writeFile(`${target}.next`, "other");
      await rename(`${target}.next`, target);
      const replacement = await service.openAssetFile(user, "video");
      try {
        expect(replacement.version).not.toBe(original.version);
        expect(original.length).toBe(5);
        expect(String(await original.handle.readFile())).toBe("first");
        expect(String(await replacement.handle.readFile())).toBe("other");
      } finally {
        await replacement.handle.close();
      }
    } finally {
      await original.handle.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
