import { lstat, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type AgentCatalogItem, agentEngineIdSchema } from "@zora/shared";
import { atomicWrite } from "../config/runtime-provider-config.js";
import { sanitizeSvg } from "../lib/svg-sanitizer.js";
import { structuredLogger } from "../utils/structured-logger.js";
import { readCacheFile } from "./cache-file.js";
import { fetchRegistryBytes, registryAssetUrl } from "./remote.js";

const MAX_BYTES = 256 * 1024;
const CACHE_TTL = 24 * 60 * 60 * 1000;

export function createAgentIcons(
  dataRoot: string,
  options: { fetcher?: typeof fetch; now?: () => number } = {},
) {
  const directory = join(dataRoot, "agent-registry-icons");
  const now = options.now ?? Date.now;
  async function ensureDirectory() {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const info = await lstat(directory);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error("Invalid icon cache directory");
  }
  return {
    async getIcon(
      id: string,
      catalog: readonly AgentCatalogItem[],
      refresh = false,
    ): Promise<Buffer | null> {
      if (!agentEngineIdSchema.safeParse(id).success) return null;
      const item = catalog.find((entry) => entry.id === id);
      if (!item?.icon) return null;
      try {
        registryAssetUrl(item.icon);
        await ensureDirectory();
        const path = join(directory, `${id}.svg`);
        if (!refresh) {
          try {
            const cached = await readCacheFile(path, MAX_BYTES);
            if (cached.mtimeMs <= now() && now() - cached.mtimeMs < CACHE_TTL) {
              const sanitized = sanitizeSvg(cached.data);
              if (sanitized.byteLength > MAX_BYTES)
                throw new Error("Sanitized icon too large");
              return sanitized;
            }
          } catch {
            /* untrusted or absent cache: fetch a fresh icon */
          }
        }
        const data = sanitizeSvg(
          await fetchRegistryBytes(item.icon, MAX_BYTES, options.fetcher),
        );
        if (data.byteLength > MAX_BYTES)
          throw new Error("Sanitized icon too large");
        await atomicWrite(path, data.toString("utf8"), 0o600);
        return data;
      } catch {
        structuredLogger.warn("agent_registry_icon_unavailable", {
          agentId: id,
        });
        return null;
      }
    },
  };
}
