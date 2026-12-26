import { fetchAgentCenter, updateAgentConfig } from "@/lib/agent-center-api";
import {
  fetchProviderAccounts,
  reorderAccounts,
  startAccountLogin,
} from "@/lib/provider-accounts-api";
import { afterEach, expect, it, vi } from "vitest";

const notifications = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("@/lib/model-directory-sync", () => ({
  notifyModelDirectoryChanged: notifications.notify,
}));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("authenticates reads without announcing a change", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValue(new Response(JSON.stringify({ agents: [] })));
  vi.stubGlobal("fetch", fetch);
  await fetchAgentCenter("token", true);
  expect(fetch).toHaveBeenCalledWith(
    expect.stringContaining("/api/agent-center/overview?refresh=1"),
    expect.objectContaining({ headers: { Authorization: "Bearer token" } }),
  );
  expect(notifications.notify).not.toHaveBeenCalled();
});

it("encodes identifiers and announces successful settings updates", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response("{}"));
  vi.stubGlobal("fetch", fetch);
  await updateAgentConfig("token", "agent-a", { enabled: true });
  await reorderAccounts("token", "codex", ["system", "managed"]);
  expect(fetch).toHaveBeenLastCalledWith(
    expect.stringContaining("/providers/codex/accounts/order"),
    expect.objectContaining({
      method: "PUT",
      body: JSON.stringify({ accountIds: ["system", "managed"] }),
    }),
  );
  expect(notifications.notify).toHaveBeenCalledTimes(1);
});

it("surfaces server errors without announcing a change", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: { message: "拒绝" } }), {
        status: 400,
      }),
    ),
  );
  await expect(
    startAccountLogin("token", "codex", "second", "apiKey", "fixture"),
  ).rejects.toThrow("拒绝");
  expect(notifications.notify).not.toHaveBeenCalled();
});

it("uses the provider overview refresh contract", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response("{}"));
  vi.stubGlobal("fetch", fetch);
  await fetchProviderAccounts("token", true);
  expect(fetch).toHaveBeenCalledWith(
    expect.stringContaining("/api/provider-accounts/overview?refresh=1"),
    expect.objectContaining({ method: "GET" }),
  );
});
