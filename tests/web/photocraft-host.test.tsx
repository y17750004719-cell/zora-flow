import "@testing-library/jest-dom/vitest";
import { PhotoCraftHost } from "@/components/editors/photocraft-host";
import { connectPhotoCraft } from "@/lib/photocraft/bridge";
import {
  PhotoCraftProvider,
  usePhotoCraft,
} from "@/lib/photocraft/photocraft-context";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const { releaseOpenPencil, fetchStatus } = vi.hoisted(() => ({
  releaseOpenPencil: vi.fn(async () => true),
  fetchStatus: vi.fn(async () => new URL("http://127.0.0.1:45133/")),
}));
vi.mock("@/lib/open-pencil/open-pencil-context", () => ({
  useOpenPencil: () => ({ releaseForEditorSwitch: releaseOpenPencil }),
}));
vi.mock("@/lib/photocraft/api", () => ({ fetchPhotoCraftStatus: fetchStatus }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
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
  const connection = connectPhotoCraft(frame, origin, 7, {
    shortcut,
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
        generativeFill: false,
      },
    },
  });
  await connecting;
  connection.close();
  frame.remove();
});
