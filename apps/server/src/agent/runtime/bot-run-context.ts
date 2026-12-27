import { assetExists } from "../../features/bot/bot-anchor-service.js";
import { buildBotContextBlock } from "../../features/bot/bot-context-builder.js";
import { migrateLegacyMemory } from "../../features/bot/bot-legacy-migration.js";
import { loadImageScope } from "../tools/image-catalog.js";
import type { RuntimeBaseOptions, RuntimeRunRecord } from "./base-types.js";

export async function buildRunBotContext(
  options: RuntimeBaseOptions,
  run: RuntimeRunRecord,
): Promise<string | undefined> {
  const storage = options.botService;
  if (!storage) return undefined;
  if (
    !run.canvasId ||
    !run.sessionId ||
    !run.userId ||
    !run.accessToken ||
    !options.createUserClient
  )
    return (await buildBotContextBlock(storage)).text;
  const client = options.createUserClient(run.accessToken);
  const scope = await loadImageScope(client, {
    canvas_id: run.canvasId,
    session_id: run.sessionId,
    user_id: run.userId,
  });
  const persistence = await options.agentPersistenceService?.getPersistence();
  if (persistence)
    await migrateLegacyMemory(storage, run.canvasId, persistence.store);
  return (
    await buildBotContextBlock(storage, {
      canvasId: run.canvasId,
      isAnchorAccessible: (anchor) =>
        assetExists(client, scope.workspaceId, anchor.assetRef),
    })
  ).text;
}
