// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  ApiApplicationError,
  ApiAuthError,
  cancelJob,
  createImageGenerationJob,
  createImageRegionEditJob,
  createProject,
  createRun,
  createSession,
  createSkill,
  createVideoGenerationJob,
  deleteAsset,
  deleteProject,
  deleteSession,
  deleteSkill,
  fetchImageModels,
  fetchJob,
  fetchMessages,
  fetchModels,
  fetchProject,
  fetchProjects,
  fetchSessions,
  fetchSkillDetail,
  fetchSkillFiles,
  fetchSkills,
  fetchVideoModels,
  fetchViewer,
  fetchWorkflowCanvas,
  fetchWorkspaceSettings,
  fetchWorkspaceSkills,
  getAssetUrl,
  getMarketplaceDetail,
  importSkillFromUrl,
  installMarketplaceSkill,
  installSkill,
  persistWebImage,
  refreshWebImageTokens,
  saveMessage,
  saveWorkflowCanvas,
  searchMarketplace,
  toggleSkill,
  uninstallSkill,
  updateProfile,
  updateProject,
  updateSessionTitle,
  updateSkill,
  updateWorkspaceSettings,
  uploadFile,
  uploadThumbnail,
} from "@/lib/server-api";

const mockFetch = vi.fn();
globalThis.fetch = mockFetch;

const repaintRequest = {
  operation: "repaint",
  canvasId: "canvas-1",
  sourceNodeId: "source-1",
  imageAssetId: "asset-1",
  selectionAssetId: "selection-1",
  binding: { connectionId: "relay/images", modelId: "gpt-image-2" },
  note: "Keep the subject",
  requestId: "request-1",
} as const;

