// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { OpenPencilHost } from "@/components/editors/open-pencil-host";
import { OpenPencilConflictError } from "@/lib/open-pencil/api";
import {
  OpenPencilProvider,
  useOpenPencil,
} from "@/lib/open-pencil/open-pencil-context";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { OpenPencilDocument } from "@zora/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { fetchDocument, fetchSource, keep, copy, connect } = vi.hoisted(() => ({
  fetchDocument: vi.fn(),
  fetchSource: vi.fn(),
  keep: vi.fn(),
  copy: vi.fn(),
  connect: vi.fn(),
}));
vi.mock("@/lib/open-pencil/api", async (original) => ({
  ...(await original<typeof import("@/lib/open-pencil/api")>()),
  fetchOpenPencilStatus: async () => ({
    available: true,
    origin: "http://127.0.0.1:41002",
    url: "http://127.0.0.1:41002/",
    version: "v0.19.0",
    upstreamCommit: "67542b8ea4c1311acab0dc5c2ff3a8d8a0c34294",
  }),
  fetchOpenPencilDocument: fetchDocument,
  fetchOpenPencilSource: fetchSource,
  saveOpenPencilDocument: keep,
  copyOpenPencilDocument: copy,
}));
vi.mock("@/lib/open-pencil/bridge", async (original) => ({
  ...(await original<typeof import("@/lib/open-pencil/bridge")>()),
  connectOpenPencilDocument: connect,
}));

function design(revision: number, id = "draft"): OpenPencilDocument {
  return {
    id,
    projectId: "project",
    title: "海报",
    revision,
    previewRevision: revision,
    previewAssetId: `preview-${revision}`,
    appId: "open-pencil",
    sourceAssetId: `source-${revision}`,
    editorVersion: "0.19.0",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

let controller: NonNullable<ReturnType<typeof useOpenPencil>>;
const updateCard = vi.fn();
const addCopy = vi.fn();
const exportFile = vi.fn();
const file = new File(["fig"], "draft.fig");

function Fixture() {
  const editor = useOpenPencil();
  if (!editor) throw new Error("Missing provider");
  controller = editor;
  return (
    <>
      <button
        type="button"
        onClick={() =>
          void editor.openOpenPencil({
            source: "node",
            nodeId: "node",
            documentId: "draft",
            resolveDocument: async () => ({
              projectId: "project",
              canvasId: "canvas",
              nodeId: "node",
              documentId: "draft",
              accessToken: "local",
              onDocument: updateCard,
              onCopy: addCopy,
            }),
          })
        }
      >
        打开
      </button>
      <input aria-label="聊天草稿" />
      <OpenPencilHost />
    </>
  );
}

const markDirty = () => {
  const callbacks = connect.mock.lastCall?.[2] as {
    edited: (dirty: boolean) => void;
  };
  act(() => callbacks.edited(true));
};
const receive = (revision: number) => {
  fetchSource.mockResolvedValue({ bytes: new Blob(["updated"]), revision });
  act(() => controller.handleRemoteDocumentUpdated(design(revision)));
};
const open = () =>
  fireEvent.click(screen.getByRole("button", { name: "打开" }));
const iframe = () => screen.getByTitle<HTMLIFrameElement>("OpenPencil");

beforeEach(async () => {
  fetchDocument.mockResolvedValue(design(1));
  fetchSource.mockResolvedValue({ bytes: new Blob(["initial"]), revision: 1 });
  exportFile.mockResolvedValue(file);
  connect.mockResolvedValue({ close: vi.fn(), export: exportFile });
  render(
    <OpenPencilProvider>
      <Fixture />
    </OpenPencilProvider>,
  );
  open();
  await waitFor(() => expect(controller.status).toBe("open"));
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("exports dirty bytes before sending and reads the saved revision", async () => {
  markDirty();
  keep.mockResolvedValue(design(2));
  await act(() => controller.flushDirtyBeforeSend());
  expect(exportFile).toHaveBeenCalledOnce();
  expect(keep).toHaveBeenCalledWith(
    "local",
    "draft",
    expect.objectContaining({ baseRevision: 1 }),
    file,
    expect.any(AbortSignal),
  );
  expect(controller.getActiveDesignDocument()).toEqual({
    mode: "project-document",
    documentId: "draft",
    revision: 2,
    title: "海报",
  });
});

it.each(["export", "conflict", "new edit"])(
  "blocks sending and preserves the frame on %s",
  async (failure) => {
    const before = iframe();
    markDirty();
    if (failure === "export")
      exportFile.mockRejectedValueOnce(new Error("导出失败"));
    if (failure === "conflict") {
      keep.mockRejectedValueOnce(new OpenPencilConflictError(2, "版本冲突"));
      fetchDocument.mockResolvedValue(design(2));
    }
    if (failure === "new edit")
      keep.mockImplementationOnce(async () => {
        markDirty();
        return design(2);
      });
    await act(async () => {
      await expect(controller.flushDirtyBeforeSend()).rejects.toThrow();
    });
    expect(iframe()).toBe(before);
    expect(controller.getActiveDesignDocument).toThrow("设计稿有待保存");
    expect(screen.getByRole("img", { name: "未保存" })).toBeVisible();
  },
);

it("opens the newer revision without taking focus or echoing the card as a local edit", async () => {
  const before = iframe();
  const draft = screen.getByRole("textbox");
  draft.focus();
  receive(2);
  await waitFor(() => expect(controller.status).toBe("open"));
  expect(iframe()).not.toBe(before);
  expect(draft).toHaveFocus();
  expect(updateCard).toHaveBeenCalledExactlyOnceWith(design(1));
  expect(controller.getActiveDesignDocument()).toMatchObject({ revision: 2 });
});

it("stays hidden until reopened and then opens the latest revision", async () => {
  const before = iframe();
  act(() => controller.hideOpenPencil());
  receive(3);
  expect(updateCard).toHaveBeenCalledExactlyOnceWith(design(1));
  expect(iframe()).toBe(before);
  open();
  await waitFor(() => expect(controller.status).toBe("open"));
  expect(iframe()).not.toBe(before);
  expect(controller.getActiveDesignDocument()).toMatchObject({ revision: 3 });
});

it("keeps conflicting manual edits and can copy them before loading the newer revision", async () => {
  markDirty();
  const before = iframe();
  act(() => controller.hideOpenPencil());
  receive(2);
  open();
  await waitFor(() => expect(controller.status).toBe("open"));
  await act(() => controller.resolveRemoteConflict("keep"));
  expect(iframe()).toBe(before);
  expect(controller.session).toMatchObject({
    dirty: true,
    remoteConflictDismissed: true,
  });
  copy.mockResolvedValue(design(1, "copy"));
  await act(() => controller.resolveRemoteConflict("show"));
  await act(() => controller.resolveRemoteConflict("copy"));
  await waitFor(() => expect(controller.status).toBe("open"));
  expect(iframe()).not.toBe(before);
  expect(addCopy).toHaveBeenCalledWith(design(1, "copy"));
  expect(controller.getActiveDesignDocument()).toMatchObject({ revision: 2 });
});
