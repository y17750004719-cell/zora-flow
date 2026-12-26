import { useAgentCenter } from "@/hooks/use-agent-center";
import { fetchAgentCenter } from "@/lib/agent-center-api";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/lib/agent-center-api", () => ({ fetchAgentCenter: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("loads on mount and refreshes on focus with a three-second guard", async () => {
  vi.mocked(fetchAgentCenter).mockResolvedValue({
    defaultEngine: "builtin",
    defaultReasoningEffort: "default",
    globalPermissionMode: "safe",
    agents: [],
    catalog: [],
    detections: [],
  });
  renderHook(() => useAgentCenter("token"));
  await waitFor(() => expect(fetchAgentCenter).toHaveBeenCalledTimes(1));
  act(() => {
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("focus"));
  });
  await waitFor(() => expect(fetchAgentCenter).toHaveBeenCalledTimes(2));
  expect(fetchAgentCenter).toHaveBeenLastCalledWith("token", true);
});

it("does not allow an older request to replace a newer result", async () => {
  let resolveOld!: (
    value: Awaited<ReturnType<typeof fetchAgentCenter>>,
  ) => void;
  const old = new Promise<Awaited<ReturnType<typeof fetchAgentCenter>>>(
    (resolve) => {
      resolveOld = resolve;
    },
  );
  const newest = {
    defaultEngine: "codex",
    defaultReasoningEffort: "default" as const,
    globalPermissionMode: "safe" as const,
    agents: [],
    catalog: [],
    detections: [],
  };
  vi.mocked(fetchAgentCenter)
    .mockReturnValueOnce(old)
    .mockResolvedValueOnce(newest);
  const { result } = renderHook(() => useAgentCenter("token"));
  await act(async () => {
    await result.current.refresh(true);
  });
  await act(async () => {
    resolveOld({ ...newest, defaultEngine: "builtin" });
    await old;
  });
  expect(result.current.overview?.defaultEngine).toBe("codex");
});