describe("authenticated server API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_SERVER_BASE_URL", "http://localhost:3001");
  });

  it("submits a repaint with bearer auth and forwards the caller's abort signal", async () => {
    const signal = new AbortController().signal;
    const response = { job: { id: "job-1", status: "queued" } };
    mockFetch.mockResolvedValueOnce(Response.json(response, { status: 201 }));

    await expect(
      createImageRegionEditJob("token", repaintRequest, signal),
    ).resolves.toEqual(response);
    expect(mockFetch).toHaveBeenCalledExactlyOnceWith(
      "http://localhost:3001/api/jobs/image-region-edit",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer token",
          "content-type": "application/json",
        },
        body: JSON.stringify(repaintRequest),
        signal,
      },
    );
  });

  it("rejects a repaint when the server returns a validation error", async () => {
    mockFetch.mockResolvedValueOnce(
      Response.json(
        { message: "Invalid image region edit request" },
        { status: 400 },
      ),
    );

    await expect(
      createImageRegionEditJob("token", repaintRequest),
    ).rejects.toMatchObject({
      code: "application_error",
      status: 400,
      message: "Request failed (HTTP 400)",
    });
    expect(mockFetch.mock.calls[0]?.[1]).not.toHaveProperty("signal");
  });

  it("retains the server error when a requested job cancellation conflicts", async () => {
    mockFetch.mockResolvedValueOnce(
      Response.json(
        {
          error: {
            code: "job_not_cancelable",
            message: "Job has already finished.",
          },
        },
        { status: 409 },
      ),
    );

    const result = cancelJob("token", "job-1");
    await expect(result).rejects.toBeInstanceOf(ApiApplicationError);
    await expect(result).rejects.toMatchObject({
      code: "job_not_cancelable",
      status: 409,
      message: "Job has already finished.",
    });
    expect(mockFetch).toHaveBeenCalledExactlyOnceWith(
      "http://localhost:3001/api/jobs/job-1/cancel",
      { method: "POST", headers: { Authorization: "Bearer token" } },
    );
  });

  it("returns the job after a successful cancellation", async () => {
    const response = { job: { id: "job-1", status: "canceled" } };
    mockFetch.mockResolvedValueOnce(Response.json(response));

    await expect(cancelJob("token", "job-1")).resolves.toEqual(response);
  });

  it("distinguishes an expired login from a non-JSON job cancellation error", async () => {
    mockFetch
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response("Bad Gateway", { status: 502 }));

    await expect(cancelJob("expired", "job-1")).rejects.toBeInstanceOf(
      ApiAuthError,
    );
    await expect(cancelJob("token", "job-1")).rejects.toMatchObject({
      code: "application_error",
      status: 502,
      message: "Request failed (HTTP 502)",
    });
  });

  it("fetchViewer sends bearer token and returns viewer response", async () => {
    const viewer = {
      profile: {
        id: "u1",
        email: "a@b.com",
        displayName: "A",
        avatarUrl: null,
      },
      workspace: { id: "w1", name: "W", type: "personal", ownerUserId: "u1" },
      membership: { workspaceId: "w1", userId: "u1", role: "owner" },
    };
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => viewer,
    });

    const result = await fetchViewer("token_abc");
    expect(mockFetch).toHaveBeenCalledWith(
      "http://localhost:3001/api/viewer",
      expect.objectContaining({
        headers: { Authorization: "Bearer token_abc" },
      }),
    );
    expect(result.profile.id).toBe("u1");
  });

  it("createRun sends bearer auth when access token is provided", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      status: 202,
      json: async () => ({
        runId: "run_123",
        sessionId: "session_123",
        conversationId: "conversation_123",
        status: "accepted",
      }),
    });

    await createRun(
      {
        sessionId: "session_123",
        conversationId: "conversation_123",
        prompt: "Hello",
      },
      { accessToken: "token_abc" },
    );

    expect(mockFetch).toHaveBeenCalledWith(
      "http://localhost:3001/api/agent/runs",
      expect.objectContaining({
        method: "POST",
        headers: {
          Authorization: "Bearer token_abc",
          "content-type": "application/json",
        },
      }),
    );
  });

  it("createRun keeps demo calls unauthenticated by default", async () => {
    mockFetch.mockResolvedValue({
      ok: true,
      status: 202,
      json: async () => ({
        runId: "run_123",
        sessionId: "session_123",
        conversationId: "conversation_123",
        status: "accepted",
      }),
    });

    await createRun({
      sessionId: "session_123",
      conversationId: "conversation_123",
      prompt: "Hello",
    });

    expect(mockFetch).toHaveBeenCalledWith(
      "http://localhost:3001/api/agent/runs",
      expect.objectContaining({
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
      }),
    );
  });

  it("createProject sends POST with bearer token and handles 201", async () => {
    const project = {
      project: {
        id: "p1",
        name: "Test",
        slug: "test",
        description: null,
        workspace: { id: "w1", name: "W", type: "personal", ownerUserId: "u1" },
        primaryCanvas: { id: "c1", name: "Main Canvas", isPrimary: true },
        createdAt: "2026-03-23T00:00:00Z",
        updatedAt: "2026-03-23T00:00:00Z",
      },
    };
    mockFetch.mockResolvedValue({
      ok: true,
      status: 201,
      json: async () => project,
    });

    const result = await createProject("token_abc", { name: "Test" });
    expect(mockFetch).toHaveBeenCalledWith(
      "http://localhost:3001/api/projects",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer token_abc",
          "content-type": "application/json",
        }),
      }),
    );
    expect(result.project.id).toBe("p1");
  });

  it("fetchProjects sends bearer token and returns list", async () => {
    const list = { projects: [{ id: "p1", name: "Test", slug: "test" }] };
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => list,
    });

    const result = await fetchProjects("token_abc");
    expect(mockFetch).toHaveBeenCalledWith(
      "http://localhost:3001/api/projects",
      expect.objectContaining({
        headers: { Authorization: "Bearer token_abc" },
      }),
    );
    expect(result.projects).toHaveLength(1);
  });

  it("fetchVideoModels preserves capability, limits, and verified pricing metadata", async () => {
    const payload = {
      models: [
        {
          id: "fixture/video-model",
          displayName: "Fixture video model",
          description: "Fixture video",
          provider: "fixture",
          creditCost: 51,
          capabilities: {
            textToVideo: true,
            imageToVideo: true,
            videoToVideo: false,
            audio: false,
          },
          limits: {
            maxDuration: 15,
            allowedDurations: [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
            maxResolution: "1080p",
            maxInputImages: 2,
          },
          pricing: {
            currency: "CNY",
            billingUnit: "generated_second",
            providerPointsName: "H3 points",
            evidenceDate: "2026-08-19",
            rates: [
              {
                resolution: "720p",
                displayResolution: "768P",
                providerPointsPerSecond: 10.2,
                cnyPerSecond: { min: 0.0897, max: 0.1102 },
              },
            ],
          },
        },
      ],
    };
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => payload,
    });

    const result = await fetchVideoModels();

    expect(mockFetch).toHaveBeenCalledWith(
      "http://localhost:3001/api/video-models",
    );
    expect(result.models[0]).toMatchObject({
      id: "fixture/video-model",
      creditCost: 51,
      limits: { maxDuration: 15, maxInputImages: 2 },
      pricing: { evidenceDate: "2026-08-19" },
    });
  });

  it("createProject throws ApiApplicationError with code on 409", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({
        error: { code: "project_slug_taken", message: "Slug taken." },
      }),
    });

    await expect(createProject("token_abc", { name: "Dup" })).rejects.toThrow(
      "Slug taken.",
    );
    try {
      await createProject("token_abc", { name: "Dup" });
    } catch (err) {
      expect((err as { code?: string }).code).toBe("project_slug_taken");
    }
  });

  it.each([fetchViewer, fetchProjects])(
    "%s throws ApiAuthError on 401",
    async (request) => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 401,
        json: async () => ({
          error: { code: "unauthorized", message: "Bad token." },
        }),
      });
      await expect(request("expired")).rejects.toThrow("unauthorized");
    },
  );
});

