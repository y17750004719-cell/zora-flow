import { guardedProviderProbe } from "../features/jobs/safe-image-download.js";

export const REGISTRY_BASE =
  "https://cdn.agentclientprotocol.com/registry/v1/latest/";
export const REGISTRY_URL = `${REGISTRY_BASE}registry.json`;

export function registryAssetUrl(value: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.hostname !== "cdn.agentclientprotocol.com" ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.startsWith("/registry/v1/latest/") ||
    /%|\\\\/.test(url.pathname)
  )
    throw new Error("Untrusted registry URL");
  return url;
}

// Both the advertised length and the streamed body are bounded; redirects are
// rejected before a second request can leave the allowlisted origin.
export async function fetchRegistryBytes(
  url: string,
  maxBytes: number,
  fetcher: typeof fetch = guardedProviderProbe(REGISTRY_BASE, undefined),
): Promise<Buffer> {
  registryAssetUrl(url);
  const response = await fetcher(url, {
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok || response.redirected)
    throw new Error("Registry request failed");
  const length = response.headers.get("content-length");
  if (length && (!/^\d+$/.test(length) || Number(length) > maxBytes))
    throw new Error("Registry response too large");
  if (!response.body) throw new Error("Registry response is empty");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error("Registry response too large");
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size);
}
