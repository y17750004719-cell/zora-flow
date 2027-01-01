import "@testing-library/jest-dom/vitest";
import { PhotoCraftHost } from "@/components/editors/photocraft-host";
import {
  type PhotoCraftBridge,
  connectPhotoCraft,
} from "@/lib/photocraft/bridge";
import {
  PhotoCraftProvider,
  usePhotoCraft,
} from "@/lib/photocraft/photocraft-context";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const {
  releaseOpenPencil,
  fetchStatus,
  submitFill,
  fetchFillResult,
  cancelJob,
  fetchJob,
} = vi.hoisted(() => ({
  releaseOpenPencil: vi.fn(async () => true),
  fetchStatus: vi.fn(async () => new URL("http://127.0.0.1:45133/")),
  submitFill: vi.fn(),
  fetchFillResult: vi.fn(),
  cancelJob: vi.fn(),
  fetchJob: vi.fn(),
}));
vi.mock("@/lib/open-pencil/open-pencil-context", () => ({
  useOpenPencil: () => ({ releaseForEditorSwitch: releaseOpenPencil }),
}));
vi.mock("@/lib/photocraft/api", () => ({
  fetchPhotoCraftStatus: fetchStatus,
  submitPhotoCraftFill: submitFill,
  fetchPhotoCraftFillResult: fetchFillResult,
  cancelPhotoCraftFill: cancelJob,
}));
vi.mock("@/lib/server-api/canvas-jobs", () => ({ fetchJob }));
vi.mock("@/lib/photocraft/fill-geometry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/photocraft/fill-geometry")>()),
  createFillBlurPreview: vi.fn(async () => null),
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const mock of [submitFill, fetchJob, fetchFillResult, cancelJob])
    mock.mockReset();
});

it("opens through the single-editor gate and blanks the session on return", async () => {
  function Fixture() {
    const editor = usePhotoCraft();
    return (
      <>
        <button type="button" onClick={() => void editor?.open()}>
          Open
        </button>
        <PhotoCraftHost />
      </>
    );
  }
  const { container } = render(
    <PhotoCraftProvider>
      <Fixture />
    </PhotoCraftProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  const frame = await waitFor(() => {
    const current = container.querySelector("iframe");
    if (!current) throw new Error("Missing PhotoCraft iframe");
    expect(current.src).toContain("sessionSeq=1");
    return current;
  });
  expect(releaseOpenPencil).toHaveBeenCalledOnce();
  expect(
    screen.getByRole("button", { name: "PhotoCraft 菜单" }).parentElement,
  ).toHaveClass("h-8");
  fireEvent.click(screen.getByRole("button", { name: "返回画布" }));
  await waitFor(() => expect(container.querySelector("iframe")).toBeNull());
  expect(frame.src).toBe("about:blank");
});

it("ignores wrong origin, source and session messages", async () => {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const win = frame.contentWindow;
  if (!win) throw new Error("Frame window missing");
  const post = vi.spyOn(win, "postMessage").mockImplementation(() => {});
  const origin = "http://127.0.0.1:45133";
  const shortcut = vi.fn();
  const dragging = vi.fn();
  const connection = connectPhotoCraft(frame, origin, 7, {
    shortcut,
    dragging,
    download: vi.fn(),
  });
  const connecting = connection.connect();
  const dispatch = (
    source: MessageEventSource,
    site: string,
    seq: number,
    data: object,
  ) =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source,
        origin: site,
        data: { channel: "zora-photocraft-v1", sessionSeq: seq, ...data },
      }),
    );
  act(() => {
    dispatch(win, "http://127.0.0.1:45134", 7, { type: "ready" });
    dispatch(window, origin, 7, { type: "ready" });
    dispatch(win, origin, 8, { type: "ready" });
    dispatch(win, "http://127.0.0.1:45134", 7, {
      type: "shortcut",
      action: "save",
    });
  });
  expect(post).not.toHaveBeenCalled();
  expect(shortcut).not.toHaveBeenCalled();
  dispatch(win, origin, 7, { type: "ready" });
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ reqId: 1, action: "ready" }),
      origin,
      [],
    ),
  );
  dispatch(win, origin, 7, {
    type: "reply",
    reqId: 1,
    ok: true,
    meta: {
      capabilities: {
        protocolVersion: 1,
        documentBridge: true,
        generativeFill: true,
      },
    },
  });
  await connecting;
  dispatch(win, "http://127.0.0.1:45134", 7, {
    type: "pointer",
    dragging: true,
  });
  expect(dragging).not.toHaveBeenCalled();
  dispatch(win, origin, 7, { type: "pointer", dragging: true });
  expect(dragging).toHaveBeenCalledWith(true);
  const pending = connection.request("fillSnapshot");
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ reqId: 2, action: "fillSnapshot" }),
      origin,
      [],
    ),
  );
  const image = new ArrayBuffer(16);
  const mask = new ArrayBuffer(12);
  dispatch(win, origin, 7, {
    type: "reply",
    reqId: 2,
    ok: true,
    image,
    mask,
    meta: { fillToken: 5 },
  });
  await expect(pending).resolves.toEqual({
    image,
    mask,
    meta: { fillToken: 5 },
  });
  connection.close();
  frame.remove();
});

