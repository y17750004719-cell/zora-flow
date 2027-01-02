// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import WorkflowPage from "@/app/workflow/page";
import { OpenPencilHost } from "@/components/editors/open-pencil-host";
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
import { createPortal } from "react-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { workspaceRequest, loadCanvas, push, searchParams } = vi.hoisted(() => ({
  workspaceRequest: vi.fn(),
  loadCanvas: vi.fn(),
  push: vi.fn(),
  searchParams: new URLSearchParams({ id: "canvas" }),
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => searchParams,
}));
vi.mock("@/components/app-shell", async () => {
  const { createContext } = await import("react");
  return {
    BeforeLeaveContext: createContext<{
      current: (() => Promise<void>) | null;
    } | null>(null),
  };
});
vi.mock("@/components/workflow/workflow-canvas", () => ({
  WorkflowCanvasView: () => <output>画布已打开</output>,
}));
vi.mock("@/lib/midjourney-api", () => ({
  midjourneyRequest: async () => ({ connections: [] }),
}));
vi.mock("@/lib/server-api", () => ({
  fetchWorkflowCanvas: loadCanvas,
  fetchProject: async () => ({ project: { name: "Canvas" } }),
  fetchImageModels: async () => ({ models: [] }),
  fetchVideoModels: async () => ({ models: [] }),
  fetchModels: async () => ({ models: [] }),
  fetchWorkspaceSettings: async () => ({ settings: {} }),
  imageActionsChannel: "image-actions",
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
  fetchStandaloneOpenPencilWorkspace: workspaceRequest,
}));
vi.mock("@open-pencil/embed", () => ({
  connectOpenPencil: async () => ({
    open: async () => {},
    on: () => {},
    close: () => {},
  }),
}));
vi.mock("@/components/chat-sidebar-runtime", () => ({
  ChatSidebar: ({
    canvasId,
    dockOwner,
  }: { canvasId: string; dockOwner: string }) => {
    const editor = useOpenPencil();
    return editor?.status === "open" &&
      editor.chatDockOwner === dockOwner &&
      editor.chatDockHost
      ? createPortal(<output>助手 {canvasId}</output>, editor.chatDockHost)
      : null;
  },
}));

class Socket {
  static OPEN = 1;
  static sockets = new Set<Socket>();
  static peak = 0;
  readyState = Socket.OPEN;
  constructor() {
    Socket.sockets.add(this);
    Socket.peak = Math.max(Socket.peak, Socket.sockets.size);
  }
  close() {
    Socket.sockets.delete(this);
  }
}

let editor: NonNullable<ReturnType<typeof useOpenPencil>>;
function Controls() {
  const controller = useOpenPencil();
  if (!controller) throw new Error("Missing OpenPencilProvider");
  editor = controller;
  return (
    <button type="button" onClick={() => void controller.openStandalone()}>
      打开草图
    </button>
  );
}
const view = (workflow: boolean) => (
  <OpenPencilProvider>
    <Controls />
    {workflow && <WorkflowPage />}
    <OpenPencilHost />
  </OpenPencilProvider>
);
const workspace = {
  projectId: "studio",
  canvasId: "studio-canvas",
  projectName: "OpenPencil 工作台",
  slug: "open-pencil-studio",
};

beforeEach(() => {
  vi.stubGlobal("WebSocket", Socket);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("blank template")),
  );
  Socket.peak = 0;
  workspaceRequest.mockResolvedValue(workspace);
  loadCanvas.mockResolvedValue({
    canvas: { id: "canvas", projectId: "project", name: "Canvas" },
  });
});
afterEach(() => {
  cleanup();
  expect(Socket.sockets.size).toBe(0);
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("hands the real WebSocket hook from the standalone host to the workflow page and back without overlap", async () => {
  const rendered = render(view(false));
  fireEvent.click(screen.getByRole("button", { name: "打开草图" }));
  expect(await screen.findByText("助手 studio-canvas")).toBeVisible();
  expect(editor.chatDockHost).toContainElement(
    screen.getByText("助手 studio-canvas"),
  );
  const [standalone] = Socket.sockets;
  if (!standalone) throw new Error("Missing standalone socket");
  rendered.rerender(view(true));
  expect(await screen.findByText("画布已打开")).toBeVisible();
  await waitFor(() => expect(Socket.sockets.size).toBe(1));
  expect(Socket.sockets.has(standalone)).toBe(false);
  expect(screen.queryByText("助手 studio-canvas")).toBeNull();
  const [workflow] = Socket.sockets;
  if (!workflow) throw new Error("Missing workflow socket");
  rendered.rerender(view(false));
  expect(await screen.findByText("助手 studio-canvas")).toBeVisible();
  expect(Socket.sockets.has(workflow)).toBe(false);
  expect(Socket.peak).toBe(1);

  const [background] = Socket.sockets;
  if (!background) throw new Error("Missing background socket");
  act(() => editor.hideOpenPencil());
  expect(Socket.sockets.has(background)).toBe(true);
  act(() => {
    void editor.closeOpenPencil();
  });
  fireEvent.click(await screen.findByRole("button", { name: "关闭编辑器" }));
  await waitFor(() => expect(Socket.sockets.size).toBe(0));
});

it("opens the editor without a ToastProvider and retries the assistant workspace after an error", async () => {
  workspaceRequest.mockRejectedValueOnce(new Error("工作台暂不可用"));
  render(view(false));
  fireEvent.click(screen.getByRole("button", { name: "打开草图" }));
  const retry = await screen.findByRole("button", { name: "重试连接助手" });
  expect(Socket.sockets.size).toBe(0);
  expect(editor.status).toBe("open");
  fireEvent.click(retry);
  expect(await screen.findByText("助手 studio-canvas")).toBeVisible();
  expect(Socket.sockets.size).toBe(1);
});

it.each([true, false])(
  "reopens a hidden draft in the destination scope (starts on workflow: %s)",
  async (startsOnWorkflow) => {
    const rendered = render(view(startsOnWorkflow));
    const open = () =>
      fireEvent.click(screen.getByRole("button", { name: "打开草图" }));
    open();
    await waitFor(() =>
      expect(editor.session).toMatchObject({
        kind: "standalone",
        canvasId: startsOnWorkflow ? "canvas" : undefined,
      }),
    );
    await waitFor(() => expect(editor.status).toBe("open"));
    const old = editor.session?.seq;
    act(() => editor.hideOpenPencil());
    expect(editor.status).toBe("hidden-alive");

    rendered.rerender(view(!startsOnWorkflow));
    await waitFor(() => expect(editor.hasExternalChat).toBe(!startsOnWorkflow));
    open();
    await waitFor(() => expect(editor.status).toBe("open"));
    expect(editor.session).toMatchObject({
      kind: "standalone",
      canvasId: startsOnWorkflow ? undefined : "canvas",
    });
    expect(editor.session?.seq).not.toBe(old);

    if (startsOnWorkflow)
      expect(await screen.findByText("助手 studio-canvas")).toBeVisible();
    else
      expect(screen.queryByText("助手 studio-canvas")).not.toBeInTheDocument();
    await waitFor(() => expect(Socket.sockets.size).toBe(1));
    expect(Socket.peak).toBe(1);
  },
);
