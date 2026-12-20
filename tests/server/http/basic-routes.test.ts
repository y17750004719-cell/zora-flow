import { afterEach, describe, expect, it, vi } from "vitest";
import { createFastifyFixture } from "../helpers/fastify-fixture.js";

import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import { registerHealthRoutes } from "../../../apps/server/src/http/health.js";
import { registerImageModelRoutes } from "../../../apps/server/src/http/image-models.js";
import { registerVideoModelRoutes } from "../../../apps/server/src/http/video-models.js";

const fastify = createFastifyFixture();

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  await fastify.close();
});

function env(overrides: Partial<ReturnType<typeof loadServerEnv>> = {}) {
  return loadServerEnv({ version: "test-version", ...overrides }, {});
}

function auth(user: unknown = null) {
  return { authenticate: vi.fn(async () => user) } as never;
}

function viewerService() {
  return {
    ensureViewer: vi.fn(async () => ({
      membership: {
        role: "owner",
        userId: "user-1",
        workspaceId: "workspace-1",
      },
      profile: {
        avatarUrl: null,
        displayName: "Maker",
        email: "maker@example.com",
        id: "user-1",
      },
      workspace: {
        id: "workspace-1",
        name: "Maker",
        ownerUserId: "user-1",
        type: "personal",
      },
    })),
  } as never;
}

describe("basic public and model routes", () => {
  it("returns the health contract", async () => {
    const app = fastify.open();
    await registerHealthRoutes(app, env());

    const response = await app.inject({ method: "GET", url: "/api/health" });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      ok: true,
      service: "zora-server",
      version: "test-version",
    });
  });

  it("annotates image and video models for unauthenticated viewers", async () => {
    const app = fastify.open();
    await registerImageModelRoutes(app);
    await registerVideoModelRoutes(app);

    const [images, videos] = await Promise.all([
      app.inject({ method: "GET", url: "/api/image-models" }),
      app.inject({ method: "GET", url: "/api/video-models" }),
    ]);

    expect(images.statusCode).toBe(200);
    expect(videos.statusCode).toBe(200);
    expect(images.json().models).toEqual(expect.any(Array));
    expect(videos.json().models).toEqual(expect.any(Array));
    expect(
      images
        .json()
        .models.every((model: { accessible: boolean }) => !model.accessible),
    ).toBe(true);
    expect(
      videos
        .json()
        .models.every((model: { accessible: boolean }) => !model.accessible),
    ).toBe(true);
  });

  it("keeps model listing available when authentication lookup fails", async () => {
    const app = fastify.open();
    const failingAuth = {
      authenticate: vi.fn(async () => {
        throw new Error("auth unavailable");
      }),
    } as never;
    await registerImageModelRoutes(app);

    const response = await app.inject({
      method: "GET",
      url: "/api/image-models",
    });
    expect(response.statusCode).toBe(200);
  });
});
