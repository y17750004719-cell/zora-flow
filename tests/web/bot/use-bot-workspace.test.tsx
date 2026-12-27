import { useBotWorkspace } from "@/hooks/use-bot-workspace";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  memory: vi.fn(),
  profile: vi.fn(),
  soul: vi.fn(),
  history: vi.fn(),
}));
vi.mock("@/lib/bot-api", () => ({ botApi: mocks }));
it("discards a slow read for the previous project", async () => {
  let resolveOld: (value: unknown) => void = () => {};
  mocks.profile.mockResolvedValue({});
  mocks.soul.mockResolvedValue({});
  mocks.history.mockResolvedValue({ snapshots: [] });
  mocks.memory.mockImplementation((_token: string, canvasId: string) =>
    canvasId === "old"
      ? new Promise((resolve) => {
          resolveOld = resolve;
        })
      : Promise.resolve({ project: { canvasId: "new" } }),
  );
  const { result, rerender } = renderHook(
    ({ id }) => useBotWorkspace("local", id),
    { initialProps: { id: "old" } },
  );
  rerender({ id: "new" });
  await waitFor(() =>
    expect(result.current.memory?.project?.canvasId).toBe("new"),
  );
  await act(async () => resolveOld({ project: { canvasId: "old" } }));
  expect(result.current.memory?.project?.canvasId).toBe("new");
});
