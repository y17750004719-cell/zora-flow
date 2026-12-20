import { providerPlugin } from "@zora/addon-zhenzhen/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSkillService } from "../../../apps/server/src/features/skills/skill-service.js";
import { GoogleImageProvider } from "../../../apps/server/src/generation/providers/google-image.js";
import { OpenAIImageProvider } from "../../../apps/server/src/generation/providers/openai-image.js";
import {
  clearProviders,
  registerImageProvider,
  registerVideoProvider,
} from "../../../apps/server/src/generation/providers/registry.js";
import { createFastifyFixture } from "../helpers/fastify-fixture.js";
import { mockDbChain } from "../helpers/mock-db.js";

import { registerChatRoutes } from "../../../apps/server/src/http/chat.js";

import { registerGenerateRoutes } from "../../../apps/server/src/http/generate.js";
import { registerJobRoutes } from "../../../apps/server/src/http/jobs.js";

import { registerProjectRoutes } from "../../../apps/server/src/http/projects.js";
import { registerSettingsRoutes } from "../../../apps/server/src/http/settings.js";
import { registerMarketplaceRoutes } from "../../../apps/server/src/http/skills-marketplace.js";
import { registerSkillRoutes } from "../../../apps/server/src/http/skills.js";
import { registerUploadRoutes } from "../../../apps/server/src/http/uploads.js";
import { registerViewerRoutes } from "../../../apps/server/src/http/viewer.js";

const fastify = createFastifyFixture();
const user = {
  accessToken: "access-token",
  email: "maker@example.com",
  id: "00000000-0000-0000-0000-000000000002",
};
const viewer = {
  membership: {
    role: "owner",
    userId: user.id,
    workspaceId: "00000000-0000-0000-0000-000000000003",
  },
  profile: {
    avatarUrl: null,
    displayName: "Maker",
    email: "maker@example.com",
    id: user.id,
  },
  workspace: {
    id: "00000000-0000-0000-0000-000000000003",
    name: "Maker",
    ownerUserId: user.id,
    type: "personal",
  },
};
const iso = "2026-10-18T00:00:00.000Z";

afterEach(async () => {
  vi.restoreAllMocks();
  clearProviders();
  await fastify.close();
});

const TEST_IMAGE_MODEL = "gpt-image-2.6-flare";

function registerTestImageProvider() {
  registerImageProvider(
    new OpenAIImageProvider("test-key", undefined, {
      name: "openai/test",
      models: [
        {
          id: TEST_IMAGE_MODEL,
          model: TEST_IMAGE_MODEL,
          displayName: "GPT Image 2.6 Flare",
          description: "Test image model",
        },
      ],
    }),
  );
}

function auth(value: unknown = user) {
  return { authenticate: vi.fn(async () => value) } as never;
}

function viewerService() {
  return { ensureViewer: vi.fn(async () => viewer) } as never;
}

function app() {
  const instance = fastify.open();
  return instance;
}

function chain(result: Record<string, unknown> = { data: null, error: null }) {
  const query = mockDbChain([
    "select",
    "order",
    "eq",
    "is",
    "insert",
    "update",
    "upsert",
    "maybeSingle",
    "single",
  ]);
  query.maybeSingle = vi.fn(async () => result);
  query.single = vi.fn(async () => result);
  return query;
}

function clientFor(
  result: Record<string, unknown> = { data: [], error: null },
) {
  const query = chain(result);
  return {
    from: vi.fn(() => query),
    operation: vi.fn(async () => result),
  } as never;
}

const session = { id: "session-1", title: "Canvas chat", updatedAt: iso };
const message = {
  content: "hello",
  createdAt: iso,
  id: "message-1",
  role: "user",
};
const project = {
  createdAt: iso,
  description: null,
  id: "project-1",
  name: "Project",
  primaryCanvas: { id: "canvas-1", isPrimary: true, name: "Main" },
  slug: "project",
  updatedAt: iso,
  workspace: viewer.workspace,
};
const job = {
  attempt_count: 0,
  canceled_at: null,
  canvas_id: null,
  completed_at: null,
  created_at: iso,
  created_by: user.id,
  error_code: null,
  error_message: null,
  failed_at: null,
  id: "00000000-0000-0000-0000-000000000001",
  job_type: "image_generation",
  max_attempts: 3,
  payload: { prompt: "sunrise" },
  project_id: null,
  queue_name: "generation",
  result: null,
  session_id: null,
  started_at: null,
  status: "queued",
  thread_id: null,
  updated_at: iso,
  workspace_id: viewer.workspace.id,
};