describe("server API request contracts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_SERVER_BASE_URL", "http://localhost:3001");
    mockFetch.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    });
  });

  it.each([
    {
      request: () =>
        createRun({ sessionId: "s", conversationId: "c", prompt: "p" }),
      message: "Run creation failed with status 503",
    },
    { request: () => fetchModels(), message: "Failed to fetch models: 503" },
    {
      request: () => fetchImageModels(),
      message: "Failed to fetch image models: 503",
    },
    {
      request: () => fetchVideoModels(),
      message: "Failed to fetch video models: 503",
    },
  ])("preserves the plain Error $message", async ({ request, message }) => {
    mockFetch.mockResolvedValueOnce(
      Response.json(
        { error: { code: "unavailable", message: "Busy" } },
        { status: 503 },
      ),
    );
    await expect(request()).rejects.toMatchObject({ name: "Error", message });
  });

  it("omits undefined message pagination values and forwards the signal", async () => {
    const signal = new AbortController().signal;
    await fetchMessages(
      "token",
      "s1",
      { limit: 10, before: undefined, after: "cursor/+", messageId: undefined },
      signal,
    );
    expect(mockFetch).toHaveBeenCalledExactlyOnceWith(
      "http://localhost:3001/api/sessions/s1/messages?limit=10&after=cursor%2F%2B",
      { headers: { Authorization: "Bearer token" }, signal },
    );
  });

  it("covers project, canvas, settings, session, upload and generation requests", async () => {
    await createRun({ sessionId: "s", conversationId: "c", prompt: "p" });
    await createProject("token", { name: "Project" });
    await deleteProject("token", "p1");
    await fetchProject("token", "p1");
    await updateProject("token", "p1", { name: "Renamed" });
    await fetchWorkflowCanvas("token", "c1");
    await saveWorkflowCanvas(
      "token",
      "c1",
      {
        format: "zora-workflow",
        version: 1,
        nodes: [],
        edges: [],
        viewport: { x: 0, y: 0, zoom: 1 },
      },
      3,
    );
    await uploadThumbnail(
      "token",
      "p1",
      new Blob(["image"], { type: "image/webp" }),
    );
    await updateProfile("token", { displayName: "User" });
    await fetchWorkspaceSettings("token");
    await updateWorkspaceSettings("token", { defaultModel: "model" });
    await fetchModels();
    await fetchSessions("token", "canvas-unique");
    await createSession("token", "c1", "Session");
    await updateSessionTitle("token", "s1", "Renamed");
    await deleteSession("token", "s1");
    await fetchMessages("token", "s1");
    await saveMessage("token", "s1", {
      role: "user",
      content: "Hello",
    } as never);
    await uploadFile(
      "token",
      new File(["file"], "note.txt", { type: "text/plain" }),
      "p1",
      "c1",
    );
    const assetUrlSignal = new AbortController().signal;
    await getAssetUrl("token", "asset-1", assetUrlSignal);
    expect(mockFetch).toHaveBeenCalledWith(
      "http://localhost:3001/api/uploads/asset-1/url",
      expect.objectContaining({ signal: assetUrlSignal }),
    );
    await deleteAsset("token", "asset-1");
    await fetchImageModels();
    await createImageGenerationJob("token", {
      prompt: "A poster",
      model: "image:model",
      aspect_ratio: "wide",
      resolution: "1k",
      quality: "high",
      input_images: ["data:image/png;base64,AQID"],
    });
    await createVideoGenerationJob("token", {
      prompt: "A clip",
      model: "video:model",
      duration: 5,
      resolution: "1080p",
      aspect_ratio: "16:9",
    });
    await fetchJob("token", "job-1");

    const imageRequest = mockFetch.mock.calls.find(([url]) =>
      String(url).endsWith("/api/jobs/image-generation"),
    );
    const canvasBodies = mockFetch.mock.calls
      .filter(
        ([url, init]) =>
          String(url).endsWith("/api/workflow-canvases/c1") &&
          init?.method === "PUT",
      )
      .map(([, init]) => JSON.parse(String(init?.body)) as object);
    expect(JSON.parse(imageRequest?.[1].body)).toMatchObject({
      input_images: ["data:image/png;base64,AQID"],
    });
    expect(canvasBodies).toHaveLength(1);
    const [defaultSaveBody] = canvasBodies;
    expect(defaultSaveBody).not.toHaveProperty("notifySync");
    const urls = mockFetch.mock.calls.map(([url]) => String(url));
    expect(urls).toEqual(
      expect.arrayContaining([
        "http://localhost:3001/api/projects/p1",
        "http://localhost:3001/api/workflow-canvases/c1",
        "http://localhost:3001/api/jobs/image-generation",
        "http://localhost:3001/api/jobs/video-generation",
        "http://localhost:3001/api/jobs/job-1",
      ]),
    );
    expect(mockFetch).toHaveBeenCalledWith(
      "http://localhost:3001/api/jobs/video-generation",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ Authorization: "Bearer token" }),
      }),
    );
  });

  it("covers skills, workspace skills and marketplace requests", async () => {
    await fetchSkills("token");
    await fetchSkillDetail("token", "skill-1");
    await createSkill("token", { name: "Demo", slug: "demo" } as never);
    await updateSkill("token", "skill-1", { name: "Updated" } as never);
    await deleteSkill("token", "skill-1");
    await fetchSkillFiles("token", "skill-1");
    await fetchWorkspaceSkills("token");
    await installSkill("token", "skill-1");
    await uninstallSkill("token", "skill-1");
    await toggleSkill("token", "skill-1", true);
    await searchMarketplace("token", "poster", 2, 10);
    await getMarketplaceDetail("token", "demo-skill");
    await installMarketplaceSkill("token", "demo-skill");
    await importSkillFromUrl("token", "https://github.com/example/skill");

    expect(mockFetch).toHaveBeenCalledWith(
      "http://localhost:3001/api/skills/marketplace/search?q=poster&page=2&limit=10",
      expect.objectContaining({ headers: { Authorization: "Bearer token" } }),
    );
    expect(mockFetch).toHaveBeenCalledWith(
      "http://localhost:3001/api/workspaces/skills/skill-1",
      expect.objectContaining({ method: "PATCH" }),
    );
  });

  it("maps structured application errors and auth failures", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 422,
      json: async () => ({
        error: { code: "invalid_input", message: "Bad input" },
      }),
    });
    await expect(fetchViewer("token")).rejects.toMatchObject({
      name: "ApiApplicationError",
      code: "invalid_input",
      message: "Bad input",
    });

    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({ error: { message: "Expired" } }),
    });
    await expect(fetchWorkspaceSkills("expired")).rejects.toMatchObject({
      name: "ApiAuthError",
    });
  });
});

