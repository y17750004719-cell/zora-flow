import { expect, it, vi } from "vitest";
import { createLoginManager } from "../../../../apps/server/src/agent/accounts/login-manager.js";

it("tracks login, cancels and never returns the API key", async () => {
  let notify: ((ok: boolean) => void) | undefined;
  const transport = {
    start: vi.fn(async (_input, callback: (ok: boolean) => void) => {
      notify = callback;
      return { authUrl: "https://example.test/login" };
    }),
    cancel: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  const manager = createLoginManager(async () => transport);
  const pending = await manager.start("codex", "acc_1", "chatgpt");
  expect(pending.status).toBe("pending");
  notify?.(true);
  expect(manager.get(pending.id)?.status).toBe("completed");
  const api = await manager.start("codex", "acc_2", "apiKey", "private-key");
  expect(api.status).toBe("completed");
  expect(JSON.stringify(api)).not.toContain("private-key");
  const cancel = await manager.start("codex", "acc_3", "chatgptDeviceCode");
  await manager.cancel(cancel.id);
  expect(manager.get(cancel.id)?.status).toBe("canceled");
  expect(transport.cancel).toHaveBeenCalledOnce();
  await manager.close();
});

it("closes timed out sessions and late transports without accepting a late completion", async () => {
  vi.useFakeTimers();
  try {
    let resolveOpen:
      | ((value: {
          start: () => Promise<{ authUrl?: string }>;
          cancel: () => Promise<void>;
          close: () => Promise<void>;
        }) => void)
      | undefined;
    const closed = vi.fn(async () => {});
    const manager = createLoginManager(
      () =>
        new Promise((resolve) => {
          resolveOpen = resolve;
        }),
      300000,
    );
    const pending = manager.start("codex", "acc_1", "chatgpt");
    await vi.advanceTimersByTimeAsync(300001);
    resolveOpen?.({
      start: async () => ({}),
      cancel: async () => {},
      close: closed,
    });
    expect((await pending).status).toBe("failed");
    expect(closed).toHaveBeenCalledOnce();
    await manager.close();
  } finally {
    vi.useRealTimers();
  }
});