const fillStatus = {
  hasDocument: true,
  documentId: "DocId(1)",
  revision: 2,
  dirty: false,
  name: "fixture.png",
  width: 64,
  height: 48,
  selection: {
    bounds: [0, 0, 20, 20],
    screen: { x: 40, y: 40, width: 20, height: 20 },
    viewport: { x: 30, y: 30, width: 100, height: 100 },
    editing: false,
  },
};
const crop = { x: 0, y: 0, width: 32, height: 32 };
const fillToken = 7;
const jobId = "fill-job";

async function mountFill(status = fillStatus) {
  const { result } = renderHook(usePhotoCraft, { wrapper: PhotoCraftProvider });
  const request = vi.fn<PhotoCraftBridge["request"]>(async (action) => {
    if (action === "fillSnapshot")
      return {
        image: new ArrayBuffer(4),
        mask: new ArrayBuffer(4),
        meta: { ...fillStatus, fillToken, crop },
      };
    if (action === "status") return { meta: status };
    if (action === "applyFill")
      return { meta: { ...fillStatus, revision: 3, dirty: true } };
    return { meta: fillStatus };
  });
  const bridge = { request, connect: vi.fn(async () => {}), close: vi.fn() };
  await act(async () => {
    await result.current?.open({ newDocument: true });
  });
  const seq = result.current?.session?.seq;
  if (seq === undefined) throw new Error("Expected an open fill session");
  await act(async () => {
    await result.current?.attach(seq, bridge, {});
  });
  const iframe = document.createElement("iframe");
  const blur = vi.spyOn(iframe, "blur");
  const replyPng = new ArrayBuffer(8);
  submitFill.mockResolvedValue({ jobId });
  fetchFillResult.mockResolvedValue(replyPng);
  cancelJob.mockResolvedValue(undefined);
  fetchJob.mockResolvedValue({ job: { status: "succeeded" } });

  function start() {
    const session = result.current;
    if (!session?.session?.ready)
      throw new Error("Expected a ready fill session");
    const run = session.fillSelection(
      iframe,
      {
        binding: { connectionId: "fixture/image", modelId: "fixture-model" },
        prompt: "",
      },
      [],
    );
    expect(iframe.inert).toBe(true);
    expect(blur).toHaveBeenCalledOnce();
    return run;
  }

  function expectUnlocked() {
    expect(request).toHaveBeenCalledWith("fillFinish", { fillToken });
    expect(iframe.inert).toBe(false);
  }

  return { result, start, request, bridge, iframe, replyPng, expectUnlocked };
}

