import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { z } from "zod";
import { isWithinRoot } from "../../lib/path-within.js";

const manifestSchema = z.object({
  tag: z.string().regex(/^v\d+\.\d+\.\d+$/),
  commit: z.string().regex(/^[a-f0-9]{40}$/),
  files: z.record(
    z.string(),
    z.object({
      bytes: z.number().int().nonnegative(),
      sha256: z.string().regex(/^[a-f0-9]{64}$/),
    }),
  ),
});

const mimeTypes: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".wasm": "application/wasm",
  ".css": "text/css; charset=utf-8",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
};

export const bundleMimeType = (key: string) =>
  mimeTypes[extname(key)] ?? "application/octet-stream";

export async function resolveBundleFile(root: string, key: string) {
  if (
    key.split("/").some((part) => !part || part === "." || part === "..") ||
    key.includes("\\") ||
    Array.from(key).some((character) => character.charCodeAt(0) < 32)
  )
    return null;
  const candidate = resolve(root, key);
  if (!isWithinRoot(root, candidate)) return null;
  const actual = await realpath(candidate);
  return isWithinRoot(root, actual) ? actual : null;
}

export async function loadEditorBundle(
  integrationRoot: string,
  requiredFiles: string[],
) {
  const configuredDist = resolve(integrationRoot, "dist");
  let root: string;
  try {
    root = await realpath(configuredDist);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { reason: "missing_bundle" } as const;
    }
    throw error;
  }
  if (!isWithinRoot(await realpath(integrationRoot), root)) {
    throw new Error("Editor dist is outside the integration root");
  }

  const manifest = await readBundleManifest(integrationRoot);
  for (const key of requiredFiles) {
    if (!Object.hasOwn(manifest.files, key))
      throw new Error(`Missing bundle entry ${key}`);
  }
  for (const [key, expected] of Object.entries(manifest.files)) {
    const path = await resolveBundleFile(root, key);
    if (!path || !(await stat(path)).isFile())
      throw new Error(`Invalid bundle entry ${key}`);
    const content = await readFile(path);
    if (
      content.length !== expected.bytes ||
      createHash("sha256").update(content).digest("hex") !== expected.sha256
    ) {
      throw new Error(`Invalid checksum for ${key}`);
    }
  }
  return { root, manifest };
}

export function loadOpenPencilBundle(integrationRoot: string) {
  return loadEditorBundle(integrationRoot, [
    "index.html",
    "NotoSansSC-VF.ttf",
    "NotoSansSC-OFL.txt",
    "LICENSE",
  ]);
}

async function readBundleManifest(root: string) {
  return manifestSchema.parse(
    JSON.parse(await readFile(resolve(root, "version.json"), "utf8")),
  );
}

export async function readBundleMetadata(
  root: string,
  warn: (message: string, error?: unknown) => void,
) {
  const releaseSchema = z.object({
    releaseTag: z.string(),
    upstreamTag: z.string(),
    upstreamCommit: z.string(),
  });
  const [manifest, release] = await Promise.all([
    readBundleManifest(root).catch((error: unknown) => {
      warn("Could not read editor version manifest", error);
      return null;
    }),
    readFile(resolve(root, "release.json"), "utf8")
      .then((json) => releaseSchema.parse(JSON.parse(json)))
      .catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT")
          warn("Could not read editor release metadata", error);
        return null;
      }),
  ]);
  return {
    version: manifest?.tag ?? release?.upstreamTag ?? null,
    upstreamCommit: manifest?.commit ?? release?.upstreamCommit ?? null,
    releaseTag: release?.releaseTag ?? null,
  };
}
