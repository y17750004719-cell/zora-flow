import "@testing-library/jest-dom/vitest";
import { OpenPencilHost } from "@/components/editors/open-pencil-host";
import { hasOpenDialog } from "@/components/workflow/utils/dialog-shortcuts";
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { status, loadDocument, loadSource, keepDocument, connect } = vi.hoisted(
  () => ({
    status: vi.fn(),
    loadDocument: vi.fn(),
    loadSource: vi.fn(),
    keepDocument: vi.fn(),
    connect: vi.fn(),
  }),
);
vi.mock("@/lib/open-pencil/api", async (original) => ({
  ...(await original<typeof import("@/lib/open-pencil/api")>()),
  fetchOpenPencilStatus: status,
  fetchStandaloneOpenPencilWorkspace: async () => {
    throw new Error("Workspace unavailable in this fixture");
  },
  fetchOpenPencilDocument: loadDocument,
  fetchOpenPencilSource: loadSource,
  saveOpenPencilDocument: keepDocument,
}));
vi.mock("@/lib/open-pencil/bridge", async (original) => ({
  ...(await original<typeof import("@/lib/open-pencil/bridge")>()),
  connectOpenPencilDocument: connect,
}));
vi.mock("@open-pencil/embed", async (original) => ({
  ...(await original<typeof import("@open-pencil/embed")>()),
  connectOpenPencil: async () => ({
    open: async () => {},
    on: () => {},
    close: () => {},
  }),
}));
const origin = "http://127.0.0.1:41002";
const valid = { available: true, origin, url: `${origin}/` };

function Fixture({ restore }: { restore: () => void }) {
  const editor = useOpenPencil();
  if (!editor) throw new Error("Missing provider");
  return (
    <>
      <button
        type="button"
        onClick={() =>
          void editor.openOpenPencil({
            source: "sidebar",
            onAfterReturn: restore,
          })
        }
      >
        侧栏打开
      </button>
      <button
        type="button"
        onClick={() => {
          for (let i = 0; i < 100; i++)
            void editor.openOpenPencil({
              source: "node",
              nodeId: String(i),
              onAfterReturn: restore,
            });
        }}
      >
        卡片打开
      </button>
      <button type="button" onClick={() => editor.setChatRightInset(485)}>
        展开聊天
      </button>
      <button type="button" onClick={() => editor.setChatRightInset(0)}>
        收起聊天
      </button>
      <button type="button" onClick={() => editor.setChatResizing(true)}>
        拖动聊天
      </button>
      <textarea aria-label="聊天输入" />
      <OpenPencilHost />
    </>
  );
}

function mount() {
  const restore = vi.fn();
  const view = render(
    <OpenPencilProvider>
      <Fixture restore={restore} />
    </OpenPencilProvider>,
  );
  return { ...view, restore };
}

async function enter() {
  const frame = await screen.findByTitle<HTMLIFrameElement>("OpenPencil");
  act(() =>
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        origin,
        data: { openpencil: 1, event: "ready" },
      }),
    ),
  );
  return frame;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("loads lazily, merges entries and keeps one iframe until confirmed close", async () => {
  status.mockResolvedValue(valid);
  const { container, restore } = mount();
  expect(container.querySelector("iframe")).toBeNull();
  expect(status).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("卡片打开"));
  await screen.findByTitle("OpenPencil");
  await act(async () => {
    fireEvent.click(screen.getByText("侧栏打开"));
  });
  const frame = await enter();
  expect(status).toHaveBeenCalledOnce();
  expect(hasOpenDialog(null)).toBe(true);
  expect(frame.getAttribute("allow")).toContain(
    "local-fonts http://127.0.0.1:41002",
  );
  const url = new URL(frame.getAttribute("src") ?? "");
  expect(url.searchParams.get("embedder")).toBe(window.location.origin);
  expect(url.searchParams.get("zoraTheme")).toBe("1");
  fireEvent.click(screen.getByText("展开聊天"));
  expect(frame.parentElement?.parentElement).toHaveStyle({ right: "485px" });
  fireEvent.click(screen.getByText("拖动聊天"));
  expect(frame).toHaveClass("pointer-events-none");
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "聊天照常输入" },
  });
  expect(screen.getByRole("textbox")).toHaveValue("聊天照常输入");
  fireEvent.click(screen.getByText("收起聊天"));
  expect(frame.parentElement?.parentElement).toHaveStyle({ right: "0px" });
  const back = screen.getByRole("button", { name: "返回画布" });
  expect(back).toHaveAttribute("title", "返回画布");
  expect(back.parentElement?.textContent).toBe("");
  fireEvent.click(back);
  expect(restore).toHaveBeenCalledOnce();
  expect(frame.parentElement?.parentElement).toHaveClass("invisible");
  expect(hasOpenDialog(null)).toBe(false);
  fireEvent.click(screen.getByText("侧栏打开"));
  await waitFor(() =>
    expect(frame.parentElement?.parentElement).not.toHaveClass("invisible"),
  );
  expect(container.querySelector("iframe")).toBe(frame);
  expect(container.querySelectorAll("iframe")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "关闭编辑器并释放内存" }));
  expect(await screen.findByRole("dialog")).toHaveTextContent(
    "关闭 OpenPencil 并释放内存？",
  );
  fireEvent.click(screen.getByRole("button", { name: "关闭编辑器" }));
  await waitFor(() => expect(container.querySelector("iframe")).toBeNull());
});

