import multipart from "@fastify/multipart";
import websocket from "@fastify/websocket";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { createAgentCatalog } from "./agent-registry/catalog.js";
import { createAgentDetector } from "./agent-registry/detector.js";
import { createAgentIcons } from "./agent-registry/icons.js";
import {
  createAgentInstaller,
  platformKey,
} from "./agent-registry/installer.js";
import { AccountActivity } from "./agent/accounts/account-activity.js";
import {
  cleanupStaleStagingDirectories,
  getManagedAccountDirectory,
  resolveAccountEnv,
} from "./agent/accounts/account-dirs.js";
import { createAccountStatusReader } from "./agent/accounts/account-status.js";
import { resolveClaudeRuntimeEnv } from "./agent/accounts/claude-auth.js";
import { logoutManagedCodex } from "./agent/accounts/codex-login.js";
import { readCodexAccountIdentity } from "./agent/accounts/codex-status.js";
import { createLoginManager } from "./agent/accounts/login-manager.js";
import { createStagedAccountLoginOpener } from "./agent/accounts/staged-account-login.js";
import { createUsageCredentialStore } from "./agent/accounts/usage-providers/credential-store.js";
import { createUsageRegistry } from "./agent/accounts/usage-providers/registry.js";
import { createMediaTaskAdapterFactory } from "./agent/media-task-adapter.js";
import { PendingQuestionRegistry } from "./agent/pending-question-registry.js";
import { createAcpAuthService } from "./agent/runners/acp/auth.js";
import { createAcpRun } from "./agent/runners/acp/index.js";
import { createSafeWorkspaces } from "./agent/runners/acp/safe-workspaces.js";
import { createCodexRunner } from "./agent/runners/codex/index.js";
import { resolveCodexBinary } from "./agent/runners/codex/probe.js";
import { buildSanitizedCodexEnv } from "./agent/runners/codex/sandbox.js";
import { clearVisionSupportCache } from "./agent/visual-critic.js";
import { BotStorageService } from "./features/bot/bot-storage-service.js";
import type { DesignAppManager } from "./features/editors/design-app-manager.js";
import { createPhotoCraftDocumentService } from "./features/editors/photocraft-document-service.js";
import { createPhotoCraftFillService } from "./features/editors/photocraft-fill-service.js";
import { unavailablePhotoCraft } from "./features/editors/photocraft-static-server.js";
import { SystemFontService } from "./features/fonts/system-font-service.js";
import { readImageToolAsset } from "./features/jobs/image-erase.js";
import { createSkillService } from "./features/skills/skill-service.js";
import { registerAgentCenterRoutes } from "./http/agent-center.js";
import { registerAgentRunnerRoutes } from "./http/agent-runners.js";
import { registerBotTidyUpRoutes } from "./http/bot-tidy-up-routes.js";
import { registerBotRoutes } from "./http/bot.js";
import { registerDesignAppsRoutes } from "./http/design-apps.js";
import { registerMidjourneyRoutes } from "./http/midjourney.js";
import {
  registerPhotoCraftFillRoutes,
  registerPhotoCraftRoutes,
} from "./http/photocraft.js";
import { registerProviderAccountRoutes } from "./http/provider-accounts.js";
import { registerCanvasMcpServer } from "./mcp/canvas-mcp-server.js";
import { McpRunBridgeRegistry } from "./mcp/mcp-run-bridge.js";
import { resolveConnectionFetch } from "./net/outbound-proxy.js";

