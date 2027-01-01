import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import {
  type IncomingMessage,
  type ServerResponse,
  createServer,
} from "node:http";
import type { OpenPencilStatusResponse } from "@zora/shared";
import type { SystemFontService } from "../fonts/system-font-service.js";

const localFontsBridge = `(()=>{const native=window.queryLocalFonts;let catalogPromise;const files=new Map;window.queryLocalFonts=async options=>{try{catalogPromise??=fetch('/_zora/fonts/catalog').then(r=>{if(!r.ok)throw Error('local fonts unavailable');return r.json()}).catch(e=>{catalogPromise=undefined;throw e});const data=(await catalogPromise).map(f=>({...f,postscriptName:f.postscriptName||f.family}));const names=options?.postscriptNames;return data.filter(f=>!names||names.includes(f.postscriptName)).map(f=>({...f,blob:()=>{if(!files.has(f.id))files.set(f.id,fetch('/_zora/fonts/file?id='+encodeURIComponent(f.id)).then(r=>{if(!r.ok)throw Error('local font unavailable');return r.blob()}).catch(e=>{files.delete(f.id);throw e}));return files.get(f.id)}}))}catch{return native?native(options):[]}}})();`;
import {
  bundleMimeType,
  loadOpenPencilBundle,
  resolveBundleFile,
} from "./open-pencil-bundle.js";

const darkThemeRoute = "/_zora/themes/dark.css";
const embedThemeRoute = "/_zora/themes/embed.css";
const draftTemplateRoute = "/_zora/templates/blank.fig";
const draftTemplate = new URL(
  "../../../../../integrations/open-pencil/templates/blank-v0.19.0.fig",
  import.meta.url,
);
const darkThemeFile = new URL(
  "../../../../../integrations/open-pencil/themes/zora-dark.css",
  import.meta.url,
);

// Replace the upstream PWA worker so cached HTML cannot bypass theme injection.
const cleanupWorker = `self.addEventListener("install", () => {
  self.skipWaiting();
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
      .then(() => self.registration.unregister()),
  );
});
`;

