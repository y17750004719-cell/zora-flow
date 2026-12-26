import { createHash } from "node:crypto";
import { open, rm } from "node:fs/promises";
import { guardedProviderProbe } from "../features/jobs/safe-image-download.js";

const MAX_BYTES = 256 * 1024 * 1024;
const GITHUB_REDIRECTS = new Set([
  "github.com",
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com",
  "github-releases.githubusercontent.com",
]);
type Open = (url: string) => Promise<Response>;

function checkedUrl(value: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash
  )
    throw new Error("Invalid distribution URL");
  return url;
}

async function openTrusted(initial: URL, fetchUrl: Open) {
  let current = initial;
  for (let hop = 0; hop < 5; hop++) {
    const response = await fetchUrl(current.href);
    if (response.status < 300 || response.status >= 400) return response;
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location) throw new Error("Invalid download redirect");
    const next = checkedUrl(new URL(location, current).href);
    const allowed =
      next.hostname === initial.hostname ||
      (initial.hostname === "github.com" &&
        GITHUB_REDIRECTS.has(next.hostname));
    if (!allowed) throw new Error("Untrusted download redirect");
    current = next;
  }
  throw new Error("Too many download redirects");
}

function defaultOpen(url: string) {
  return guardedProviderProbe(
    url,
    undefined,
    undefined,
    "manual",
  )(url, { signal: AbortSignal.timeout(120_000) });
}

export async function fetchSidecarChecksum(
  archive: string,
  open: Open = defaultOpen,
): Promise<string | undefined> {
  const url = checkedUrl(archive);
  url.pathname += ".sha256";
  const response = await openTrusted(url, open);
  if (response.status === 404 || response.status === 410) {
    await response.body?.cancel();
    return undefined;
  }
  if (!response.ok || !response.body || response.redirected)
    throw new Error("Checksum sidecar download failed");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 4096) throw new Error("Invalid checksum sidecar");
      chunks.push(value);
    }
    const text = Buffer.concat(chunks).toString("utf8").trim();
    const match = /^([a-f0-9]{64})(?:\s+\*?([^\s]+))?$/i.exec(text);
    const filename = decodeURIComponent(
      new URL(archive).pathname.split("/").at(-1) ?? "",
    );
    if (!match || (match[2] && match[2] !== filename))
      throw new Error("Invalid checksum sidecar");
    return match[1]?.toLowerCase();
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

// The initial URL must come directly from the verified Registry entry; each
// subsequent hop is constrained independently and receives DNS pinning.
export async function downloadDistribution(
  archive: string,
  destination: string,
  sha256?: string,
  options: { open?: Open; maxBytes?: number } = {},
): Promise<{ verified: boolean }> {
  const initial = checkedUrl(archive);
  const limit = Math.min(options.maxBytes ?? MAX_BYTES, MAX_BYTES);
  if (sha256 !== undefined && !/^[0-9a-f]{64}$/i.test(sha256))
    throw new Error("Invalid distribution checksum");
  if (!Number.isSafeInteger(limit) || limit <= 0)
    throw new Error("Invalid download limit");
  const response = await openTrusted(initial, options.open ?? defaultOpen);
  if (!response?.ok || !response.body || response.redirected)
    throw new Error("Distribution download failed");
  const length = response.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > limit)) {
    await response.body.cancel();
    throw new Error("Distribution too large");
  }
  const handle = await open(destination, "wx", 0o600);
  const reader = response.body.getReader();
  const digest = createHash("sha256");
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) throw new Error("Distribution too large");
      digest.update(value);
      let offset = 0;
      while (offset < value.byteLength) {
        const { bytesWritten } = await handle.write(
          value,
          offset,
          value.byteLength - offset,
        );
        if (!bytesWritten) throw new Error("Distribution write failed");
        offset += bytesWritten;
      }
    }
    if (!total) throw new Error("Empty distribution");
    const actual = digest.digest("hex");
    if (sha256 && actual !== sha256.toLowerCase())
      throw new Error("Distribution checksum mismatch");
    return { verified: Boolean(sha256) };
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    await handle.close();
    await rm(destination, { force: true });
    throw error;
  } finally {
    reader.releaseLock();
    await handle.close().catch(() => undefined);
  }
}
