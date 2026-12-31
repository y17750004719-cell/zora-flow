import {
  assertOpenPencilSaveTarget,
  connectOpenPencilDocument,
} from "@/lib/open-pencil/bridge";
import { supportsOpenPencilDocuments } from "@/lib/open-pencil/capabilities";
import type { OpenPencilStatusResponse } from "@zora/shared";
import { afterEach, expect, it, vi } from "vitest";

const connect = vi.hoisted(() => vi.fn());
vi.mock("@open-pencil/embed", () => ({ connectOpenPencil: connect }));
afterEach(() => {
  connect.mockReset();
});

it("requires the exact runtime and both parts of the save target", () => {
  const status: OpenPencilStatusResponse = {
    available: true,
    version: "v0.19.0",
    upstreamCommit: "67542b8ea4c1311acab0dc5c2ff3a8d8a0c34294",
    origin: "http://127.0.0.1:43132",
    url: "http://127.0.0.1:43132/",
  };
  expect(supportsOpenPencilDocuments(status)).toBe(true);
  expect(supportsOpenPencilDocuments({ ...status, version: "v0.20.0" })).toBe(
    false,
  );
  expect(
    supportsOpenPencilDocuments({ ...status, upstreamCommit: "other" }),
  ).toBe(false);
  const file = new File(["a"], "A.fig");
  expect(() => assertOpenPencilSaveTarget(1, 1, file, "A.fig")).not.toThrow();
  expect(() => assertOpenPencilSaveTarget(1, 2, file, "A.fig")).toThrow("中止");
  expect(() => assertOpenPencilSaveTarget(1, 1, file, "B.fig")).toThrow("中止");
});

it("subscribes before the session's only open and closes on a failed open", async () => {
  const signal = new AbortController().signal;
  const editor = {
    on: vi.fn(),
    open: vi.fn().mockRejectedValue(new Error("invalid file")),
    close: vi.fn(),
  };
  connect.mockResolvedValue(editor);
  const frame = document.createElement("iframe");
  const file = new File(["a"], "A.fig");
  const options = { signal, edited: vi.fn(), opened: vi.fn(), save: vi.fn() };
  await expect(connectOpenPencilDocument(frame, file, options)).rejects.toThrow(
    "invalid file",
  );
  expect(connect).toHaveBeenCalledWith(
    frame,
    expect.objectContaining({ signal }),
  );
  expect(editor.on.mock.invocationCallOrder[1]).toBeLessThan(
    editor.open.mock.invocationCallOrder[0] ?? 0,
  );
  expect(editor.open).toHaveBeenCalledExactlyOnceWith(file, { save: true });
  expect(editor.close).toHaveBeenCalledOnce();
});
