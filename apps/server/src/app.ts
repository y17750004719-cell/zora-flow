import multipart from "@fastify/multipart";
import websocket from "@fastify/websocket";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { createMediaTaskAdapterFactory } from "./agent/media-task-adapter.js";
import { clearVisionSupportCache } from "./agent/visual-critic.js";
import { readImageToolAsset } from "./features/jobs/image-erase.js";
import { createSkillService } from "./features/skills/skill-service.js";
import { registerMidjourneyRoutes } from "./http/midjourney.js";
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
import { createAgentRunService } from "./agent/runtime.js";
import { LOCAL_WORKSPACE_ID } from "./config/constants.js";
import { type ServerEnv, loadServerEnv } from "./config/env.js";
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
import {
  type JobService,
  createJobService,
} from "./features/jobs/job-service.js";
import {
  type ProjectService,
  createProjectService,
} from "./features/projects/project-service.js";
import {
  type SettingsService,
  createSettingsService,
} from "./features/settings/settings-service.js";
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
import { registerProjectRoutes } from "./http/projects.js";
import { registerProviderSettingsRoutes } from "./http/provider-settings.js";
import { registerRunRoutes } from "./http/runs.js";
import { registerSettingsRoutes } from "./http/settings.js";
import { registerMarketplaceRoutes } from "./http/skills-marketplace.js";
import { registerSkillRoutes } from "./http/skills.js";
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
};

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const env = loadServerEnv(options.env);
  if (options.providerSettingsStore)
    env.providerConnections =
      options.providerSettingsStore.getActiveConnections();
  const localMode = env.authMode === "local";

  // Register generation providers (shared with worker.ts)
  registerAllProviders(env);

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
  const cleanupTimer = setInterval(() => eventBuffer.cleanup(), 5 * 60 * 1000);
  app.addHook("onClose", async () => {
    clearInterval(cleanupTimer);
    agentRuns.dispose();
  });
  registerTrashRoutes(app, { auth, getAdminClient });
  const webImagePersistService = new WebImagePersistService(
    webImageProxyService,
    uploadService,
    LOCAL_WORKSPACE_ID,
  );
  const agentRuns = createAgentRunService({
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
  void registerRunRoutes(app, agentRuns, {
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