import {
  registerProviderAddonExecutors,
  registerProviderAddonRoutes,
} from "./addons/registry.js";
import type { ZoraAgentFactory } from "./agent/deep-agent.js";
import {
  type AgentPersistenceService,
  createAgentPersistenceService,
} from "./agent/persistence/index.js";
import { ActiveProcessRegistry } from "./agent/process-registry.js";
import type { ExternalAgentRunner } from "./agent/runners/types.js";
import { createAgentRunService } from "./agent/runtime.js";
import { LOCAL_WORKSPACE_ID } from "./config/constants.js";
import { type ServerEnv, loadServerEnv } from "./config/env.js";
import {
  type RuntimeAgentRunnerConfigStore,
  createRuntimeAgentRunnerConfigStore,
} from "./config/runtime-agent-runner-config.js";
import type { RuntimeProviderConfigStore } from "./config/runtime-provider-config.js";
import {
  type AuthenticatedUser,
  type RequestAuthenticator,
  createLocalRequestAuthenticator,
} from "./database/user.js";
import {
  type AgentRunMetadataService,
  createAgentRunMetadataService,
} from "./features/agent-runs/agent-run-service.js";
import {
  type ViewerService,
  createViewerService,
} from "./features/bootstrap/ensure-user-foundation.js";
import { createWorkflowCanvasService } from "./features/canvas/workflow-canvas-service.js";
import { ownsWorkflowImage } from "./features/canvas/workflow-image-source.js";
import {
  type ChatService,
  createChatService,
} from "./features/chat/chat-service.js";
import {
  type ThreadService,
  createThreadService,
} from "./features/chat/thread-service.js";
import { createOpenPencilDocumentService } from "./features/editors/open-pencil-document-service.js";
import { unavailableOpenPencil } from "./features/editors/open-pencil-static-server.js";
import {
  type JobService,
  createJobService,
} from "./features/jobs/job-service.js";
import { createProjectFolderService } from "./features/projects/project-folder-service.js";
import {
  type ProjectService,
  createProjectService,
} from "./features/projects/project-service.js";
import {
  type SettingsService,
  createSettingsService,
} from "./features/settings/settings-service.js";
import { createMediaDatabase } from "./features/uploads/media-persistence-service.js";
import {
  type UploadService,
  createUploadService,
} from "./features/uploads/upload-service.js";
import { WebImageProxyRegistry } from "./features/web-images/proxy-token-registry.js";
import { WebImagePersistService } from "./features/web-images/web-image-persist-service.js";
import { WebImageProxyService } from "./features/web-images/web-image-proxy-service.js";
import { registerAllProviders } from "./generation/providers/register-all.js";
import { clearProviders } from "./generation/providers/registry.js";
import { registerAddonRoutes } from "./http/addons.js";
import { registerAdminCleanupRoutes } from "./http/admin-cleanup.js";
import { registerChatRoutes } from "./http/chat.js";
import { registerGenerateRoutes } from "./http/generate.js";
import { registerHealthRoutes } from "./http/health.js";
import { registerImageModelRoutes } from "./http/image-models.js";
import { registerJobRoutes } from "./http/jobs.js";
import { registerLayerDecompositionRoutes } from "./http/layer-decomposition.js";
import { registerLayerFrameRoutes } from "./http/layer-frames.js";
import { registerModelRoutes } from "./http/models.js";
import { registerOpenPencilRoutes } from "./http/open-pencil.js";
import { registerProjectFolderRoutes } from "./http/project-folders.js";
import { registerProjectRoutes } from "./http/projects.js";
import { registerProviderSettingsRoutes } from "./http/provider-settings.js";
import { registerRunRoutes } from "./http/runs.js";
import { registerSettingsRoutes } from "./http/settings.js";
import { registerMarketplaceRoutes } from "./http/skills-marketplace.js";
import { registerSkillRoutes } from "./http/skills.js";
import { registerSystemFontRoutes } from "./http/system-fonts.js";
import { registerTextGenerateRoutes } from "./http/text-generate.js";
import { registerTrashRoutes } from "./http/trash.js";
import { registerUploadRoutes } from "./http/uploads.js";
import { registerVideoModelRoutes } from "./http/video-models.js";
import { registerViewerRoutes } from "./http/viewer.js";
import { registerWebImageRoutes } from "./http/web-images.js";
import { registerWorkflowCanvasRoutes } from "./http/workflow-canvases.js";
import { createLocalClient } from "./local-client.js";
import { createLocalClientFactory } from "./local-client.js";
import { ConnectionManager } from "./ws/connection-manager.js";
import { CanvasEventBuffer } from "./ws/event-buffer.js";
import { registerWsRoute } from "./ws/handler.js";

