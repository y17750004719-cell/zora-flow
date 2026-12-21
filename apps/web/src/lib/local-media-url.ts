import { getServerBaseUrl } from "./env";

export function webImageProxyUrl(
  proxyToken: string,
  variant: "thumb" | "full" = "thumb",
) {
  return `${getServerBaseUrl()}/api/web-images/proxy?token=${encodeURIComponent(proxyToken)}&variant=${variant}`;
}

export function localMediaUrl(url: string, assetId?: string): string {
  if (assetId)
    return `${getServerBaseUrl()}/api/uploads/${encodeURIComponent(assetId)}/file`;
  try {
    const path = new URL(url).pathname.match(
      /^\/storage\/v1\/object\/(?:sign|public)\/(.+)$/,
    )?.[1];
    if (path) return `${getServerBaseUrl()}/api/local-files/${path}`;
  } catch {
    // Relative and inline URLs already work without remote Storage.
  }
  return url;
}

export function assetPreviewUrl(assetId: string, size: 256 | 768 | 2048) {
  return `${getServerBaseUrl()}/api/uploads/${encodeURIComponent(assetId)}/preview?size=${size}`;
}

export function assetDownloadUrl(assetId: string) {
  return `${localMediaUrl("", assetId)}?download=1`;
}
