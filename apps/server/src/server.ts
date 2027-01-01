import { closeSqlite } from "./database/sqlite-connection.js";
import { MediaPersistenceService } from "./features/uploads/media-persistence-service.js";

import { buildApp } from "./app.js";
import { loadServerEnv } from "./config/env.js";
import { createRuntimeProviderConfigStore } from "./config/runtime-provider-config.js";
import { createLocalRequestAuthenticator } from "./database/user.js";
import { createAgentRunMetadataService } from "./features/agent-runs/agent-run-service.js";
import { createViewerService } from "./features/bootstrap/ensure-user-foundation.js";
import { startCleanupJobs } from "./features/cleanup/scheduled-cleanup.js";
import { createDesignAppManager } from "./features/editors/design-app-manager.js";
import { SystemFontService } from "./features/fonts/system-font-service.js";
import { createLocalClient } from "./local-client.js";
import {
  installOutboundProxyDispatcher,
  setRuntimeGlobalOutboundProxy,
} from "./net/outbound-proxy.js";
import { structuredLogger } from "./utils/structured-logger.js";

const initialEnv = loadServerEnv();
const providerSettingsStore = createRuntimeProviderConfigStore(
  initialEnv.dataRoot,
);
await providerSettingsStore.initialize(initialEnv.providerConnections);
setRuntimeGlobalOutboundProxy(
  providerSettingsStore.getGlobalOutboundProxy(),
  initialEnv.port,
);
installOutboundProxyDispatcher();
const env = loadServerEnv({
  providerConnections: providerSettingsStore.getActiveConnections(),
});
const adminClient = createLocalClient(env);
const agentRunMetadataService = createAgentRunMetadataService({
  getAdminClient: () => adminClient,
});
const systemFonts = new SystemFontService();
const designAppManager = createDesignAppManager({
  client: adminClient,
  getGlobalProxy: () => providerSettingsStore.getGlobalOutboundProxy(),
  warn: (message, error) => structuredLogger.warn(message, { error }),
  systemFonts,
});
const app = buildApp({
  agentRunMetadataService,
  env,
  providerSettingsStore,
  designAppManager,
  systemFonts,
});

const host = process.env.HOST ?? "127.0.0.1";

try {
  await designAppManager.initialize();
  const user = await createLocalRequestAuthenticator().authenticate({
    headers: {},
  });
  if (!user) throw new Error("Local user unavailable");
  await createViewerService({
    getAdminClient: () => createLocalClient(env),
    skillsRoot: env.skillsRoot,
  }).ensureViewer(user);

  await new MediaPersistenceService(
    `http://localhost:${env.port}`,
  ).synchronizeAll(adminClient.database);

  if (env.authMode === "local") {
    const recovered = await agentRunMetadataService.recoverInterruptedRuns();
    if (recovered > 0)
      structuredLogger.warn("agent_runs_interrupted_after_restart", {
        recovered,
      });
  }

  const stopCleanup = startCleanupJobs(adminClient);
  app.addHook("onClose", stopCleanup);
  app.addHook("onClose", async () => closeSqlite(env.dataRoot));
  const shutdown = async () => {
    await app.close();
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
  await app.listen({
    host,
    port: env.port,
  });

  structuredLogger.info("server_listening", {
    host,
    port: env.port,
  });
} catch (error) {
  app.log.error(error);
  await app.close();
  process.exitCode = 1;
}
