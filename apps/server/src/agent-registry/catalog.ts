import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type AgentCatalogItem, agentCatalogItemSchema } from "@zora/shared";
import { z } from "zod";
import { atomicWrite } from "../config/runtime-provider-config.js";
import { structuredLogger } from "../utils/structured-logger.js";
import { readCacheFile } from "./cache-file.js";
import { OFFLINE_AGENTS } from "./offline-snapshot.js";
import { REGISTRY_URL, fetchRegistryBytes } from "./remote.js";

const MAX_BYTES = 5 * 1024 * 1024;
const CACHE_TTL = 24 * 60 * 60 * 1000;
const rawRegistrySchema = z.object({
  version: z.string().min(1),
  agents: z.array(z.unknown()).max(5000),
});
const cacheSchema = z.object({
  fetchedAt: z.number().finite(),
  registry: rawRegistrySchema,
});
type Registry = z.infer<typeof rawRegistrySchema>;

function normalize(registry: Registry): AgentCatalogItem[] {
  const agents = registry.agents.flatMap((value) => {
    const parsed = agentCatalogItemSchema.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  });
  if (registry.agents.length > 0 && agents.length === 0)
    throw new Error("Registry contains no valid agents");
  const seen = new Set<string>(["codex"]);
  const result = [structuredClone(OFFLINE_AGENTS[0] as AgentCatalogItem)];
  for (const agent of agents) {
    if (agent.id === "codex-acp") continue;
    if (seen.has(agent.id)) throw new Error("Duplicate registry agent id");
    seen.add(agent.id);
    result.push(agent);
  }
  const antigravity = OFFLINE_AGENTS.find(({ id }) => id === "antigravity-acp");
  if (antigravity && !seen.has(antigravity.id))
    result.push(structuredClone(antigravity));
  return result;
}

export function createAgentCatalog(
  dataRoot: string,
  options: { fetcher?: typeof fetch; now?: () => number } = {},
) {
  const path = join(dataRoot, "agent-registry-cache.json");
  const now = options.now ?? Date.now;
  let pending: Promise<AgentCatalogItem[]> | undefined;
  let forced: Promise<AgentCatalogItem[]> | undefined;
  async function readCache() {
    const { data } = await readCacheFile(path, MAX_BYTES + 1024);
    const cache = cacheSchema.parse(JSON.parse(data.toString("utf8")));
    const agents = normalize(cache.registry);
    if (cache.fetchedAt > now() || now() - cache.fetchedAt >= CACHE_TTL)
      return undefined;
    return agents;
  }

  async function load(refresh: boolean): Promise<AgentCatalogItem[]> {
    let cached: AgentCatalogItem[] | undefined;
    try {
      cached = await readCache();
    } catch {
      /* cache miss or invalid cache */
    }
    if (cached && !refresh) return cached;
    try {
      const bytes = await fetchRegistryBytes(
        REGISTRY_URL,
        MAX_BYTES,
        options.fetcher,
      );
      const registry = rawRegistrySchema.parse(
        JSON.parse(bytes.toString("utf8")),
      );
      const agents = normalize(registry);
      try {
        await mkdir(dataRoot, { recursive: true, mode: 0o700 });
        await atomicWrite(
          path,
          JSON.stringify({ fetchedAt: now(), registry }),
          0o600,
        );
      } catch {
        structuredLogger.warn("agent_registry_cache_write_failed", {});
      }
      return agents;
    } catch {
      structuredLogger.warn("agent_registry_fetch_failed", {});
      return cached ?? structuredClone(OFFLINE_AGENTS as AgentCatalogItem[]);
    }
  }
  return {
    async getCatalog(refresh = false) {
      if (refresh) {
        if (!forced) {
          forced = (
            pending ? pending.then(() => load(true)) : load(true)
          ).finally(() => {
            forced = undefined;
          });
        }
        return structuredClone(await forced);
      }
      if (forced) return structuredClone(await forced);
      if (!pending)
        pending = load(false).finally(() => {
          pending = undefined;
        });
      return structuredClone(await pending);
    },
  };
}