it("shows missing bundle recovery and can retry", async () => {
  status
    .mockResolvedValueOnce({ available: false, reason: "missing_bundle" })
    .mockResolvedValue(valid);
  mount();
  fireEvent.click(screen.getByText("侧栏打开"));
  expect(await screen.findByRole("alert")).toHaveTextContent("资源缺失");
  expect(screen.getByRole("button", { name: "返回画布" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await enter();
  expect(status).toHaveBeenCalledTimes(2);
});

it("drops a frame that fails to signal readiness in 15 seconds", async () => {
  vi.useFakeTimers();
  status.mockResolvedValue(valid);
  const { container } = mount();
  await act(async () => {
    fireEvent.click(screen.getByText("侧栏打开"));
  });
  expect(container.querySelector("iframe")).toBeTruthy();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15000);
  });
  expect(screen.getByRole("alert")).toHaveTextContent("加载超时");
  expect(container.querySelector("iframe")).toBeNull();
});

const design = (id: string, revision = 1): OpenPencilDocument => ({
  id,
  projectId: "project",
  appId: "open-pencil",
  title: id,
  sourceAssetId: "source",
  previewAssetId: null,
  previewRevision: revision,
  revision,
  editorVersion: "v0.19.0",
  updatedAt: "2026-12-31T08:00:00.000Z",
});

function ProjectFixture() {
  const editor = useOpenPencil();
  if (!editor) throw new Error("Missing provider");
  const open = (id: string) =>
    editor.openOpenPencil({
      source: "node",
      nodeId: id,
      documentId: id,
      resolveDocument: async () => ({
        projectId: "project",
        canvasId: "canvas",
        nodeId: id,
        documentId: id,
        accessToken: "local",
        onDocument: vi.fn(),
        onCopy: vi.fn(),
      }),
    });
  return (
    <>
      <button type="button" onClick={() => void open("doc-a")}>
        文档 A
      </button>
      <button type="button" onClick={() => void open("doc-b")}>
        文档 B
      </button>
      <button type="button" onClick={() => void editor.openStandalone()}>
        独立模式
      </button>
      <OpenPencilHost />
    </>
  );
}

function mountProject() {
  status.mockResolvedValue({
    ...valid,
    version: "v0.19.0",
    upstreamCommit: "67542b8ea4c1311acab0dc5c2ff3a8d8a0c34294",
  });
  loadDocument.mockImplementation(async (_token, id) => design(id));
  loadSource.mockResolvedValue({ bytes: new Blob(["source"]), revision: 1 });
  return render(
    <OpenPencilProvider>
      <ProjectFixture />
    </OpenPencilProvider>,
  );
}

type EditorCallbacks = Parameters<
  typeof import("@/lib/open-pencil/bridge").connectOpenPencilDocument
>[2];

it("locks switching while saving, preserves re-edits, and rejects stale iframe saves", async () => {
  const close = vi.fn();
  connect.mockResolvedValue({ close, export: vi.fn() });
  let finish: (value: OpenPencilDocument) => void = () => {
    throw new Error("Save has not started");
  };
  keepDocument.mockImplementation(
    () =>
      new Promise<OpenPencilDocument>((resolve) => {
        finish = resolve;
      }),
  );
  mountProject();
  fireEvent.click(screen.getByText("文档 A"));
  const frameA = await screen.findByTitle("OpenPencil");
  await waitFor(() => expect(connect).toHaveBeenCalledOnce());
  const a = connect.mock.calls[0]?.[2] as EditorCallbacks;
  const aFile = new File(["A"], "doc-a.fig");
  let save: object | Promise<object | undefined> | undefined;
  act(() => {
    a.edited(true);
    save = a.save({ file: aFile });
  });
  expect(
    screen.getByRole("button", { name: "关闭编辑器并释放内存" }),
  ).toBeDisabled();
  fireEvent.click(screen.getByText("文档 B"));
  expect(connect).toHaveBeenCalledOnce();
  await act(async () => {
    a.edited(true);
    finish(design("doc-a", 2));
    await save;
    a.edited(false);
  });
  expect(screen.getByRole("img", { name: "未保存" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "返回画布" }));
  fireEvent.click(screen.getByText("文档 A"));
  await waitFor(() =>
    expect(frameA.parentElement?.parentElement).not.toHaveClass("invisible"),
  );
  expect(connect).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByText("文档 B"));
  expect(await screen.findByRole("dialog")).toHaveTextContent(
    "设计稿有未保存的修改",
  );
  fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
  await waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
  const frameB = screen.getByTitle("OpenPencil");
  expect(frameB).not.toBe(frameA);
  expect(frameA.isConnected).toBe(false);
  expect(close).toHaveBeenCalled();
  await expect(a.save({ file: aFile })).rejects.toThrow("中止");
  const b = connect.mock.calls[1]?.[2] as typeof a;
  await act(async () => {
    await expect(b.save({ file: aFile })).rejects.toThrow("中止");
  });
  expect(screen.getByRole("alert")).toHaveTextContent("已中止自动回写");
  await expect(b.save({ file: new File(["B"], "doc-b.fig") })).rejects.toThrow(
    "中止",
  );
  expect(keepDocument).toHaveBeenCalledOnce();
});