it.each([
  { phase: "queued", startsAt: 75_000 },
  { phase: "running", startsAt: 5_000 },
])(
  "keeps the iframe locked during a long $phase phase and applies the result at 90 seconds",
  async ({ startsAt }) => {
    vi.useFakeTimers();
    // AbortSignal.timeout uses native timers. Route its timers through Vitest as well.
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const timer = new AbortController();
      setTimeout(
        () => timer.abort(new DOMException("Timed out", "TimeoutError")),
        ms,
      );
      return timer.signal;
    });
    const session = await mountFill();
    const startTime = Date.now();
    fetchJob.mockImplementation(
      async (_token: string, _job: string, signal: AbortSignal) => {
        signal.throwIfAborted();
        const elapsed = Date.now() - startTime;
        return {
          job: {
            status:
              elapsed >= 90_000
                ? "succeeded"
                : elapsed >= startsAt
                  ? "running"
                  : "queued",
          },
        };
      },
    );

    let run: Promise<boolean> | undefined;
    await act(async () => {
      run = session.start();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(70_001);
    });
    expect(session.result.current?.session?.filling?.stage).toBe("running");
    expect(session.iframe.inert).toBe(true);
    expect(session.request).not.toHaveBeenCalledWith(
      "fillFinish",
      expect.anything(),
    );
    expect(cancelJob).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_400);
    });
    await expect(run).resolves.toBe(true);
    expect(session.request).toHaveBeenCalledWith(
      "applyFill",
      { fillToken, name: "生成式填充" },
      session.replyPng,
    );
    session.expectUnlocked();
    expect(cancelJob).not.toHaveBeenCalled();
    expect(submitFill).toHaveBeenCalledOnce();
  },
);

it("unlocks with the snapshot token after a terminal provider failure", async () => {
  const session = await mountFill();
  fetchJob.mockResolvedValue({
    job: { status: "failed", error_message: "生成失败" },
  });
  await act(async () => {
    await expect(session.start()).resolves.toBe(false);
  });
  session.expectUnlocked();
  expect(session.request).not.toHaveBeenCalledWith(
    "applyFill",
    expect.anything(),
    expect.anything(),
  );
  expect(session.result.current?.session?.fillMessage).toBe("生成失败");
});

it.each([
  { revision: 3, documentId: fillStatus.documentId },
  { revision: fillStatus.revision, documentId: "DocId(2)" },
])(
  "discards a result after the engine document or revision changes (%j)",
  async (status) => {
    const session = await mountFill({ ...fillStatus, ...status });
    await act(async () => {
      await expect(session.start()).resolves.toBe(false);
    });
    session.expectUnlocked();
    expect(session.request).not.toHaveBeenCalledWith(
      "applyFill",
      expect.anything(),
      expect.anything(),
    );
    expect(session.result.current?.session?.fillMessage).toContain(
      "文档版本已变更",
    );
  },
);

it.each(["cancel", "switch"] as const)(
  "unlocks the original frame and discards the late result on %s",
  async (action) => {
    const session = await mountFill();
    let deliver: (bytes: ArrayBuffer) => void = () => {};
    fetchFillResult.mockImplementation(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          deliver = resolve;
        }),
    );
    let run: Promise<boolean> | undefined;
    await act(async () => {
      run = session.start();
    });
    expect(fetchFillResult).toHaveBeenCalledOnce();

    let leaving: Promise<unknown> | undefined;
    if (action === "switch") {
      await act(async () => {
        leaving = session.result.current?.open({ newDocument: true });
      });
      fireEvent.click(screen.getByRole("button", { name: "取消生成并离开" }));
    } else {
      await act(async () => {
        leaving = session.result.current?.cancelFill();
      });
    }
    await waitFor(() =>
      expect(session.result.current?.session?.filling?.stage).toBe("canceling"),
    );
    const signal = fetchFillResult.mock.calls[0]?.[2];
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      deliver(session.replyPng);
      await expect(run).resolves.toBe(false);
    });
    expect(cancelJob).toHaveBeenCalledWith(expect.any(String), jobId);
    session.expectUnlocked();
    expect(session.request).not.toHaveBeenCalledWith(
      "applyFill",
      expect.anything(),
      expect.anything(),
    );
    if (action === "switch") {
      fireEvent.click(await screen.findByRole("button", { name: "放弃修改" }));
    }
    await act(async () => {
      await leaving;
    });
    if (action === "switch") {
      expect(session.bridge.close).toHaveBeenCalledOnce();
      expect(session.result.current?.session?.seq).toBe(2);
    }
  },
);
