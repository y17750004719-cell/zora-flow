// Adapted from stablyai/orca (src/main/rate-limits/providers/usage-retry-after.ts @ d79403de), MIT License, Copyright (c) 2026 Lovecast Inc.
export function parseUsageRetryAfterMs(
  value: string | null,
  now = Date.now(),
): number | null {
  if (!value?.trim()) return null;
  const trimmed = value.trim();
  const seconds = /^\d+(?:\.\d+)?$/.test(trimmed)
    ? Number(trimmed)
    : Number.NaN;
  const delay = Number.isFinite(seconds)
    ? seconds * 1000
    : Date.parse(trimmed) - now;
  return Number.isFinite(delay) && delay > 0
    ? Math.min(delay, 24 * 60 * 60 * 1000)
    : null;
}

export async function readBoundedText(
  response: Response,
  limit: number,
): Promise<string> {
  if (!response.body) throw new Error("Missing response body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error("Response too large");
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
