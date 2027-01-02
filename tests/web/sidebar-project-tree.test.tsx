import "@testing-library/jest-dom/vitest";
import { AppSidebar } from "@/components/app-sidebar";
import { SidebarProvider } from "@/components/sidebar/sidebar-context";
import {
  notifyProjectTreeChanged,
  registerDesignAttachment,
} from "@/lib/project-tree-sync";
import type { DragEndEvent } from "@dnd-kit/core";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ProjectFolder, ProjectTreeResponse } from "@zora/shared";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  path: "/home",
  canvasId: "",
  pencilId: "",
  photoId: "",
  openPencil: vi.fn(),
  openPhoto: vi.fn(),
  closePencil: vi.fn(),
  closePhoto: vi.fn(),
  navigate: vi.fn(
    async (_href: string, beforeNavigate?: () => Promise<void>) => {
      await beforeNavigate?.();
    },
  ),
  dragEnd: undefined as ((event: DragEndEvent) => void) | undefined,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => mocks.path,
  useRouter: () => ({ push: mocks.navigate }),
  useSearchParams: () => new URLSearchParams({ id: mocks.canvasId }),
}));
vi.mock("@/lib/open-pencil/open-pencil-context", () => ({
  useOpenPencil: () => ({
    status: "idle",
    session: mocks.pencilId
      ? { kind: "project-document", binding: { documentId: mocks.pencilId } }
      : undefined,
    openTreeDocument: mocks.openPencil,
    closeOpenPencil: mocks.closePencil,
  }),
}));
vi.mock("@/lib/photocraft/photocraft-context", () => ({
  usePhotoCraft: () => ({
    session: mocks.photoId
      ? { binding: { documentId: mocks.photoId }, entry: {} }
      : undefined,
    openTreeDocument: mocks.openPhoto,
    close: mocks.closePhoto,
  }),
}));
vi.mock("@dnd-kit/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@dnd-kit/core")>()),
  DndContext: ({
    children,
    onDragEnd,
  }: { children: ReactNode; onDragEnd: (event: DragEndEvent) => void }) => {
    mocks.dragEnd = onDragEnd;
    return children;
  },
}));

