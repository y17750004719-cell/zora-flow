import { AgentIcon } from "@/components/settings/agent-center/agent-icon";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
it("loads visible icons once and revokes each mounted object URL", async () => {
  const callbacks: IntersectionObserverCallback[] = [];
  class Observer {
    constructor(cb: IntersectionObserverCallback) {
      callbacks.push(cb);
    }
    observe() {}
    disconnect() {}
    unobserve() {}
    takeRecords() {
      return [];
    }
  }
  vi.stubGlobal("IntersectionObserver", Observer);
  const fetcher = vi.fn(async () => ({
    ok: true,
    blob: async () => new Blob(["fixture"]),
  }));
  vi.stubGlobal("fetch", fetcher);
  const create = vi.fn(() => "blob:fixture");
  const revoke = vi.fn();
  vi.stubGlobal(
    "URL",
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke }),
  );
  const view = render(
    <>
      <AgentIcon id="test-dedup" name="Example" token="test-token" />
      <AgentIcon id="test-dedup" name="Example" token="test-token" />
    </>,
  );
  expect(fetcher).not.toHaveBeenCalled();
  act(() => {
    for (const cb of callbacks)
      cb(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver,
      );
  });
  await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  expect(fetcher).toHaveBeenCalledTimes(1);
  view.unmount();
  expect(revoke).toHaveBeenCalledTimes(2);
});