describe("saving before leaving", () => {
  const file = new File(["A"], "doc-a.fig");
  const exportFile = vi.fn<() => Promise<File>>();
  let callbacks: EditorCallbacks;
  let frame: HTMLIFrameElement;

  beforeEach(async () => {
    exportFile.mockResolvedValue(file);
    connect.mockResolvedValue({ close: vi.fn(), export: exportFile });
    keepDocument.mockResolvedValue(design("doc-a", 2));
    mountProject();
    fireEvent.click(screen.getByText("文档 A"));
    frame = await screen.findByTitle<HTMLIFrameElement>("OpenPencil");
    await waitFor(() => expect(connect).toHaveBeenCalledOnce());
    callbacks = connect.mock.calls[0]?.[2] as EditorCallbacks;
    act(() => callbacks.edited(true));
  });

  it("saves and switches even when the editor emits no clean signal", async () => {
    fireEvent.click(screen.getByText("文档 B"));
    fireEvent.click(await screen.findByRole("button", { name: "保存后继续" }));
    await waitFor(() => expect(connect).toHaveBeenCalledTimes(2));
    expect(frame.isConnected).toBe(false);
    expect(keepDocument).toHaveBeenCalledWith(
      "local",
      "doc-a",
      expect.objectContaining({ baseRevision: 1 }),
      file,
      expect.any(AbortSignal),
    );
  });

  it.each(["export", "write", "conflict"])(
    "keeps the current dirty session when interrupted during %s",
    async (stage) => {
      if (stage === "export")
        exportFile.mockImplementationOnce(async () => {
          callbacks.edited(true);
          return file;
        });
      if (stage === "write")
        keepDocument.mockImplementationOnce(async () => {
          callbacks.edited(true);
          return design("doc-a", 2);
        });
      if (stage === "conflict")
        keepDocument.mockRejectedValueOnce(
          new OpenPencilConflictError(2, "版本冲突"),
        );

      fireEvent.click(screen.getByText("文档 B"));
      const save = await screen.findByRole("button", { name: "保存后继续" });
      await act(async () => {
        fireEvent.click(save);
      });
      expect(keepDocument).toHaveBeenCalledOnce();
      expect(connect).toHaveBeenCalledOnce();
      expect(screen.getByTitle("OpenPencil")).toBe(frame);
      expect(screen.getByRole("img", { name: "未保存" })).toBeVisible();
    },
  );
});

it.each([false, true])(
  "confirms a switch from standalone (hidden: %s) and keeps it on cancel",
  async (hidden) => {
    connect.mockResolvedValue({ close: vi.fn(), export: vi.fn() });
    mountProject();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("blank template")),
    );
    fireEvent.click(screen.getByText("独立模式"));
    const frame = await enter();
    await waitFor(() =>
      expect(screen.queryByText("正在加载 OpenPencil…")).toBeNull(),
    );
    if (hidden)
      fireEvent.click(screen.getByRole("button", { name: "返回画布" }));

    fireEvent.click(screen.getByText("文档 A"));
    expect(await screen.findByRole("dialog")).toHaveTextContent("未导出的草图");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByTitle("OpenPencil")).toBe(frame);
    expect(loadDocument).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("文档 A"));
    fireEvent.click(await screen.findByRole("button", { name: "关闭编辑器" }));
    await waitFor(() => expect(connect).toHaveBeenCalledOnce());
    expect(screen.getByTitle("OpenPencil")).not.toBe(frame);
    expect(frame.isConnected).toBe(false);
  },
);
