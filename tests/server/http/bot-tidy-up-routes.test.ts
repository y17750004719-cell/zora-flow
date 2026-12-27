import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { BotStorageService } from "../../../apps/server/src/features/bot/bot-storage-service.js";
import { registerBotTidyUpRoutes } from "../../../apps/server/src/http/bot-tidy-up-routes.js";
import { createFastifyFixture } from "../helpers/fastify-fixture.js";
const fixture = createFastifyFixture();
const dirs: string[] = [];
afterEach(async () => {
  await fixture.close();
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
it("returns model-unavailable and stale-preview errors without modifying memory", async () => {
  const dir = await mkdtemp(join(tmpdir(), "zora-tidy-http-"));
  dirs.push(dir);
  const storage = new BotStorageService(dir);
  await storage.addMemory({
    scope: "global",
    category: "fact",
    source: "manual",
    content: "偏好",
  });
  const before = await storage.memory("global");
  const app = fixture.open();
  registerBotTidyUpRoutes(app, {
    auth: {
      authenticate: async () => ({
        id: "user",
        accessToken: "local",
        email: "a@example.test",
        userMetadata: {},
      }),
    },
    storage,
    env: { agentModel: "missing", providerConnections: [] } as never,
    createUserClient: (() => ({})) as never,
    viewerService: {
      ensureViewer: async () => ({ workspace: { id: "workspace" } }),
    } as never,
    settingsService: {
      getWorkspaceSettings: async () => ({ defaultModel: "missing" }),
    } as never,
  });
  const propose = await app.inject({
    method: "POST",
    url: "/api/bot/tidy-up/propose",
    payload: { scope: "global" },
  });
  expect(propose.statusCode).toBe(400);
  expect(propose.json()).toMatchObject({
    error: { code: "model_unavailable" },
  });
  const apply = await app.inject({
    method: "POST",
    url: "/api/bot/tidy-up/apply",
    payload: { scope: "global", baseHash: "a".repeat(64), operations: [] },
  });
  expect(apply.statusCode).toBe(409);
  expect(apply.json().error.code).toBe("memory_changed_since_preview");
  expect((await storage.memory("global")).rawHash).toBe(before.rawHash);
});
