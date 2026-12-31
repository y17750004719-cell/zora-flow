import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { startPhotoCraftStaticServer } from "../../../apps/server/src/features/editors/photocraft-static-server.js";

it("injects the relay on a separate loopback origin and degrades when it is missing", async () => {
  const root = await mkdtemp(join(tmpdir(), "photocraft-static-"));
  const inputs = {
    "index.html": "<html><body>editor</body></html>",
    "host.js": "export {};",
    "engine/photocraft_web.js": "export {};",
    "engine/photocraft_web_bg.wasm": "wasm",
    "fonts/NotoSansSC.ttf": "font",
    "fonts/OFL.txt": "license",
    "LICENSE-ATELIER": "license",
    "LICENSE-APACHE": "license",
    "LICENSE-MIT": "license",
    NOTICE: "notice",
    "ATTRIBUTION.md": "attribution",
  };
  const bridgePath = join(root, "bridge.js");
  const warn = vi.fn();
  try {
    for (const [key, value] of Object.entries(inputs)) {
      const path = join(root, "dist", key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, value);
    }
    await writeFile(
      join(root, "version.json"),
      JSON.stringify({
        tag: "v0.20.2",
        commit: "a".repeat(40),
        files: Object.fromEntries(
          Object.entries(inputs).map(([key, value]) => [
            key,
            {
              bytes: Buffer.byteLength(value),
              sha256: createHash("sha256").update(value).digest("hex"),
            },
          ]),
        ),
      }),
    );
    const serviceWithoutBridge = await startPhotoCraftStaticServer({
      root,
      port: "0.0",
      bridgePath,
      warn,
    });
    expect(serviceWithoutBridge.status.available).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("integer"));
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("bridge"),
      expect.any(Error),
    );

    await writeFile(bridgePath, "export {};");
    const service = await startPhotoCraftStaticServer({
      root,
      port: "0",
      bridgePath,
      warn,
    });
    try {
      expect(service.status.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      const origin = service.status.origin;
      const relay = `${origin}/_zora/photocraft-bridge.js`;
      expect(await (await fetch(`${origin}/`)).text()).toContain(
        "/_zora/photocraft-bridge.js",
      );
      expect(
        (await fetch(relay, { method: "HEAD" })).headers.get("content-type"),
      ).toContain("javascript");
      expect((await fetch(relay, { method: "POST" })).status).toBe(405);
      expect((await fetch(`${origin}/%2e%2e%2fversion.json`)).status).toBe(404);
    } finally {
      await service.close();
    }
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
