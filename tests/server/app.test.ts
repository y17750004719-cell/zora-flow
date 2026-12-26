import { afterEach, describe, expect, it } from "vitest";

import { buildApp } from "../../apps/server/src/app.js";

const apps: Array<ReturnType<typeof buildApp>> = [];

afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

function createApp(webOrigin = "http://localhost:3000") {
  const app = buildApp({
    env: {
      webOrigin,
      version: "test",
      agentBackendMode: "state",
      agentModel: "test/model",
      providerConnections: [],
    },
  });
  apps.push(app);
  return app;
}

describe("buildApp", () => {
  it("registers manual cleanup but disables it without a maintenance token", async () => {
    const app = buildApp({ env: { adminCleanupToken: "" } });
    apps.push(app);
    const response = await app.inject({
      method: "POST",
      url: "/api/admin/cleanup-storage",
    });
    expect(response.statusCode).toBe(503);
  });

  it("registers the health route and accepts requests without an origin", async () => {
    const app = createApp();
    const response = await app.inject({ method: "GET", url: "/api/health" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      ok: true,
      service: "zora-server",
    });
  });

  it("handles an allowed browser preflight", async () => {
    const app = createApp();
    const response = await app.inject({
      method: "OPTIONS",
      url: "/api/models",
      headers: {
        origin: "http://localhost:3000",
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization, content-type",
      },
    });

    expect(response.statusCode).toBe(204);
    expect(response.headers["access-control-allow-origin"]).toBe(
      "http://localhost:3000",
    );
    expect(response.headers["access-control-allow-headers"]).toBe(
      "authorization, content-type",
    );
  });

  it("rejects an unexpected browser origin", async () => {
    const app = createApp();
    const response = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { origin: "https://attacker.example" },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ message: "Origin not allowed" });
  });

  it.each(["http://127.0.0.1:3000", "http://[::1]:3000"])(
    "allows a same-port loopback alias: %s",
    async (origin) => {
      const response = await createApp().inject({
        method: "OPTIONS",
        url: "/api/health",
        headers: { origin, "access-control-request-method": "GET" },
      });
      expect(response.statusCode).toBe(204);
      expect(response.headers["access-control-allow-origin"]).toBe(origin);
    },
  );

  it.each([
    "http://127.0.0.1:3002",
    "https://127.0.0.1:3000",
    "http://localhost.attacker.test:3000",
    "http://attacker@127.0.0.1:3000",
    "http://127.0.0.1:3000/path",
    "invalid-origin",
  ])("rejects nonmatching or malformed origins: %s", async (origin) => {
    const response = await createApp().inject({
      method: "GET",
      url: "/api/health",
      headers: { origin },
    });
    expect(response.statusCode).toBe(403);
  });

  it("keeps a configured remote origin restricted to that origin", async () => {
    const app = createApp("https://zora.example");
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/health",
          headers: { origin: "http://127.0.0.1:3000" },
        })
      ).statusCode,
    ).toBe(403);
    expect(
      (
        await app.inject({
          method: "GET",
          url: "/api/health",
          headers: { origin: "https://zora.example" },
        })
      ).statusCode,
    ).toBe(200);
  });

  it("allows a null origin from loopback hosts", async () => {
    const app = createApp();
    const response = await app.inject({
      method: "GET",
      url: "/api/health",
      headers: { host: "127.0.0.1:3001", origin: "null" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.headers["access-control-allow-origin"]).toBe("null");
  });

  it("removes commercial routes and serves local requests without a token", async () => {
    const app = createApp();
    const [payments, brandKits, credits, balance] = await Promise.all([
      app.inject({ method: "GET", url: "/api/payments/subscription" }),
      app.inject({ method: "GET", url: "/api/brand-kits" }),
      app.inject({ method: "GET", url: "/api/credits" }),
      app.inject({ method: "GET", url: "/api/provider/balance" }),
    ]);

    expect(payments.statusCode).toBe(404);
    expect(brandKits.statusCode).toBe(404);
    expect(credits.statusCode).toBe(404);
    expect(balance.statusCode).toBe(404);
  });
});

it("disposes pending questions on app close", async () => {
  const { vi } = await import("vitest");
  const { PendingQuestionRegistry } = await import(
    "../../apps/server/src/agent/pending-question-registry.js"
  );
  const dispose = vi.spyOn(PendingQuestionRegistry.prototype, "dispose");
  const app = createApp();
  await app.ready();
  await app.close();
  expect(dispose).toHaveBeenCalled();
  dispose.mockRestore();
});
