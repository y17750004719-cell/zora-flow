import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it } from "vitest";
import { createLocalRequestAuthenticator } from "../../../apps/server/src/database/user.js";
import { SystemFontService } from "../../../apps/server/src/features/fonts/system-font-service.js";
import { registerSystemFontRoutes } from "../../../apps/server/src/http/system-fonts.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

describe("system font routes", () => {
  it("returns 401 when the request has no authenticated user", async () => {
    const app = Fastify();
    registerSystemFontRoutes(
      app,
      { authenticate: async () => null },
      new SystemFontService({}, []),
    );
    try {
      expect((await app.inject("/api/system-fonts")).statusCode).toBe(401);
      expect(
        (await app.inject("/api/system-fonts/0123456789abcdef0123/file"))
          .statusCode,
      ).toBe(401);
    } finally {
      await app.close();
    }
  });

  it("sets font media types from the stored font format", async () => {
    const formats = new Map([
      ["0123456789abcdef0123", "otf"],
      ["1123456789abcdef0123", "ttc"],
    ]);
    const fonts = {
      formatById: async (id: string, mode = "face") => {
        const format = formats.get(id) ?? "ttf";
        return format === "ttc" && mode !== "raw" ? "ttf" : format;
      },
      loadFaceBytesById: async () =>
        new Uint8Array([0, 1, 0, 0, ...new Array(8).fill(0)]),
    } as unknown as SystemFontService;
    const app = Fastify();
    registerSystemFontRoutes(app, createLocalRequestAuthenticator(), fonts);
    try {
      for (const [id, mode, contentType] of [
        ["0123456789abcdef0123", "face", "font/otf"],
        ["1123456789abcdef0123", "face", "font/ttf"],
        ["1123456789abcdef0123", "raw", "font/collection"],
        ["2123456789abcdef0123", "face", "font/ttf"],
      ]) {
        const response = await app.inject(
          `/api/system-fonts/${id}/file?mode=${mode}`,
        );
        expect(response.headers["content-type"]).toBe(contentType);
      }
    } finally {
      await app.close();
    }
  });

  it("requires auth and serves opaque catalog IDs with ETag support", async () => {
    const root = await mkdtemp(join(tmpdir(), "zora-font-http-"));
    roots.push(root);
    const font = await readFile(
      new URL(
        "../../../integrations/open-pencil/dist/NotoSansSC-VF.ttf",
        import.meta.url,
      ),
    );
    await writeFile(join(root, "font.ttf"), font);
    const app = Fastify();
    registerSystemFontRoutes(
      app,
      createLocalRequestAuthenticator(),
      new SystemFontService({}, [root]),
    );
    try {
      expect(
        (await app.inject("/api/system-fonts?cjkOnly=maybe")).statusCode,
      ).toBe(400);
      const listed = await app.inject(
        "/api/system-fonts?cjkOnly=false&limit=10",
      );
      expect(listed.statusCode).toBe(200);
      expect(listed.body).not.toContain(root);
      const face = listed
        .json()
        .families.flatMap(
          (family: { faces: { id: string }[] }) => family.faces,
        )[0];
      expect(face.id).toMatch(/^[a-f0-9]{20}$/);
      const file = await app.inject(`/api/system-fonts/${face.id}/file`);
      expect(file.statusCode).toBe(200);
      expect(file.headers["x-content-type-options"]).toBe("nosniff");
      expect(file.headers["content-type"]).toBe("font/ttf");
      const cached = await app.inject({
        url: `/api/system-fonts/${face.id}/file`,
        headers: { "if-none-match": file.headers.etag },
      });
      expect(cached.statusCode).toBe(304);
      expect(
        (await app.inject("/api/system-fonts/not-an-id/file")).statusCode,
      ).toBe(400);
    } finally {
      await app.close();
    }
  });
});