const id = (number: number) =>
  `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
const date = "2027-01-01T00:00:00.000Z";
const folder = (
  number: number,
  name: string,
  order = 0,
  pinned = false,
): ProjectFolder => ({
  id: id(number),
  name,
  order,
  pinned,
  collapsed: false,
  createdAt: date,
  updatedAt: date,
});
const canvas = {
  kind: "canvas" as const,
  id: id(4),
  key: `canvas:${id(4)}`,
  canvasId: id(5),
  title: "Canvas draft",
  folderId: id(1),
  pinned: false,
  updatedAt: date,
};
const fig = {
  kind: "open-pencil" as const,
  id: id(6),
  key: `open-pencil:${id(6)}`,
  canvasId: id(7),
  projectId: id(8),
  origin: "standalone" as const,
  title: "Visual draft",
  revision: 1,
  folderId: id(1),
  pinned: false,
  updatedAt: date,
};
const photo = {
  kind: "photocraft" as const,
  id: id(9),
  key: `photocraft:${id(9)}`,
  projectId: id(10),
  origin: "standalone" as const,
  title: "Photo draft",
  revision: 1,
  folderId: null,
  pinned: false,
  updatedAt: date,
};

const requests: {
  method: string;
  path: string;
  body: Record<string, unknown>;
}[] = [];
let tree: ProjectTreeResponse;
let rejectWrite = false;
const base = "/api/workspace/project-folders";
function sidebar() {
  const mounted = render(
    <SidebarProvider navigate={mocks.navigate}>
      <AppSidebar />
    </SidebarProvider>,
  );
  return {
    mounted,
    ui: within(mounted.container.querySelector("aside") as HTMLElement),
    user: userEvent.setup(),
  };
}

beforeEach(() => {
  localStorage.clear();
  requests.length = 0;
  rejectWrite = false;
  mocks.path = "/home";
  mocks.canvasId = "";
  mocks.pencilId = "";
  mocks.photoId = "";
  vi.clearAllMocks();
  mocks.closePencil.mockResolvedValue(true);
  mocks.closePhoto.mockResolvedValue(true);
  tree = {
    version: 1,
    folders: [
      folder(1, "Source"),
      folder(2, "Target", 1),
      folder(3, "Pinned", 0, true),
    ],
    items: [canvas, fig, photo],
    unfiledCollapsed: false,
    designUnfiledCollapsed: false,
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const path = new URL(url).pathname;
      const method = init.method ?? "GET";
      const body = init.body ? JSON.parse(String(init.body)) : {};
      if (method !== "GET") {
        requests.push({ method, path, body });
        if (rejectWrite)
          return Response.json(
            { error: { message: "write rejected" } },
            { status: 409 },
          );
      }
      if (method === "GET" && path === "/api/workspace/project-tree")
        return Response.json(tree);
      if (method === "POST" && path === `${base}/adopt-unfiled`) {
        const created = folder(
          11 + tree.folders.length,
          body.name,
          0,
          body.pinned,
        );
        const matches = tree.items.filter(
          (item) =>
            item.folderId === null &&
            (item.kind === "canvas" ? "canvas" : "design") === body.group,
        );
        tree.folders.push(created);
        tree.items = tree.items.map((item) =>
          matches.includes(item) ? { ...item, folderId: created.id } : item,
        );
        return Response.json({
          folder: created,
          adoptedCount: matches.length,
          tree,
        });
      }
      if (method === "POST" && path === base) {
        const created = folder(11, body.name);
        tree.folders.push(created);
        return Response.json({ folder: created, tree });
      }
      if (method === "DELETE" && path.startsWith(base)) {
        const removed = path.split("/").at(-1);
        tree.folders = tree.folders.filter((entry) => entry.id !== removed);
        tree.items = tree.items.map((item) =>
          item.folderId === removed ? { ...item, folderId: null } : item,
        );
      } else if (method === "PATCH" && path.startsWith(base)) {
        const target = path.split("/").at(-1);
        if (target === "unfiled") {
          if (body.group === "design")
            tree.designUnfiledCollapsed = body.collapsed;
          else tree.unfiledCollapsed = body.collapsed;
        } else
          tree.folders = tree.folders.map((entry) =>
            entry.id === target ? { ...entry, ...body } : entry,
          );
      } else if (path === `${base}/items/move`) {
        tree.items = tree.items.map((item) =>
          item.key === body.itemKey
            ? { ...item, folderId: body.folderId }
            : item,
        );
      } else if (path === `${base}/reorder`) {
        tree.folders = tree.folders.map((entry) =>
          body.folderIds.includes(entry.id)
            ? { ...entry, order: body.folderIds.indexOf(entry.id) }
            : entry,
        );
      } else if (method === "POST" && path === "/api/projects") {
        return Response.json({ project: { primaryCanvas: { id: id(12) } } });
      } else if (
        path.startsWith("/api/projects/") ||
        path.startsWith("/api/design-documents/")
      ) {
        const target = path.split("/").at(-1);
        if (method === "DELETE")
          tree.items = tree.items.filter((item) => item.id !== target);
        if (method === "PATCH")
          tree.items = tree.items.map((item) =>
            item.id === target
              ? { ...item, title: body.name ?? body.title }
              : item,
          );
        return new Response(null, { status: 204 });
      } else if (path === "/api/editors/photocraft/standalone-documents") {
        return Response.json({
          projectId: photo.projectId,
          document: {
            ...photo,
            appId: "photocraft",
            sourceAssetId: id(13),
            previewAssetId: null,
            previewRevision: null,
            editorVersion: "v0.20.2",
          },
        });
      } else if (path === "/api/editors/open-pencil/standalone-documents") {
        return Response.json({
          projectId: fig.projectId,
          canvasId: fig.canvasId,
          document: {
            id: fig.id,
            projectId: fig.projectId,
            appId: "open-pencil",
            title: fig.title,
            revision: 1,
            sourceAssetId: id(13),
            previewAssetId: null,
            previewRevision: null,
            editorVersion: "v0.19.0",
            updatedAt: date,
          },
        });
      }
      return Response.json(tree);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function menu(
  user: ReturnType<typeof userEvent.setup>,
  label: string,
  action: string,
) {
  await user.click(screen.getByRole("button", { name: label }));
  await user.click(await screen.findByRole("menuitem", { name: action }));
}
async function submitName(
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  const input = screen.getByRole("textbox", { name: "名称" });
  await user.clear(input);
  await user.type(input, name);
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
}
function drop(from: string, to: string | null) {
  const event = {
    active: { id: from },
    over: to ? { id: to } : null,
  } as DragEndEvent;
  act(() => mocks.dragEnd?.(event));
}
const row = (key: string) =>
  document.querySelector(`[data-tree-item-key="${key}"]`) as HTMLElement;
const group = (folderId: string) =>
  document.querySelector(`[data-folder-id="${folderId}"]`)?.parentElement;

describe("global sidebar project tree", () => {
  it("persists the width preference and refreshes on tree notifications", async () => {
    const { user, ui, mounted } = sidebar();
    await ui.findByText(canvas.title);
    const collapse = ui.getByRole("button", { name: "收起侧栏" });
    expect(collapse).toHaveAttribute("aria-expanded", "true");
    await user.click(collapse);
    expect(localStorage.getItem("zora.sidebar.expanded")).toBe("0");
    expect(ui.queryByRole("region", { name: "项目树" })).toBeNull();
    mounted.unmount();
    const restored = sidebar();
    const avatar = await restored.ui.findByRole("button", { name: "展开侧栏" });
    expect(avatar).toHaveAttribute("title", "展开侧栏");
    expect(avatar).toHaveAttribute("aria-expanded", "false");
    expect(avatar.querySelector("svg")).toHaveAttribute(
      "viewBox",
      "0 0 100 100",
    );
    expect(avatar.parentElement?.children).toHaveLength(1);
    expect(restored.ui.queryByRole("link", { name: "Zora" })).toBeNull();

    await restored.user.click(avatar);
    expect(localStorage.getItem("zora.sidebar.expanded")).toBe("1");
    expect(restored.ui.getByRole("link", { name: "Zora" })).toHaveAttribute(
      "href",
      "/home",
    );
    expect(
      restored.ui.getByRole("button", { name: "收起侧栏" }),
    ).toHaveAttribute("aria-expanded", "true");
    tree.items = tree.items.map((item) =>
      item.id === canvas.id ? { ...item, title: "External name" } : item,
    );
    act(notifyProjectTreeChanged);
    await restored.ui.findByText("External name");

    const otherTab = new BroadcastChannel("zora:project-tree");
    try {
      tree.items = tree.items.map((item) =>
        item.id === canvas.id
          ? { ...item, title: "Name from another tab" }
          : item,
      );
      otherTab.postMessage("other-test-tab");
      await restored.ui.findByText("Name from another tab");
    } finally {
      otherTab.close();
    }
  });

  it("creates and renames folders and deletes a populated folder without deleting its items", async () => {
    const { user, ui } = sidebar();
    await ui.findByText(canvas.title);
    const treeReads = () =>
      vi
        .mocked(fetch)
        .mock.calls.filter(
          ([url]) =>
            new URL(String(url)).pathname === "/api/workspace/project-tree",
        ).length;
    const readsBeforeCreate = treeReads();
    await user.click(ui.getByRole("button", { name: "新建文件夹" }));
    await submitName(user, "New folder");
    await ui.findByText("New folder");
    expect(treeReads()).toBe(readsBeforeCreate);
    await menu(user, "Source 的文件夹操作", "重命名");
    await submitName(user, "Renamed");
    await menu(user, "Renamed 的文件夹操作", "删除文件夹");
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(requests.filter(({ method }) => method === "DELETE")).toHaveLength(
      0,
    );
    await menu(user, "Renamed 的文件夹操作", "删除文件夹");
    await user.click(screen.getByRole("button", { name: "删除文件夹" }));
    await ui.findByText("未归档画布");
    await ui.findByText("未归档设计稿");
    expect(row(fig.key)).toBeInTheDocument();
    expect(
      requests
        .filter(({ method }) => method === "DELETE")
        .map(({ path }) => path),
    ).toEqual([`${base}/${id(1)}`]);
    expect(tree.items.filter((item) => item.folderId === null)).toHaveLength(3);
  });

  it("searches collapsed folders without type filters and opens both editors", async () => {
    const { user, ui } = sidebar();
    const link = await ui.findByRole("link", { name: canvas.title });
    expect(link).toHaveAttribute("href", `/workflow?id=${canvas.canvasId}`);
    await user.click(ui.getByRole("button", { name: "Source" }));
    await waitFor(() => expect(ui.queryByText(fig.title)).toBeNull());
    await user.type(ui.getByRole("searchbox"), "draft");
    expect(ui.queryByRole("group", { name: "项目类型" })).toBeNull();
    expect(ui.getByText(canvas.title)).toBeInTheDocument();
    await user.click(ui.getByRole("button", { name: fig.title }));
    expect(mocks.openPencil).toHaveBeenCalledWith(
      expect.objectContaining({ documentId: fig.id, canvasId: fig.canvasId }),
    );
    await user.click(ui.getByRole("button", { name: photo.title }));
    expect(mocks.openPhoto).toHaveBeenCalledWith(
      expect.objectContaining({
        documentId: photo.id,
        projectId: photo.projectId,
      }),
    );
  });

  it("creates a canvas in its folder and navigates in the same tab", async () => {
    const { user, ui } = sidebar();
    await ui.findByText(canvas.title);
    const popup = vi.spyOn(window, "open");
    await menu(user, "在 Source 中新建", "新建画布");
    await waitFor(() =>
      expect(mocks.navigate).toHaveBeenCalledWith(`/workflow?id=${id(12)}`),
    );
    expect(requests).toContainEqual({
      method: "POST",
      path: "/api/projects",
      body: { name: "Untitled", folderId: id(1) },
    });
    expect(popup).not.toHaveBeenCalled();
    popup.mockRestore();
  });

  it("creates an OpenPencil draft in the folder and opens the returned document", async () => {
    const { user, ui } = sidebar();
    await ui.findByText(fig.title);
    await menu(user, "在 Source 中新建", "新建 OpenPencil 稿");
    await waitFor(() =>
      expect(mocks.openPencil).toHaveBeenCalledWith({
        documentId: fig.id,
        projectId: fig.projectId,
        canvasId: fig.canvasId,
      }),
    );
    expect(requests).toContainEqual({
      method: "POST",
      path: "/api/editors/open-pencil/standalone-documents",
      body: { folderId: id(1) },
    });
  });

  it("writes only valid drops and rolls back an unsuccessful optimistic move", async () => {
    const { ui } = sidebar();
    await ui.findByText(fig.title);
    drop(id(1), id(3));
    drop(id(1), canvas.key);
    drop(canvas.key, id(1));
    drop(canvas.key, null);
    drop(photo.key, "unfiled:canvas");
    drop(canvas.key, "unfiled:design");
    expect(requests).toEqual([]);

    drop(id(1), id(2));
    await waitFor(() =>
      expect(ui.getByRole("button", { name: "Source" })).toBeEnabled(),
    );
    expect(requests[0]).toEqual({
      method: "PUT",
      path: `${base}/reorder`,
      body: { folderIds: [id(2), id(1)] },
    });
    drop(canvas.key, id(2));
    await waitFor(() => expect(group(id(2))).toContainElement(row(canvas.key)));
    expect(requests[1]?.body).toEqual({ itemKey: canvas.key, folderId: id(2) });

    rejectWrite = true;
    drop(canvas.key, "unfiled:canvas");
    await ui.findByRole("alert");
    await waitFor(() => expect(group(id(2))).toContainElement(row(canvas.key)));
  });

  it("renames and deletes the current canvas by project ID and navigates to Projects", async () => {
    mocks.path = "/workflow";
    mocks.canvasId = canvas.canvasId;
    const { user, ui } = sidebar();
    expect(await ui.findByRole("link", { name: canvas.title })).toHaveAttribute(
      "aria-current",
      "page",
    );
    await menu(user, `${canvas.title} 的项目操作`, "重命名");
    await submitName(user, "Renamed canvas");
    expect(requests[0]).toEqual({
      method: "PATCH",
      path: `/api/projects/${canvas.id}`,
      body: { name: "Renamed canvas" },
    });
    await menu(user, "Renamed canvas 的项目操作", "删除");
    await user.click(screen.getByRole("button", { name: "移入回收站" }));
    await waitFor(() =>
      expect(requests[1]?.path).toBe(`/api/projects/${canvas.id}`),
    );
    expect(mocks.navigate).toHaveBeenCalledWith(
      "/projects",
      expect.any(Function),
    );
  });

  it("closes an active design before deletion and respects a cancelled close", async () => {
    mocks.pencilId = fig.id;
    mocks.closePencil.mockResolvedValueOnce(false);
    const { user, ui } = sidebar();
    await ui.findByText(fig.title);
    fireEvent.contextMenu(row(fig.key));
    await user.click(await screen.findByRole("menuitem", { name: "删除" }));
    await user.click(screen.getByRole("button", { name: "删除设计稿" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(requests).toHaveLength(0);
    await menu(user, `${fig.title} 的项目操作`, "删除");
    await user.click(screen.getByRole("button", { name: "删除设计稿" }));
    await waitFor(() =>
      expect(requests[0]?.path).toBe(`/api/design-documents/${fig.id}`),
    );
    expect(mocks.closePencil).toHaveBeenCalledTimes(2);
  });
});

it("adopts each inbox independently and hides it after moving its items", async () => {
  tree.items = [{ ...canvas, folderId: null }, fig, photo];
  const { user, ui } = sidebar();
  await ui.findByText("未归档画布");
  await menu(user, "未归档画布 的操作", "重命名");
  await submitName(user, "Canvas archive");
  await ui.findByText("Canvas archive");
  expect(ui.queryByText("未归档画布")).toBeNull();
  await menu(user, "未归档设计稿 的操作", "置顶");
  await waitFor(() =>
    expect(
      ui.queryByRole("button", { name: "未归档设计稿 的操作" }),
    ).toBeNull(),
  );
  expect(requests).toEqual([
    {
      method: "POST",
      path: `${base}/adopt-unfiled`,
      body: { group: "canvas", name: "Canvas archive", pinned: false },
    },
    {
      method: "POST",
      path: `${base}/adopt-unfiled`,
      body: { group: "design", name: "未归档设计稿", pinned: true },
    },
  ]);
});

it("creates PhotoCraft in mixed folders and delegates attachment to the active canvas", async () => {
  mocks.path = "/workflow";
  mocks.canvasId = canvas.canvasId;
  const attach = vi.fn(async () => {});
  const unregister = registerDesignAttachment(canvas.canvasId, attach);
  try {
    const { user, ui } = sidebar();
    await ui.findByText(fig.title);
    await menu(user, "在 Source 中新建", "新建 PhotoCraft 稿");
    await waitFor(() =>
      expect(mocks.openPhoto).toHaveBeenCalledWith({
        documentId: photo.id,
        projectId: photo.projectId,
        title: photo.title,
      }),
    );
    expect(requests).toContainEqual({
      method: "POST",
      path: "/api/editors/photocraft/standalone-documents",
      body: { folderId: id(1) },
    });
    await menu(user, `${fig.title} 的项目操作`, "添加到当前画布");
    expect(attach).toHaveBeenCalledWith(fig);
  } finally {
    unregister();
  }
});