describe("web reference API", () => {
  beforeEach(() => {
    mockFetch.mockReset();
    vi.stubEnv("NEXT_PUBLIC_SERVER_BASE_URL", "http://localhost:3101");
  });
  it("persists a raster asset with the current project and canvas", async () => {
    const request = {
      proxyToken: "signed",
      projectId: "project",
      canvasId: "canvas",
      title: "Coast",
    };
    const response = {
      url: "/api/uploads/image/file",
      mimeType: "image/png",
      width: 1200,
      height: 800,
      asset: {
        id: "image",
        bucket: "project-assets",
        objectPath: "refs/image.png",
        mimeType: "image/png",
        byteSize: 200,
        projectId: "project",
        workspaceId: "workspace",
        createdAt: "2026-12-21T00:00:00Z",
      },
    };
    mockFetch.mockResolvedValueOnce(Response.json(response, { status: 201 }));
    await expect(persistWebImage("login", request)).resolves.toEqual(response);
    expect(mockFetch).toHaveBeenCalledWith(
      "http://localhost:3101/api/web-images/persist",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer login",
          "content-type": "application/json",
        },
        body: JSON.stringify(request),
      },
    );
    mockFetch.mockResolvedValueOnce(
      Response.json(
        { error: { code: "web_image_token_expired", message: "Expired" } },
        { status: 410 },
      ),
    );
    await expect(persistWebImage("login", request)).rejects.toMatchObject({
      code: "web_image_token_expired",
      status: 410,
    });
  });
  it("refreshes a stored tool result with bearer auth and handles unauthorized responses", async () => {
    const request = {
      sessionId: "session",
      messageId: "message",
      toolCallId: "call",
    };
    mockFetch.mockResolvedValueOnce(Response.json({ tokens: { one: "new" } }));
    await expect(refreshWebImageTokens("login", request)).resolves.toEqual({
      tokens: { one: "new" },
    });
    expect(mockFetch).toHaveBeenCalledWith(
      "http://localhost:3101/api/web-images/refresh-tokens",
      {
        method: "POST",
        headers: {
          Authorization: "Bearer login",
          "content-type": "application/json",
        },
        body: JSON.stringify(request),
      },
    );
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(
      refreshWebImageTokens("login", request),
    ).rejects.toBeInstanceOf(ApiAuthError);
  });
});
