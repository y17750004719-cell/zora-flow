import { CanvasBottomBarControls } from "@/components/canvas-bottom-bar";
import type { WorkflowGraph } from "@/components/workflow/hooks/use-workflow-graph";
import { useWorkflowPersistence } from "@/components/workflow/hooks/use-workflow-persistence";
import type { WorkflowNode } from "@/components/workflow/types";
import { createAgentViewportFlight } from "@/components/workflow/utils/agent-viewport-flight";
import { createCanvasAgentWriteLock } from "@/components/workflow/utils/agent-write-lock";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { workflowCanvasFixture } from "./helpers/workflow-canvas-state";

const api = vi.hoisted(() => ({
  fetchWorkflowCanvas: vi.fn(),
  saveWorkflowCanvas: vi.fn(),
}));
vi.mock("@/lib/server-api", () => api);
vi.mock("@/hooks/use-workflow-thumbnail", () => ({
  thumbnailAssetId: vi.fn(),
  useWorkflowThumbnail: () => vi.fn().mockResolvedValue(undefined),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("defers automatic saves while the Agent is busy and during sync, and allows explicit flush", async () => {
  vi.useFakeTimers();
  api.saveWorkflowCanvas.mockReset().mockResolvedValue({ version: 3 });
  const canvas = workflowCanvasFixture();
  const nodesRef = { current: [] as WorkflowNode[] };
  const graph = {
    nodesRef,
    edgesRef: { current: [] },
    viewportRef: { current: canvas.content.viewport },
    backgroundColorRef: { current: undefined },
    edges: [],
    viewport: canvas.content.viewport,
    setNodes: vi.fn(),
    setEdges: vi.fn(),
    setViewport: vi.fn(),
    setBackgroundColor: vi.fn(),
  } as unknown as WorkflowGraph;
  const { result, rerender } = renderHook(
    ({ busy, nodes }: { busy: boolean; nodes: WorkflowNode[] }) => {
      nodesRef.current = nodes;
      return useWorkflowPersistence(
        { canvas, accessToken: "local" },
        { ...graph, nodes },
        undefined,
        undefined,
        undefined,
        busy,
      );
    },
    { initialProps: { busy: true, nodes: nodesRef.current } },
  );
  const local: WorkflowNode = {
    id: "user",
    type: "text",
    position: { x: 1, y: 2 },
    data: { label: "草稿" },
  };
  const tick = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  rerender({ busy: true, nodes: [local] });
  await tick(1500);
  expect(api.saveWorkflowCanvas).not.toHaveBeenCalled();
  await act(async () => result.current.flush());
  expect(api.saveWorkflowCanvas).toHaveBeenCalledOnce();

  rerender({ busy: false, nodes: [{ ...local, position: { x: 5, y: 2 } }] });
  let releaseSync: (response: { canvas: typeof canvas }) => void = () => {
    throw new Error("Sync did not start");
  };
  api.fetchWorkflowCanvas.mockReturnValueOnce(
    new Promise((resolve) => {
      releaseSync = resolve;
    }),
  );
  let sync: Promise<void> | undefined;
  await act(async () => {
    sync = result.current.syncRemote();
  });
  await tick(1500);
  expect(api.saveWorkflowCanvas).toHaveBeenCalledOnce();
  await act(async () => {
    releaseSync({ canvas });
    await sync;
  });
  await tick(1500);
  expect(api.saveWorkflowCanvas).toHaveBeenCalledTimes(2);
});

function setup() {
  vi.useFakeTimers();
  const options = { interacting: false, enabled: true };
  const start = vi.fn();
  const flight = createAgentViewportFlight({
    start,
    isInteracting: () => options.interacting,
    isEnabled: () => options.enabled,
    setTimer: window.setTimeout.bind(window),
    clearTimer: window.clearTimeout.bind(window),
  });
  return { ...flight, start, options };
}

it("coalesces a burst to the final target at 100 ms and defers during interaction", () => {
  const { schedule, start, options } = setup();
  schedule(1);
  vi.advanceTimersByTime(70);
  schedule(2);
  schedule(3);
  schedule(4);
  options.interacting = true;
  vi.advanceTimersByTime(100);
  expect(start).not.toHaveBeenCalled();
  options.interacting = false;
  vi.advanceTimersByTime(30);
  expect(start).toHaveBeenCalledExactlyOnceWith(4);
});

it("cancels pending and disabled flights without leaking a timer", () => {
  const { schedule, start, cancel, options } = setup();
  schedule(1);
  options.enabled = false;
  cancel();
  schedule(2);
  expect(vi.getTimerCount()).toBe(0);
  vi.runAllTimers();
  expect(start).not.toHaveBeenCalled();
});

it("keeps nested writes and pending publishes isolated by canvas", () => {
  const lock = createCanvasAgentWriteLock();
  const other = createCanvasAgentWriteLock();
  lock.beginWrite();
  lock.beginWrite();
  lock.markPending();
  lock.endWrite();
  expect(lock.isWriting()).toBe(true);
  lock.endWrite();
  expect(lock.isLive()).toBe(false);
  expect(other.isLive()).toBe(true);
  lock.clearPending();
  lock.endWrite();
  expect(lock.isLive()).toBe(true);
});

it("exposes the follow toggle with its pressed state", () => {
  const onToggleFollowAgent = vi.fn();
  render(
    <CanvasBottomBarControls
      zoom={1}
      backgroundColor="#fff"
      onBackgroundColorChange={vi.fn()}
      onZoomChange={vi.fn()}
      onFitAll={vi.fn()}
      followAgent={false}
      onToggleFollowAgent={onToggleFollowAgent}
    />,
  );
  const button = screen.getByRole("button", { name: "跟随助手" });
  expect(button.getAttribute("aria-pressed")).toBe("false");
  fireEvent.click(button);
  expect(onToggleFollowAgent).toHaveBeenCalledOnce();
});