export type BuildAppOptions = {
  designAppManager?: DesignAppManager;
  photoCraftStatus?: ReturnType<typeof unavailablePhotoCraft>;
  openPencilStatus?: ReturnType<typeof unavailableOpenPencil>;
  processRegistry?: ActiveProcessRegistry;
  runnerConfigStore?: RuntimeAgentRunnerConfigStore;
  externalRunners?: readonly ExternalAgentRunner[];
  agentFactory?: ZoraAgentFactory;
  agentModel?: BaseLanguageModel | string;
  agentPersistenceService?: AgentPersistenceService;
  agentRunMetadataService?: AgentRunMetadataService;
  auth?: RequestAuthenticator;
  chatService?: ChatService;
  connectionManager?: ConnectionManager;
  env?: Partial<ServerEnv>;
  jobService?: JobService;
  uploadService?: UploadService;
  mockEventDelayMs?: number;
  projectService?: ProjectService;
  settingsService?: SettingsService;
  providerSettingsStore?: RuntimeProviderConfigStore;
  threadService?: ThreadService;
  viewerService?: ViewerService;
  systemFonts?: SystemFontService;
};

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const env = loadServerEnv(options.env);
  if (options.providerSettingsStore)
    env.providerConnections =
      options.providerSettingsStore.getActiveConnections();
  const localMode = env.authMode === "local";
  const systemFonts = options.systemFonts ?? new SystemFontService();

  // Register generation providers (shared with worker.ts)
  registerAllProviders(env);

  const pendingQuestions = new PendingQuestionRegistry();
  const app = Fastify({
    logger: { level: "info" },
  });
  void app.register(multipart, {
    limits: { fileSize: 10 * 1024 * 1024 },
  });
  void app.register(async (instance) => {
    await instance.register(websocket);
    await registerWsRoute(instance, {
      agentRuns,
      pendingQuestions,
      resolveAgentEngine: agentRuns.resolveEngine,
      agentRunMetadataService,
      auth,
      chatService,
      connectionManager,
      eventBuffer,
      settingsService,
      threadService,
      viewerService,
    });
  });
  const auth = options.auth ?? createLocalRequestAuthenticator();
  const webImageProxyRegistry = new WebImageProxyRegistry();
  const webImageProxyService = new WebImageProxyService(webImageProxyRegistry);
  const createUserClient = createLocalClientFactory(env);
  const botService = new BotStorageService(env.dataRoot);
  let adminClient: ReturnType<typeof createLocalClient> | undefined;
  const getAdminClient = () => {
    adminClient ??= createLocalClient(env);
    return adminClient;
  };
  const viewerService =
    options.viewerService ??
    createViewerService({
      getAdminClient,
      skillsRoot: env.skillsRoot,
    });
  const projectService =
    options.projectService ??
    createProjectService({
      createUserClient,
      defaultModel: env.agentModel,
      viewerService,
      ...(localMode
        ? {
            localStorageRoot: env.localStorageRoot,
            localBaseUrl: `http://localhost:${env.port}`,
          }
        : {}),
    });
  const threadService =
    options.threadService ?? createThreadService({ createUserClient });
  const agentRunMetadataService =
    options.agentRunMetadataService ??
    createAgentRunMetadataService({ getAdminClient });
  const chatService =
    options.chatService ??
    createChatService({
      createUserClient,
      webImageProxyRegistry,
      getSessionStats: (sessionId) =>
        agentRunMetadataService.getSessionStats(sessionId),
      threadService,
    });
  const agentPersistenceService =
    options.agentPersistenceService ?? createAgentPersistenceService(env);
  const settingsService =
    options.settingsService ??
    createSettingsService({
      createUserClient,
      // loadServerEnv has already applied ZORA_AGENT_MODEL, provider
      // availability, and the configured fallback in one deterministic
      // order. Re-resolving from provider list here could select its first
      // model instead of the explicit default.
      defaultModel: env.agentModel,
    });
  const uploadService =
    options.uploadService ??
    createUploadService({
      createUserClient,
      ...(localMode
        ? {
            localStorageRoot: env.localStorageRoot,
            localBaseUrl: `http://localhost:${env.port}`,
          }
        : {}),
    });
  const jobService =
    options.jobService ??
    createJobService({ createUserClient, getAdminClient });

  const connectionManager =
    options.connectionManager ?? new ConnectionManager();
  const eventBuffer = new CanvasEventBuffer();
  const runnerConfigStore =
    options.runnerConfigStore ??
    createRuntimeAgentRunnerConfigStore(env.dataRoot);
  const accountActivity = new AccountActivity();
  const loginProcesses = new ActiveProcessRegistry();
  const statuses = createAccountStatusReader({
    dataRoot: env.dataRoot,
    codexIdentity: (home) =>
      readCodexAccountIdentity(
        env.dataRoot,
        runnerConfigStore.getState().runners.codex,
        home,
      ),
  });
  const loginManager = createLoginManager(
    createStagedAccountLoginOpener({
      dataRoot: env.dataRoot,
      store: runnerConfigStore,
      activity: accountActivity,
      statuses,
      processes: loginProcesses,
    }),
  );
  app.addHook("onReady", async () => {
    await runnerConfigStore.initialize();
    await cleanupStaleStagingDirectories(env.dataRoot);
  });
  const cleanupTimer = setInterval(() => eventBuffer.cleanup(), 5 * 60 * 1000);
  app.addHook("onClose", async () => {
    pendingQuestions.dispose();
    clearInterval(cleanupTimer);
    agentRuns.dispose();
    await agentRuns.closeRunners();
    await loginManager.close();
    await loginProcesses.terminateAll();
    await cleanupStaleStagingDirectories(env.dataRoot);
  });
  registerTrashRoutes(app, { auth, getAdminClient });
  const webImagePersistService = new WebImagePersistService(
    webImageProxyService,
    uploadService,
    LOCAL_WORKSPACE_ID,
  );
  const mcpRunBridge = new McpRunBridgeRegistry();
  const externalRunners = options.externalRunners ?? [
    createCodexRunner(env.dataRoot),
  ];
  const codexRunner = externalRunners.find((runner) => runner.id === "codex");
  const catalog = createAgentCatalog(env.dataRoot);
  const detector = createAgentDetector(env.dataRoot);
  const detectInstalled = async () => {
    const config = runnerConfigStore.getState();
    if (config.agents.codex?.explicitlyDisabled) return;
    const path = await resolveCodexBinary(config.runners.codex).catch(
      () => null,
    );
    runnerConfigStore.setCodexDetected(Boolean(path));
  };
  const installer = createAgentInstaller(env.dataRoot, {
    getCatalog: () => catalog.getCatalog(),
    store: runnerConfigStore,
  });
  const resolveAcpLaunch = async (id: string) => {
    const state = runnerConfigStore.getState();
    const config = state.agents[id];
    if (!config?.enabled) throw new Error("Agent is disabled");
    const item = (await catalog.getCatalog()).find((entry) => entry.id === id);
    if (!item) throw new Error("Agent is absent from the registry");
    const detected = (await detector.detect([item], state.agents, true))[0];
    const source =
      detected?.sources.find((entry) => entry.source === "managed") ??
      detected?.sources.find((entry) => entry.source === "system");
    if (!source?.executablePath)
      throw new Error("Agent executable unavailable");
    return {
      command: source.executablePath,
      args:
        source.source === "managed"
          ? (config.managedInstall?.args ?? [])
          : (item.distribution.binary?.[platformKey()]?.args ??
            item.distribution.npx?.args ??
            (id === "opencode" || id === "antigravity-acp" ? ["acp"] : [])),
    };
  };
  const acpAuth = createAcpAuthService(
    resolveAcpLaunch,
    loginProcesses,
    async (id, accountId) => {
      const provider =
        id === "claude-acp"
          ? "claude"
          : id === "antigravity-acp"
            ? "antigravity"
            : id;
      const account = (
        runnerConfigStore.getState().agents[provider] ??
        runnerConfigStore.getState().agents[id]
      )?.accounts.find((entry) => entry.id === accountId);
      if (!account) throw new Error("Account not found");
      const home =
        account.kind === "managed"
          ? await getManagedAccountDirectory(env.dataRoot, provider, accountId)
          : undefined;
      return provider === "claude"
        ? resolveClaudeRuntimeEnv(buildSanitizedCodexEnv(), home)
        : resolveAccountEnv(buildSanitizedCodexEnv(), provider, home);
    },
  );
  app.addHook("onClose", async () => acpAuth.dispose());
  registerAgentCenterRoutes(app, {
    auth,
    store: runnerConfigStore,
    catalog,
    detector,
    installer,
    icons: createAgentIcons(env.dataRoot),
    acpAuth,
  });
  registerAgentRunnerRoutes(app, {
    auth,
    store: runnerConfigStore,
    runners: externalRunners,
    detectInstalled,
    dataRoot: env.dataRoot,
  });
  const secrets = createUsageCredentialStore(env.dataRoot);
  const usage = createUsageRegistry({
    store: runnerConfigStore,
    secrets,
    deepseekConnectionKey: () =>
      options.providerSettingsStore
        ?.getConnections()
        .find((entry) => entry.connectionId === "deepseek-official")?.apiKey,
  });
  registerProviderAccountRoutes(app, {
    auth,
    dataRoot: env.dataRoot,
    store: runnerConfigStore,
    activity: accountActivity,
    statuses,
    login: loginManager,
    secrets,
    usage,
    logoutCodex: (accountId) =>
      logoutManagedCodex(
        env.dataRoot,
        runnerConfigStore.getState().runners.codex,
        accountId,
        loginProcesses,
      ),
    invalidateCodexProbe: () => codexRunner?.invalidateAccountProbe?.(),
  });
  const mediaDatabase = createMediaDatabase(env);
  const openPencilDocuments = createOpenPencilDocumentService(
    mediaDatabase,
    env.openPencilRoot,
    (error, message) => app.log.warn({ err: error }, message),
  );
  const agentRuns = createAgentRunService({
    openPencilDocuments,
    systemFonts,
    onDesignDocumentUpdated(canvasId, event, sync) {
      connectionManager.pushToCanvas(canvasId, event);
      connectionManager.pushToCanvas(canvasId, sync);
    },
    botService,
    pendingQuestions,
    mcpRunBridge,
    runnerConfigStore,
    accountActivity,
    accountStatuses: statuses,
    ...(options.processRegistry
      ? { processRegistry: options.processRegistry }
      : {}),
    chatService,
    threadService,
    externalRunners,
    createDynamicRunner: (id) => {
      const agent = runnerConfigStore.getState().agents[id];
      if (!agent?.enabled || id === "builtin" || id === "codex")
        return undefined;
      const workspaces = createSafeWorkspaces();
      return {
        id,
        revision: JSON.stringify([
          agent.enabled,
          agent.binaryPath,
          agent.managedInstall,
          agent.permissionMode,
          agent.workspaceDir,
        ]),
        dispose: () => workspaces.dispose(),
        run: createAcpRun(
          id,
          () => resolveAcpLaunch(id),
          workspaces,
          env.dataRoot,
        ),
      };
    },
    webImageProxyRegistry,
    webImagePersistService,
    agentPersistenceService,
    ...(options.agentFactory ? { agentFactory: options.agentFactory } : {}),
    agentRunMetadataService,
    createMediaTasks: createMediaTaskAdapterFactory({
      jobService,
      createUserClient,
      uploadService,
      onCanvasSync(canvasId, runId) {
        connectionManager.pushToCanvas(canvasId, {
          type: "canvas.sync",
          runId,
          timestamp: new Date().toISOString(),
        });
      },
    }),
    createUserClient,
    ...(options.agentModel ? { model: options.agentModel } : {}),
    ...(options.mockEventDelayMs === undefined
      ? {}
      : { eventDelayMs: options.mockEventDelayMs }),
    env,
    viewerService,
  });

  app.addHook("onRequest", async (request, reply) => {
    if (request.routeOptions.url === "/api/mcp/canvas") return;
    const corsResult = evaluateCors(request, env.webOrigin);

    if (!corsResult.allowed) {
      return reply.code(403).send({
        message: "Origin not allowed",
      });
    }

    if (corsResult.allowOrigin) {
      reply.header("access-control-allow-origin", corsResult.allowOrigin);
      reply.header("vary", "Origin");
    }

    if (corsResult.isBrowserRequest) {
      reply.header(
        "access-control-allow-methods",
        "GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS",
      );
      reply.header(
        "access-control-allow-headers",
        resolveAllowedHeaders(
          request.headers["access-control-request-headers"],
        ),
      );
    }

    if (corsResult.isPreflight) {
      return reply.code(204).send();
    }
  });
  void registerHealthRoutes(app, env);
  registerSystemFontRoutes(app, auth, systemFonts);
  const manager = options.designAppManager;
  if (manager) {
    registerDesignAppsRoutes(app, {
      manager,
      auth,
      viewerService,
      settingsService,
    });
    app.addHook("onClose", () => manager.close());
  }
  const photoCraftDocuments = createPhotoCraftDocumentService(
    mediaDatabase,
    (error, message) => app.log.warn({ err: error }, message),
    env.photoCraftRoot,
  );
  registerPhotoCraftRoutes(
    app,
    manager
      ? () => manager.status("photocraft")
      : (options.photoCraftStatus ?? unavailablePhotoCraft()),
    auth,
    photoCraftDocuments,
  );
  const photoCraftFill = createPhotoCraftFillService({
    env,
    jobs: jobService,
    viewer: viewerService,
  });
  registerPhotoCraftFillRoutes(app, auth, photoCraftFill);
  const cleanupPhotoCraftFill = () =>
    photoCraftFill.cleanup().catch((error: unknown) => {
      app.log.warn({ err: error }, "PhotoCraft 填充临时文件清理失败");
    });
  app.addHook("onReady", cleanupPhotoCraftFill);
  const photoCraftCleanupTimer = setInterval(
    () => void cleanupPhotoCraftFill(),
    15 * 60_000,
  );
  photoCraftCleanupTimer.unref();
  app.addHook("onClose", async () => clearInterval(photoCraftCleanupTimer));
  registerOpenPencilRoutes(
    app,
    manager
      ? () => manager.status("open-pencil")
      : (options.openPencilStatus ?? unavailableOpenPencil()),
    {
      auth,
      documents: openPencilDocuments,
      projects: projectService,
      photoCraftDocuments,
      defaultModel: env.agentModel,
    },
  );
  void registerAdminCleanupRoutes(app, {
    auth,
    getAdminClient,
    ...(env.adminCleanupToken ? { adminToken: env.adminCleanupToken } : {}),
    ...(localMode ? { localStorageRoot: env.localStorageRoot } : {}),
  });
  if (options.providerSettingsStore) {
    const store = options.providerSettingsStore;
    const onChange = () => {
      env.providerConnections = store.getActiveConnections();
      clearVisionSupportCache();
      clearProviders();
      registerAllProviders(env);
    };
    registerProviderAddonRoutes(app, {
      connectionFetch: (
        connection: import("./config/env.js").ProviderConnection,
      ) => resolveConnectionFetch(connection.proxy),
      auth,
      store,
      getAdminClient,
      jobService,
      workspaceId: LOCAL_WORKSPACE_ID,
      ownsWorkflowImage,
      readImageToolInput: (user: AuthenticatedUser, assetId: string) =>
        readImageToolAsset(createUserClient(user.accessToken), env, assetId, {
          workspaceId: LOCAL_WORKSPACE_ID,
          userId: user.id,
        }),
      getImageActions: async (user: AuthenticatedUser) =>
        (await settingsService.getWorkspaceSettings(user, LOCAL_WORKSPACE_ID))
          .imageActions,
    });
    registerProviderAddonExecutors();
    void registerAddonRoutes(app, { auth, store, onChange });
    void registerProviderSettingsRoutes(app, {
      localPort: env.port,
      auth,
      store,
      onChange,
    });
  }
  registerCanvasMcpServer(app, mcpRunBridge);
  void registerRunRoutes(app, agentRuns, {
    pendingQuestions,
    resolveAgentEngine: agentRuns.resolveEngine,
    agentRunMetadataService,
    auth,
    settingsService,
    threadService,
    viewerService,
  });
  void registerViewerRoutes(app, {
    auth,
    createUserClient,
    viewerService,
  });
  registerProjectFolderRoutes(
    app,
    auth,
    createProjectFolderService(mediaDatabase, env.agentModel),
  );
  void registerProjectRoutes(app, {
    auth,
    projectService,
  });
  const workflowCanvasService = createWorkflowCanvasService({
    createUserClient,
  });
  void registerWorkflowCanvasRoutes(app, {
    auth,
    workflowCanvasService,
  });
  registerBotRoutes(app, {
    auth,
    agentPersistenceService,
    storage: botService,
    createUserClient,
    viewerService,
    settingsService,
  });
  registerBotTidyUpRoutes(app, {
    auth,
    storage: botService,
    env,
    createUserClient,
    viewerService,
    settingsService,
  });
  void registerSettingsRoutes(app, {
    auth,
    settingsService,
    viewerService,
  });
  void registerModelRoutes(app, env, { auth, settingsService, viewerService });
  void registerImageModelRoutes(app);
  void registerVideoModelRoutes(app);
  void registerChatRoutes(app, {
    auth,
    chatService,
  });
  void registerUploadRoutes(app, {
    auth,
    uploadService,
    viewerService,
    ...(localMode ? { localStorageRoot: env.localStorageRoot } : {}),
  });
  registerWebImageRoutes(app, {
    auth,
    service: webImageProxyService,
    persistService: webImagePersistService,
    chatService,
  });
  void registerGenerateRoutes(app, {
    auth,
    uploadService,
    viewerService,
    ...(jobService ? { jobService } : {}),
  });
  registerTextGenerateRoutes(app, {
    auth,
    env,
    createUserClient,
    viewerService,
    settingsService,
  });
  void registerLayerFrameRoutes(app, {
    auth,
    viewerService,
    env,
    createUserClient,
  });
  if (jobService) {
    if (options.providerSettingsStore)
      registerMidjourneyRoutes(app, {
        auth,
        env,
        store: options.providerSettingsStore,
        canvasService: workflowCanvasService,
        viewerService,
        jobService,
        createUserClient,
      });
    void registerLayerDecompositionRoutes(app, {
      auth,
      jobService,
      viewerService,
      env,
      createUserClient,
      canvasService: workflowCanvasService,
      settingsService,
    });
    void registerJobRoutes(app, {
      auth,
      jobService,
      viewerService,
      erase: {
        env,
        createUserClient,
        canvasService: workflowCanvasService,
        settingsService,
      },
    });
  }
  const skillService = createSkillService({ createUserClient, viewerService });
  void registerSkillRoutes(app, { auth, skillService });
  void registerMarketplaceRoutes(app, { auth, skillService });

  return app;
}