export function unavailableOpenPencil(
  reason: OpenPencilStatusResponse["reason"] = "server_unavailable",
): OpenPencilStatusResponse {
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

export async function startOpenPencilStaticServer(options: {
  root: string;
  port: number;
  coi: boolean;
  warn: (message: string, error?: unknown) => void;
  darkThemePath?: string;
  embedThemePath?: string;
  systemFonts?: SystemFontService;
}) {
  function unavailable(reason: OpenPencilStatusResponse["reason"]) {
    return { status: unavailableOpenPencil(reason), close: async () => {} };
  }

  let bundle: Awaited<ReturnType<typeof loadOpenPencilBundle>>;
  try {
    bundle = await loadOpenPencilBundle(options.root);
  } catch (error) {
    options.warn("OpenPencil bundle is invalid", error);
    return unavailable("invalid_manifest");
  }
  if (!bundle.root) {
    options.warn("OpenPencil bundle is missing");
    return unavailable(bundle.reason);
  }
  const { root, manifest } = bundle;
  const themes = {
    [darkThemeRoute]: options.darkThemePath ?? darkThemeFile,
    [embedThemeRoute]:
      options.embedThemePath ?? new URL("zora-embed.css", darkThemeFile),
  };

  async function readTheme(route: keyof typeof themes) {
    try {
      return await readFile(themes[route]);
    } catch (error) {
      options.warn(
        `OpenPencil could not read zora-${route === darkThemeRoute ? "dark" : "embed"}.css`,
        error,
      );
    }
  }

  async function serve(request: IncomingMessage, response: ServerResponse) {
    response.setHeader("X-Content-Type-Options", "nosniff");
    if (options.coi) {
      response.setHeader("Cross-Origin-Opener-Policy", "same-origin");
      response.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
      response.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    const raw = request.url?.split("?")[0];
    if (!raw?.startsWith("/")) {
      response.writeHead(400).end();
      return;
    }
    if (raw === "/_zora/local-fonts-bridge.js" && options.systemFonts) {
      if (request.headers["sec-fetch-site"] === "cross-site") {
        response.writeHead(403).end();
        return;
      }
      response
        .writeHead(200, {
          "Content-Type": "application/javascript; charset=utf-8",
          "Content-Length": Buffer.byteLength(localFontsBridge),
          "Cache-Control": "no-store",
          "Cross-Origin-Resource-Policy": "same-origin",
        })
        .end(request.method === "HEAD" ? undefined : localFontsBridge);
      return;
    }
    if (raw === "/_zora/fonts/catalog" && options.systemFonts) {
      if (request.headers["sec-fetch-site"] === "cross-site") {
        response.writeHead(403).end();
        return;
      }
      const catalog = await options.systemFonts.listFamilies({
        cjkOnly: false,
        limit: 2000,
      });
      const faces = catalog.families.flatMap((family) =>
        family.faces.map((face) => ({
          id: face.id,
          family: face.family,
          fullName: `${face.family} ${face.style}`.trim(),
          style: face.style,
          postscriptName: face.postscriptName,
        })),
      );
      const body = JSON.stringify(faces);
      response
        .writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Length": Buffer.byteLength(body),
          "Cache-Control": "private, max-age=60",
          "Cross-Origin-Resource-Policy": "same-origin",
        })
        .end(request.method === "HEAD" ? undefined : body);
      return;
    }
    if (raw === "/_zora/fonts/file" && options.systemFonts) {
      if (request.headers["sec-fetch-site"] === "cross-site") {
        response.writeHead(403).end();
        return;
      }
      const id =
        new URL(request.url ?? "/", "http://127.0.0.1").searchParams.get(
          "id",
        ) ?? "";
      const format = /^[a-f0-9]{20}$/.test(id)
        ? await options.systemFonts.formatById(id)
        : null;
      const bytes = format
        ? await options.systemFonts.loadFaceBytesById(id)
        : null;
      if (!bytes || !format) {
        response
          .writeHead(404, { "Cross-Origin-Resource-Policy": "same-origin" })
          .end();
        return;
      }
      response
        .writeHead(200, {
          "Content-Type": `font/${format}`,
          "Content-Length": bytes.byteLength,
          "Cache-Control": "private, max-age=3600",
          "Cross-Origin-Resource-Policy": "same-origin",
          "X-Content-Type-Options": "nosniff",
        })
        .end(request.method === "HEAD" ? undefined : Buffer.from(bytes));
      return;
    }
    if (raw === "/sw.js") {
      response
        .writeHead(200, {
          "Content-Type": "application/javascript; charset=utf-8",
          "Content-Length": Buffer.byteLength(cleanupWorker),
          "Cache-Control": "no-store",
          "Service-Worker-Allowed": "/",
        })
        .end(request.method === "HEAD" ? undefined : cleanupWorker);
      return;
    }
    if (raw === draftTemplateRoute) {
      const bytes = await readFile(draftTemplate);
      response
        .writeHead(200, {
          "Content-Type": "application/octet-stream",
          "Content-Length": bytes.byteLength,
          "Cache-Control": "no-cache",
          "Access-Control-Allow-Origin": "*",
        })
        .end(request.method === "HEAD" ? undefined : bytes);
      return;
    }
    if (raw === darkThemeRoute || raw === embedThemeRoute) {
      const css = await readTheme(raw);
      if (!css) {
        response.writeHead(404).end();
        return;
      }
      response
        .writeHead(200, {
          "Content-Type": "text/css; charset=utf-8",
          "Content-Length": css.byteLength,
          "Cache-Control": "no-cache",
        })
        .end(request.method === "HEAD" ? undefined : css);
      return;
    }
    const key = raw === "/" ? "index.html" : decodeURIComponent(raw.slice(1));
    if (!Object.hasOwn(manifest.files, key)) {
      response.writeHead(404).end();
      return;
    }
    const path = await resolveBundleFile(root, key);
    if (!path) {
      response.writeHead(404).end();
      return;
    }
    const file = await stat(path);
    if (!file.isFile() || file.size !== manifest.files[key]?.bytes) {
      response.writeHead(404).end();
      return;
    }
    const searchParams = new URLSearchParams(request.url?.slice(raw.length));
    if (key === "index.html") {
      const embed = searchParams.get("zoraEmbed") === "1";
      const mode = searchParams.get("zoraMode");
      const links = [];
      if (
        (embed || searchParams.get("zoraTheme") === "1") &&
        (await readTheme(darkThemeRoute))
      )
        links.push(darkThemeRoute);
      if (embed && (await readTheme(embedThemeRoute)))
        links.push(embedThemeRoute);
      const script =
        embed && (mode === "dark" || mode === "light")
          ? `<script>localStorage.setItem("open-pencil:theme","${mode}")</script>`
          : "";
      const fontBridge =
        embed && options.systemFonts
          ? '<script src="/_zora/local-fonts-bridge.js"></script>'
          : "";
      if (links.length || script || fontBridge) {
        const html = await readFile(path, "utf8");
        if (html.includes("<head>") && html.includes("</head>")) {
          const styles = links
            .map((route) => `<link rel="stylesheet" href="${route}">`)
            .filter((link) => !html.includes(link))
            .join("");
          const body = html
            .replace("<head>", `<head>${script}${fontBridge}`)
            .replace("</head>", `${styles}</head>`);
          response
            .writeHead(200, {
              "Content-Type": bundleMimeType(key),
              "Content-Length": Buffer.byteLength(body),
              "Cache-Control": "no-store",
            })
            .end(request.method === "HEAD" ? undefined : body);
          return;
        }
        options.warn(
          "OpenPencil index.html is missing <head> or </head> for requested theme/embed styles",
        );
      }
    }
    response.writeHead(200, {
      "Content-Type": bundleMimeType(key),
      "Content-Length": file.size,
      "Cache-Control":
        key === "index.html"
          ? "no-store"
          : /^assets\/.*-[A-Za-z0-9_-]{8}\.[^.]+$/.test(key)
            ? "public, max-age=31536000, immutable"
            : key.endsWith(".ttf")
              ? "public, max-age=86400"
              : "no-cache",
    });
    if (request.method === "HEAD") {
      response.end();
      return;
    }
    const stream = createReadStream(path);
    stream.once("error", (error) => response.destroy(error));
    response.once("close", () => stream.destroy());
    stream.pipe(response);
  }

  const server = createServer((request, response) => {
    void serve(request, response).catch((error: unknown) => {
      const code = (error as NodeJS.ErrnoException).code;
      if (response.headersSent) {
        response.destroy();
      } else {
        response
          .writeHead(
            error instanceof URIError ? 400 : code === "ENOENT" ? 404 : 500,
          )
          .end();
      }
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(options.port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
  } catch (error) {
    options.warn("OpenPencil loopback server could not start", error);
    return unavailable("server_unavailable");
  }
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing loopback address");
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    status: {
      enabled: true,
      available: true,
      version: manifest.tag,
      upstreamCommit: manifest.commit,
      url: `${origin}/`,
      origin,
    } satisfies OpenPencilStatusResponse,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections?.();
      }),
  };
}
