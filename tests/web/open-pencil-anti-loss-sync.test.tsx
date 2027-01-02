// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { OpenPencilHost } from "@/components/editors/open-pencil-host";
import { OpenPencilConflictError } from "@/lib/open-pencil/api";
import {
  OpenPencilProvider,
  useOpenPencil,
} from "@/lib/open-pencil/open-pencil-context";
import { ApiApplicationError } from "@/lib/server-api/client";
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

const {
  fetchDocument,
  fetchSource,
  keep,
  copy,
  connect,
  connectDraft,
  create,
  fetchWorkspace,
} = vi.hoisted(() => ({
  fetchDocument: vi.fn(),
  fetchSource: vi.fn(),
  keep: vi.fn(),
  copy: vi.fn(),
  connect: vi.fn(),
  connectDraft: vi.fn(),
  create: vi.fn(),
  fetchWorkspace: vi.fn(),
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
  fetchStandaloneOpenPencilWorkspace: fetchWorkspace,
  createOpenPencilDocument: create,
}));
vi.mock("@/components/chat-sidebar-runtime", () => ({
  ChatSidebar: () => null,
}));
vi.mock("@open-pencil/embed", () => ({ connectOpenPencil: connectDraft }));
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
  fetchWorkspace.mockRejectedValue(new Error("No studio in canvas fixture"));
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
  vi.unstubAllGlobals();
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

let draftEdited: (event: { edited: boolean }) => void;
function stubDraftEditor() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("blank")),
  );
  connectDraft.mockResolvedValue({
    close: vi.fn(),
    open: vi.fn(),
    export: exportFile,
    on: (_event: string, callback: typeof draftEdited) => {
      draftEdited = callback;
    },
  });
}
async function openStandaloneDraft() {
  await act(async () => {
    await controller.closeOpenPencil();
  });
  const workspace = {
    projectId: "project",
    canvasId: "studio-canvas",
    projectName: "OpenPencil 工作台",
    slug: "open-pencil-studio",
  };
  fetchWorkspace.mockResolvedValue(workspace);
  stubDraftEditor();
  await act(async () => {
    await controller.openStandalone();
  });
  await waitFor(() => expect(controller.status).toBe("open"));
  await waitFor(() =>
    expect(controller.standaloneWorkspace).toMatchObject(workspace),
  );
  return workspace;
}

it("automatically opens a clean empty standalone draft, then reloads its updated revision", async () => {
  await openStandaloneDraft();
  const remote = (revision: number, canvasId = "studio-canvas") => {
    fetchSource.mockResolvedValue({ bytes: new Blob(["remote"]), revision });
    act(() =>
      controller.handleRemoteDocumentUpdated(
        design(revision, "remote"),
        canvasId,
      ),
    );
  };
  remote(1, "another-canvas");
  expect(controller.session?.kind).toBe("standalone");
  remote(1);
  await waitFor(() =>
    expect(controller.session).toMatchObject({
      kind: "project-document",
      document: { id: "remote", revision: 1 },
    }),
  );
  await waitFor(() => expect(controller.status).toBe("open"));
  remote(2);
  await waitFor(() =>
    expect(controller.session).toMatchObject({
      kind: "project-document",
      document: { id: "remote", revision: 2 },
    }),
  );
  await waitFor(() => expect(controller.status).toBe("open"));
  expect(
    controller.getActiveDesignDocument(
      controller.session?.seq,
      "another-canvas",
    ),
  ).toBeUndefined();
});

it("keeps unsaved standalone bytes until the user chooses how to switch", async () => {
  await openStandaloneDraft();
  act(() => draftEdited({ edited: true }));
  const originalFrame = iframe();
  act(() =>
    controller.handleRemoteDocumentUpdated(
      design(1, "remote"),
      "studio-canvas",
    ),
  );
  expect(iframe()).toBe(originalFrame);
  expect(controller.session).toMatchObject({
    kind: "standalone",
    dirty: true,
    remoteDocumentPending: { id: "remote" },
  });
  create.mockResolvedValue(design(1, "saved-sketch"));
  act(() => {
    void controller.resolveRemoteDraft("switch");
  });
  expect(await screen.findByRole("dialog")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "保存后继续" }));
  await waitFor(() =>
    expect(controller.session).toMatchObject({
      kind: "project-document",
      document: { id: "remote" },
    }),
  );
  expect(create).toHaveBeenCalledWith(
    "local",
    "project",
    file,
    "studio-canvas",
    expect.any(AbortSignal),
  );
});