type CorsResult = {
  allowed: boolean;
  allowOrigin: string | null;
  isBrowserRequest: boolean;
  isPreflight: boolean;
};

function evaluateCors(request: FastifyRequest, webOrigin: string): CorsResult {
  const origin = request.headers.origin;
  const isPreflight =
    request.method === "OPTIONS" &&
    typeof request.headers["access-control-request-method"] === "string";

  if (!origin) {
    return {
      allowed: true,
      allowOrigin: null,
      isBrowserRequest: false,
      isPreflight,
    };
  }

  if (origin === webOrigin || loopbackOriginMatches(origin, webOrigin)) {
    return {
      allowed: true,
      allowOrigin: origin,
      isBrowserRequest: true,
      isPreflight,
    };
  }

  if (origin === "null" && isLoopbackHost(request.headers.host)) {
    return {
      allowed: true,
      allowOrigin: origin,
      isBrowserRequest: true,
      isPreflight,
    };
  }

  return {
    allowed: false,
    allowOrigin: null,
    isBrowserRequest: true,
    isPreflight,
  };
}

function loopbackOriginMatches(origin: string, configured: string) {
  try {
    const candidate = new URL(origin);
    const expected = new URL(configured);
    const loopback = new Set(["localhost", "127.0.0.1", "[::1]"]);
    return (
      origin === candidate.origin &&
      ["http:", "https:"].includes(candidate.protocol) &&
      candidate.protocol === expected.protocol &&
      candidate.port === expected.port &&
      loopback.has(candidate.hostname) &&
      loopback.has(expected.hostname)
    );
  } catch {
    return false;
  }
}

function resolveAllowedHeaders(requestHeaders: string | undefined) {
  return requestHeaders?.trim() || "Content-Type";
}

function isLoopbackHost(host: string | undefined) {
  if (!host) {
    return false;
  }

  if (host.startsWith("[")) {
    return host.startsWith("[::1]");
  }

  const [hostname] = host.split(":");
  return (
    hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1"
  );
}
