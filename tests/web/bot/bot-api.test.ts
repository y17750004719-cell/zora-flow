import { botApi } from "@/lib/bot-api";
import type { TidyUpProposal } from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.unstubAllGlobals());
it("sends the original base hash and only the selected operations", async () => {
  const fetchMock = vi.fn(
    async (_url: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
  );
  vi.stubGlobal("fetch", fetchMock);
  const operation = {
    op: "retire" as const,
    id: "mem_12345678#aaaa",
    reason: "重复",
  };
  const proposal = {
    scope: "project",
    canvasId: "canvas",
    baseHash: "a".repeat(64),
  } as TidyUpProposal;
  await botApi.apply("local", proposal, [operation]);
  const options = fetchMock.mock.calls[0]?.[1] as RequestInit;
  expect(JSON.parse(options.body as string)).toEqual({
    scope: "project",
    canvasId: "canvas",
    baseHash: proposal.baseHash,
    operations: [operation],
  });
});
it("preserves conflict details for the review UI", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: {
              code: "memory_changed_since_preview",
              message: "记忆已更改，请重新整理",
            },
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        ),
    ),
  );
  await expect(
    botApi.apply(
      "local",
      { scope: "global", baseHash: "a".repeat(64) } as TidyUpProposal,
      [],
    ),
  ).rejects.toMatchObject({ status: 409, message: "记忆已更改，请重新整理" });
});

it("notifies other views after a successful memory write", async () => {
  const listener = vi.fn();
  window.addEventListener("zora:bot-profile", listener);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("{}", { status: 200 })),
  );
  await botApi.addMemory("local", {
    scope: "global",
    category: "fact",
    content: "测试",
  });
  expect(listener).toHaveBeenCalledOnce();
  window.removeEventListener("zora:bot-profile", listener);
});
