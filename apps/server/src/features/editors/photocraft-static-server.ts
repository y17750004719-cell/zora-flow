import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import {
  type IncomingMessage,
  type ServerResponse,
  createServer,
} from "node:http";
import type { PhotoCraftStatusResponse } from "@zora/shared";
import {
  bundleMimeType,
  loadEditorBundle,
  resolveBundleFile,
} from "./open-pencil-bundle.js";

const bridgeRoute = "/_zora/photocraft-bridge.js";
const bridgeFile = new URL(
  "../../../../../integrations/photocraft/bridge/photocraft-bridge.js",
  import.meta.url,
);
export const photoCraftRequiredFiles = [
  "index.html",
  "host.js",
  "engine/photocraft_web.js",
  "engine/photocraft_web_bg.wasm",
  "fonts/NotoSansSC.ttf",
  "fonts/OFL.txt",
  "LICENSE-ATELIER",
  "LICENSE-APACHE",
  "LICENSE-MIT",
  "NOTICE",
  "ATTRIBUTION.md",
];

export function unavailablePhotoCraft(
  reason: PhotoCraftStatusResponse["reason"] = "server_unavailable",
): PhotoCraftStatusResponse {
  return {
    enabled: reason !== "disabled",
    available: false,
    version: null,
    upstreamCommit: null,
    url: null,
    origin: null,
    reason,
  };
}

export async function startPhotoCraftStaticServer(options: {
  root: string;
  port?: number | string | undefined;
  coi?: boolean;
  bridgePath?: string;
  warn: (message: string, error?: unknown) => void;
}) {
  function unavailable(reason: PhotoCraftStatusResponse["reason"]) {
    return { status: unavailablePhotoCraft(reason), close: async () => {} };
  }
  let port = 3003;
  if (options.port !== undefined) {
    const value = options.port;
    const parsed = Number(value);
    if (
      (typeof value === "number" || /^\d+$/.test(value)) &&
      Number.isInteger(parsed) &&
      parsed >= 0 &&
      parsed <= 65535
    )
      port = parsed;
    else
      options.warn(
        "ZORA_PHOTOCRAFT_PORT must be an integer between 0 and 65535. Using 3003.",
      );
  }

  let bundle: Awaited<ReturnType<typeof loadEditorBundle>>;
  try {
    bundle = await loadEditorBundle(options.root, photoCraftRequiredFiles);
  } catch (error) {
    options.warn("PhotoCraft bundle is invalid", error);
    return unavailable("invalid_manifest");
  }
  if (!bundle.root) {
    options.warn(
      "PhotoCraft bundle is missing. Install with pnpm photocraft:install.",
    );
    return unavailable(bundle.reason);
  }
  const { root, manifest } = bundle;
  let bridge: Buffer;
  let index: string;
  try {
    bridge = await readFile(options.bridgePath ?? bridgeFile);
    index = await readFile(`${root}/index.html`, "utf8");
    if (!bridge.length || !index.includes("</body>"))
      throw new Error("PhotoCraft bridge or HTML injection point is empty");
    index = index.replace(
      "</body>",
      `<script type="module" src="${bridgeRoute}"></script></body>`,
    );
  } catch (error) {
    options.warn("PhotoCraft bridge could not be injected", error);
    return unavailable("invalid_manifest");
  }

  async function serve(req: IncomingMessage, res: ServerResponse) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    // The engine and its offline fonts only load resources from this loopback origin.
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'",
    );
    if (options.coi) {
      res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
      res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    }
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    const raw = req.url?.split("?")[0];
    if (!raw?.startsWith("/")) {
      res.writeHead(400).end();
      return;
    }
    const key = raw === "/" ? "index.html" : decodeURIComponent(raw.slice(1));
    const body =
      raw === bridgeRoute ? bridge : key === "index.html" ? index : undefined;
    const expected = Object.hasOwn(manifest.files, key)
      ? manifest.files[key]
      : undefined;
    const path = !body && expected ? await resolveBundleFile(root, key) : null;
    if (!body && (!path || (await stat(path)).size !== expected?.bytes)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": bundleMimeType(key),
      "Content-Length": body ? Buffer.byteLength(body) : (expected?.bytes ?? 0),
      "Cache-Control": "no-store",
    });
    if (body || req.method === "HEAD") {
      res.end(req.method === "HEAD" ? undefined : body);
    } else if (path) {
      const stream = createReadStream(path);
      stream.once("error", (error) => res.destroy(error));
      res.once("close", () => stream.destroy());
      stream.pipe(res);
    }
  }
  const server = createServer((req, res) => {
    void serve(req, res).catch((error: NodeJS.ErrnoException) => {
      if (res.headersSent) res.destroy(error);
      else {
        const code =
          error instanceof URIError ? 400 : error.code === "ENOENT" ? 404 : 500;
        if (code === 500)
          options.warn("PhotoCraft static request failed", error);
        res.writeHead(code).end();
      }
    });
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    options.warn("PhotoCraft loopback server could not start", error);
    return unavailable("server_unavailable");
  }
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing PhotoCraft loopback address");
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    status: {
      enabled: true,
      available: true,
      version: manifest.tag,
      upstreamCommit: manifest.commit,
      url: `${origin}/`,
      origin,
    } satisfies PhotoCraftStatusResponse,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections?.();
      }),
  };
}
