import { constants } from "node:fs";
import { open } from "node:fs/promises";

// Bound reads even if another process grows the file after stat.
export async function readCacheFile(
  path: string,
  maxBytes: number,
): Promise<{ data: Buffer; mtimeMs: number }> {
  const handle = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > maxBytes)
      throw new Error("Invalid cache file");
    const buffer = Buffer.allocUnsafe(maxBytes + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(
        buffer,
        offset,
        buffer.length - offset,
        offset,
      );
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > maxBytes) throw new Error("Cache file too large");
    return { data: buffer.subarray(0, offset), mtimeMs: info.mtimeMs };
  } finally {
    await handle.close();
  }
}