it("exports before send, waits for the replacement frame, and consumes its promotion once", async () => {
  await openStandaloneDraft();
  act(() => draftEdited({ edited: true }));
  const seq = controller.session?.seq;
  const originalFrame = iframe();
  create.mockImplementation(async () => {
    expect(originalFrame.inert).toBe(true);
    return design(1, "promoted");
  });
  let done: Promise<void> | undefined;
  act(() => {
    done = controller.flushDirtyBeforeSend();
  });
  await waitFor(() =>
    expect(controller.session?.kind).toBe("project-document"),
  );
  await waitFor(() => expect(controller.status).toBe("open"));
  if (!done) throw new Error("Send did not start");
  await done;
  expect(iframe()).not.toBe(originalFrame);
  expect(
    controller.getActiveDesignDocument(seq, "studio-canvas"),
  ).toMatchObject({ documentId: "promoted", revision: 1 });
  expect(() =>
    controller.getActiveDesignDocument(seq, "studio-canvas"),
  ).toThrow("当前设计稿已切换");
  expect(
    controller.getActiveDesignDocument(controller.session?.seq, "wrong-canvas"),
  ).toBeUndefined();
});

it("retries a deleted studio once and blocks an old chat from sending to the replacement workspace", async () => {
  const workspace = await openStandaloneDraft();
  act(() => draftEdited({ edited: true }));
  const seq = controller.session?.seq;
  create
    .mockRejectedValueOnce(
      new ApiApplicationError("design_document_not_found", "missing", 404),
    )
    .mockResolvedValueOnce({
      ...design(1, "promoted"),
      projectId: "replacement",
    });
  fetchWorkspace.mockResolvedValue({
    ...workspace,
    projectId: "replacement",
    canvasId: "replacement-canvas",
  });
  let done: Promise<void> | undefined;
  act(() => {
    done = controller.flushDirtyBeforeSend();
  });
  await waitFor(() =>
    expect(controller.session).toMatchObject({
      kind: "project-document",
      binding: { canvasId: "replacement-canvas" },
    }),
  );
  await waitFor(() => expect(controller.status).toBe("open"));
  if (!done) throw new Error("Send did not start");
  await done;
  expect(create.mock.calls.map((call) => [call[1], call[3]])).toEqual([
    ["project", "studio-canvas"],
    ["replacement", "replacement-canvas"],
  ]);
  expect(() =>
    controller.getActiveDesignDocument(seq, "studio-canvas"),
  ).toThrow("助手已切换工作区");
  expect(
    controller.getActiveDesignDocument(
      controller.session?.seq,
      "replacement-canvas",
    ),
  ).toMatchObject({ documentId: "promoted" });
});

it.each([false, true])(
  "uses the canvas binding for an assistant-created document (dirty draft: %s)",
  async (dirty) => {
    await act(async () => {
      await controller.closeOpenPencil();
    });
    let unregister: (() => void) | undefined;
    act(() => {
      unregister = controller.registerExternalChat("canvas", {
        projectId: "project",
      });
    });
    const bindDocument = vi.fn((nodeId: string, documentId: string) => ({
      nodeId,
      documentId,
      canvasId: "canvas",
      projectId: "project",
      accessToken: "canvas-token",
      onCopy: addCopy,
      onDocument: updateCard,
    }));
    controller.canvasEntry.current = (entry) => ({ ...entry, bindDocument });
    const changed = vi.fn();
    window.addEventListener("zora:project-tree", changed);
    try {
      stubDraftEditor();
      await act(async () => {
        await controller.openStandalone();
      });
      await waitFor(() => expect(controller.status).toBe("open"));
      if (dirty) act(() => draftEdited({ edited: true }));
      act(() => controller.handleRemoteDocumentUpdated(design(1), "canvas"));
      if (dirty) {
        expect(controller.session).toMatchObject({
          kind: "standalone",
          dirty: true,
        });
        act(() => {
          void controller.resolveRemoteDraft("switch");
        });
        fireEvent.click(
          await screen.findByRole("button", { name: "放弃草图" }),
        );
      }
      await waitFor(() =>
        expect(controller.session).toMatchObject({
          kind: "project-document",
          binding: { canvasId: "canvas", accessToken: "canvas-token" },
        }),
      );
      await waitFor(() => expect(controller.status).toBe("open"));
      expect(bindDocument).toHaveBeenCalledWith("open-pencil-draft", "draft");
      markDirty();
      keep.mockResolvedValue(design(2));
      await act(() => controller.flushDirtyBeforeSend());
      expect(updateCard).toHaveBeenCalledWith(design(2));
      expect(changed).toHaveBeenCalledTimes(1);

      copy.mockResolvedValue(design(1, "copy"));
      await act(() => controller.copyDocument());
      expect(addCopy).toHaveBeenCalledWith(design(1, "copy"));
      expect(changed).toHaveBeenCalledTimes(2);
    } finally {
      window.removeEventListener("zora:project-tree", changed);
      act(() => unregister?.());
    }
  },
);