const skillRow = {
  author: "Maker",
  category: "custom",
  created_at: iso,
  created_by: user.id,
  description: "A skill",
  icon_name: null,
  id: "skill-1",
  is_featured: false,
  license: null,
  metadata: {},
  name: "Skill",
  package_name: null,
  slug: "skill",
  source: "user",
  source_url: null,
  skill_content: "Do work",
  updated_at: iso,
  version: "1.0.0",
};

describe("remaining HTTP routes", () => {
  it("serves settings and viewer flows", async () => {
    const instance = app();

    await registerSettingsRoutes(instance, {
      auth: auth(),
      settingsService: {
        getWorkspaceSettings: vi.fn(async () => ({ defaultModel: "model-a" })),
        updateWorkspaceSettings: vi.fn(async () => ({
          defaultModel: "model-b",
        })),
      } as never,
      viewerService: viewerService(),
    });

    const client = clientFor({
      data: {
        avatar_url: null,
        display_name: "New name",
        email: user.email,
        id: user.id,
      },
      error: null,
    });
    await registerViewerRoutes(instance, {
      auth: auth(),
      createUserClient: () => client,
      viewerService: viewerService(),
    });

    expect(
      (await instance.inject({ method: "GET", url: "/api/workspace/settings" }))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await instance.inject({
          method: "PUT",
          url: "/api/workspace/settings",
          payload: { defaultModel: "model-b" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await instance.inject({
          method: "PUT",
          url: "/api/workspace/settings",
          payload: { agentAvatar: { type: "cat", color: "not-hex" } },
        })
      ).statusCode,
    ).toBe(400);

    expect(
      (await instance.inject({ method: "GET", url: "/api/viewer" })).statusCode,
    ).toBe(200);
    expect(
      (
        await instance.inject({
          method: "PATCH",
          url: "/api/viewer/profile",
          payload: { displayName: "New name" },
        })
      ).statusCode,
    ).toBe(200);
  });

  it("serves project, chat, and job flows", async () => {
    const instance = app();
    const projectService = {
      archiveProject: vi.fn(async () => undefined),
      createProject: vi.fn(async () => project),
      getProject: vi.fn(async () => ({
        brand_kit_id: null,
        created_at: iso,
        description: null,
        id: "project-1",
        name: "Project",
        slug: "project",
        updated_at: iso,
        workspace_id: viewer.workspace.id,
      })),
      listProjects: vi.fn(async () => [project]),
      updateProject: vi.fn(async () => undefined),
    };
    await registerProjectRoutes(instance, {
      auth: auth(),
      projectService: projectService as never,
    });
    const chatService = {
      createMessage: vi.fn(async () => message),
      createSession: vi.fn(async () => session),
      deleteSession: vi.fn(async () => undefined),
      listMessages: vi.fn(async () => [message]),
      listSessions: vi.fn(async () => [session]),
      updateSessionTitle: vi.fn(async () => undefined),
    };
    await registerChatRoutes(instance, {
      auth: auth(),
      chatService: chatService as never,
    });
    const jobService = {
      cancelJob: vi.fn(async () => job),
      createJob: vi.fn(async () => job),
      getJob: vi.fn(async () => job),
      listJobs: vi.fn(async () => [job]),
    };
    registerTestImageProvider();
    await registerJobRoutes(instance, {
      auth: auth(),
      jobService: jobService as never,
      viewerService: viewerService(),
    });

    expect(
      (await instance.inject({ method: "GET", url: "/api/projects" }))
        .statusCode,
    ).toBe(200);
    expect(
      (await instance.inject({ method: "GET", url: "/api/projects/project-1" }))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await instance.inject({
          method: "POST",
          url: "/api/projects",
          payload: { name: "Project" },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await instance.inject({
          method: "PATCH",
          url: "/api/projects/project-1",
          payload: { name: "Updated" },
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await instance.inject({
          method: "DELETE",
          url: "/api/projects/project-1",
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (
        await instance.inject({
          method: "GET",
          url: "/api/canvases/canvas-1/sessions",
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await instance.inject({
          method: "POST",
          url: "/api/canvases/canvas-1/sessions",
          payload: { title: "New" },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (
        await instance.inject({
          method: "PATCH",
          url: "/api/sessions/session-1",
          payload: { title: "Renamed" },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await instance.inject({
          method: "DELETE",
          url: "/api/sessions/session-1",
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await instance.inject({
          method: "GET",
          url: "/api/sessions/session-1/messages",
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await instance.inject({
          method: "POST",
          url: "/api/sessions/session-1/messages",
          payload: { content: "hello", role: "user" },
        })
      ).statusCode,
    ).toBe(201);
    const workflowReference = `data:image/png;base64,${"a".repeat(1_400_000)}`;
    const imageJobResponse = await instance.inject({
      method: "POST",
      url: "/api/jobs/image-generation",
      payload: {
        prompt: "sunrise",
        model: TEST_IMAGE_MODEL,
        resolution: "1k",
        output_format: "webp",
        background: "opaque",
        complexity: "low",
        input_images: [workflowReference],
        node_id: "workflow-node-1",
        idempotency_key: "workflow-run-1",
      },
    });
    expect(imageJobResponse.statusCode).toBe(201);
    expect(jobService.createJob).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        idempotencyKey: "workflow-run-1",
        jobType: "image_generation",
        payload: expect.objectContaining({
          resolution: "1k",
          output_format: "webp",
          input_images: [workflowReference],
          node_id: "workflow-node-1",
          background: "opaque",
          complexity: "low",
        }),
      }),
    );
    registerVideoProvider({
      name: "test-video",
      models: [
        {
          id: "test-video",
          displayName: "Video",
          description: "Fixture video",
        },
      ],
      generate: vi.fn(),
    });
    const invalidImageJobResponse = await instance.inject({
      method: "POST",
      url: "/api/jobs/image-generation",
      payload: { prompt: "sunrise", frame_count: 8 },
    });
    expect(invalidImageJobResponse.statusCode).toBe(400);
    expect(
      (
        await instance.inject({
          method: "POST",
          url: "/api/jobs/video-generation",
          payload: { prompt: "sunrise" },
        })
      ).statusCode,
    ).toBe(201);
    expect(
      (await instance.inject({ method: "GET", url: "/api/jobs/job-1" }))
        .statusCode,
    ).toBe(200);
    expect(
      (await instance.inject({ method: "GET", url: "/api/jobs" })).statusCode,
    ).toBe(200);
    expect(
      (await instance.inject({ method: "POST", url: "/api/jobs/job-1/cancel" }))
        .statusCode,
    ).toBe(200);
  });

  it("validates scoped image options before creating a job", async () => {
    const instance = app();
    const jobService = { createJob: vi.fn(async () => job) };
    registerTestImageProvider();
    await registerJobRoutes(instance, {
      auth: auth(),
      jobService: jobService as never,
      viewerService: viewerService(),
    });
    for (const provider_options of [
      { openai: [] },
      { openai: { outputCompression: 101 } },
      { openai: { unknownOption: true } },
      { unknownProvider: {} },
    ]) {
      const response = await instance.inject({
        method: "POST",
        url: "/api/jobs/image-generation",
        payload: {
          prompt: "sunrise",
          model: TEST_IMAGE_MODEL,
          output_format: "webp",
          provider_options,
        },
      });
      expect(response.statusCode).toBe(400);
    }
    expect(jobService.createJob).not.toHaveBeenCalled();

    const unsupportedRatio = await instance.inject({
      method: "POST",
      url: "/api/jobs/image-generation",
      payload: {
        prompt: "sunrise",
        model: TEST_IMAGE_MODEL,
        aspect_ratio: "invalid",
      },
    });
    expect(unsupportedRatio.statusCode).toBe(400);
    expect(unsupportedRatio.json().message).toContain("宽高比");
    expect(jobService.createJob).not.toHaveBeenCalled();

    const response = await instance.inject({
      method: "POST",
      url: "/api/jobs/image-generation",
      payload: {
        prompt: "sunrise",
        model: TEST_IMAGE_MODEL,
        output_format: "webp",
        background: "transparent",
        output_compression: 80,
      },
    });
    expect(response.statusCode).toBe(201);
    expect(jobService.createJob).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        payload: expect.objectContaining({
          output_format: "webp",
          background: "transparent",
          output_compression: 80,
        }),
      }),
    );
  });

  it("persists Nano Banana 2.1 Gemini defaults and explicit options in image jobs", async () => {
    const instance = app();
    const model = "relay/gemini:gemini-nano-banana-2.1";
    const jobService = {
      createJob: vi.fn(async (_user: unknown, _input: unknown) => job),
    };
    registerImageProvider(
      new GoogleImageProvider("test-key", {
        name: "relay/gemini",
        models: [
          {
            id: model,
            model: "gemini-nano-banana-2.1",
            displayName: "Nano Banana 2.1",
            description: "Test Gemini image model",
          },
        ],
      }),
    );
    await registerJobRoutes(instance, {
      auth: auth(),
      jobService: jobService as never,
      viewerService: viewerService(),
    });

    const defaults = await instance.inject({
      method: "POST",
      url: "/api/jobs/image-generation",
      payload: { prompt: "sunrise", model, aspect_ratio: "1:8" },
    });
    expect(defaults.statusCode).toBe(201);
    expect(jobService.createJob).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      expect.objectContaining({
        payload: expect.objectContaining({
          resolution: "1k",
          thinking_level: "medium",
          aspect_ratio: "1:8",
        }),
      }),
    );

    const explicit = await instance.inject({
      method: "POST",
      url: "/api/jobs/image-generation",
      payload: {
        prompt: "sunrise",
        model,
        resolution: "4k",
        thinking_level: "high",
        aspect_ratio: "1:8",
      },
    });
    expect(explicit.statusCode).toBe(201);
    expect(jobService.createJob).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.objectContaining({
        payload: expect.objectContaining({
          resolution: "4k",
          thinking_level: "high",
          aspect_ratio: "1:8",
        }),
      }),
    );

    const automatic = await instance.inject({
      method: "POST",
      url: "/api/jobs/image-generation",
      payload: {
        prompt: "sunrise",
        model,
        aspect_ratio_mode: "provider",
        resolution: "2k",
      },
    });
    expect(automatic.statusCode).toBe(201);
    const queued = vi.mocked(jobService.createJob).mock.calls.at(-1)?.[1];
    expect(queued).toMatchObject({
      payload: { aspect_ratio_mode: "provider", resolution: "2k" },
    });
    expect(queued).not.toHaveProperty("payload.aspect_ratio");
    expect(queued).not.toHaveProperty("payload.size");

    for (const fixed of [{ aspect_ratio: "2:3" }, { size: "1024x1024" }]) {
      const conflict = await instance.inject({
        method: "POST",
        url: "/api/jobs/image-generation",
        payload: {
          prompt: "sunrise",
          model,
          aspect_ratio_mode: "provider",
          ...fixed,
        },
      });
      expect(conflict.statusCode).toBe(400);
    }
    expect(jobService.createJob).toHaveBeenCalledTimes(3);
  });

  it("rejects unsupported image combinations before creating a job", async () => {
    const instance = app();
    const jobService = { createJob: vi.fn(async () => job) };
    registerTestImageProvider();
    await registerJobRoutes(instance, {
      auth: auth(),
      jobService: jobService as never,
      viewerService: viewerService(),
    });

    const response = await instance.inject({
      method: "POST",
      url: "/api/jobs/image-generation",
      payload: {
        prompt: "vector icon",
        model: TEST_IMAGE_MODEL,
        output_format: "svg",
        n: 2,
      },
    });
    expect(response.statusCode).toBe(400);
    expect(jobService.createJob).not.toHaveBeenCalled();
  });

  it("covers upload, skill, marketplace, and generation boundary responses", async () => {
    const instance = app();
    const client = clientFor({ data: [skillRow], error: null });
    await registerUploadRoutes(instance, {
      auth: auth(),
      uploadService: {
        deleteAsset: vi.fn(async () => undefined),
        getAssetUrl: vi.fn(async () => "https://asset"),
        uploadFile: vi.fn(),
      } as never,
      viewerService: viewerService(),
    });
    await registerSkillRoutes(instance, {
      auth: auth(),
      skillService: createSkillService({
        createUserClient: () => client,
        viewerService: viewerService(),
      }),
    });
    await registerMarketplaceRoutes(instance, {
      auth: auth(),
      skillService: createSkillService({
        createUserClient: () => client,
        viewerService: viewerService(),
      }),
    });
    await registerGenerateRoutes(instance, {
      auth: auth(),
      uploadService: {} as never,
      viewerService: viewerService(),
    });

    for (const { status, ...request } of [
      { method: "GET", url: "/api/uploads/asset-1/url", status: 200 },
      { method: "DELETE", url: "/api/uploads/asset-1", status: 200 },
      { method: "GET", url: "/api/skills", status: 200 },
      { method: "GET", url: "/api/skills/skill-1/files", status: 200 },
      { method: "GET", url: "/api/skills/marketplace/detail", status: 400 },
      {
        method: "POST",
        url: "/api/skills/marketplace/install",
        payload: {},
        status: 400,
      },
      {
        method: "POST",
        url: "/api/agent/generate-image",
        payload: {},
        status: 400,
      },
      {
        method: "POST",
        url: "/api/agent/generate-video",
        payload: { prompt: "x" },
        status: 503,
      },
    ] as const) {
      expect((await instance.inject(request)).statusCode).toBe(status);
    }
  });

  it("returns unauthorized consistently across protected route groups", async () => {
    const instance = app();
    const noAuth = auth(null);

    await registerProjectRoutes(instance, {
      auth: noAuth,
      projectService: {} as never,
    });
    await registerUploadRoutes(instance, {
      auth: noAuth,
      uploadService: {} as never,
      viewerService: viewerService(),
    });
    await registerSkillRoutes(instance, {
      auth: noAuth,
      skillService: {} as never,
    });
    await registerChatRoutes(instance, {
      auth: noAuth,
      chatService: {} as never,
    });
    for (const [method, url] of [
      ["GET", "/api/projects"],
      ["GET", "/api/projects/project-1"],
      ["POST", "/api/projects"],
      ["PATCH", "/api/projects/project-1"],
      ["DELETE", "/api/projects/project-1"],
      ["PUT", "/api/projects/project-1/thumbnail"],
    ] as const) {
      const response = await instance.inject({ method, url });
      expect(response.statusCode).toBe(401);
      expect(response.json()).toEqual({
        error: {
          code: "unauthorized",
          message: "Missing or invalid bearer token.",
        },
      });
    }
    const responses = await Promise.all([
      instance.inject({ method: "GET", url: "/api/uploads/asset-1/url" }),
      instance.inject({ method: "GET", url: "/api/skills" }),
      instance.inject({ method: "GET", url: "/api/sessions/session-1/stats" }),
    ]);
    expect(responses.map((response) => response.statusCode)).toEqual([
      401, 401, 401,
    ]);
  });
  it("validates private video fields before queueing and keeps finalization prompt empty", async () => {
    const instance = app();
    const model = "ZHENZHEN/z-video:seedance-2.5-standard-draft-to-video";
    const provider = providerPlugin.createVideoProvider({
      providerId: "ZHENZHEN",
      connectionId: "z-video",
      protocol: "openai-video",
      baseUrl: "https://api.seedance.nz/v1",
      capabilities: ["video"],
      models: ["seedance-2.5-standard-draft-to-video"],
      apiKey: "fake",
      enabled: true,
    });
    if (!provider) throw new Error("Expected provider");
    registerVideoProvider(provider);
    const createJob = vi.fn(async (_user: unknown, _input: unknown) => ({
      ...job,
      job_type: "video_generation",
    }));
    await registerJobRoutes(instance, {
      auth: auth(),
      viewerService: viewerService(),
      jobService: { createJob } as never,
    });
    const provider_options = {
      zhenzhen: {
        metadata: { draft_task_id: "draft-task", return_last_frame: false },
      },
    };
    const response = await instance.inject({
      method: "POST",
      url: "/api/jobs/video-generation",
      payload: { model, prompt: "", provider_options },
    });
    expect(response.statusCode).toBe(201);
    expect(createJob.mock.calls[0]?.[1]).toMatchObject({
      payload: { model, prompt: "", provider_options },
    });
    const invalid = await instance.inject({
      method: "POST",
      url: "/api/jobs/video-generation",
      payload: {
        model,
        prompt: "",
        provider_options: {
          zhenzhen: { metadata: { draft_task_id: "draft", unknown: true } },
        },
      },
    });
    expect(invalid.statusCode).toBe(400);
    expect(createJob).toHaveBeenCalledOnce();
  });
});
