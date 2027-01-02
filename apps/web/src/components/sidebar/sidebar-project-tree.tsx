"use client";

import { useToast } from "@/components/toast";
import { useCreateProject } from "@/hooks/use-create-project";
import { createStandaloneOpenPencilDocument } from "@/lib/open-pencil/api";
import { useOpenPencil } from "@/lib/open-pencil/open-pencil-context";
import { usePhotoCraft } from "@/lib/photocraft/photocraft-context";
import {
  createProjectFolder,
  deleteDesignDocument,
  deleteProject,
  deleteProjectFolder,
  moveProjectTreeItem,
  pinProjectTreeItem,
  renameDesignDocument,
  reorderProjectFolders,
  setUnfiledCollapsed,
  updateProject,
  updateProjectFolder,
} from "@/lib/server-api";
import { cn } from "@/lib/utils";
import {
  type CollisionDetection,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import type {
  ProjectFolder,
  ProjectTreeItem,
  ProjectTreeResponse,
} from "@zora/shared";
import {
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Plus,
  Search,
} from "lucide-react";
import { usePathname, useSearchParams } from "next/navigation";
import { useState } from "react";
import { sidebarControl, type useSidebar } from "./sidebar-context";
import {
  SidebarFolderRow,
  dropHighlight,
  rowButton,
} from "./sidebar-folder-row";
import {
  type SidebarDialogAction,
  SidebarNameDialog,
} from "./sidebar-name-dialog";
import { SidebarTreeItemRow } from "./sidebar-tree-item-row";

const unfiled = "unfiled";
const filters = [
  { kind: "all", label: "全部" },
  { kind: "canvas", label: "画布" },
  { kind: "open-pencil", label: ".fig" },
  { kind: "photocraft", label: ".pcraft" },
] as const;

const byFolderOrder = (a: ProjectFolder, b: ProjectFolder) =>
  Number(b.pinned) - Number(a.pinned) || a.order - b.order;
const byItemOrder = (a: ProjectTreeItem, b: ProjectTreeItem) =>
  Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt);

function dropAction(
  tree: ProjectTreeResponse,
  from: string,
  to: string | null,
) {
  if (!to || from === to) return null;
  const folder = tree.folders.find((folder) => folder.id === to);
  const item = tree.items.find((item) => item.key === from);
  if (item) {
    if (!folder && to !== unfiled) return null;
    const folderId = folder?.id ?? null;
    return item.folderId === folderId
      ? null
      : { kind: "move" as const, item, folderId };
  }
  const source = tree.folders.find((folder) => folder.id === from);
  if (!source || !folder || source.pinned !== folder.pinned) return null;
  const ids = tree.folders
    .filter((entry) => entry.pinned === source.pinned)
    .sort(byFolderOrder)
    .map((entry) => entry.id);
  return {
    kind: "reorder" as const,
    folderIds: arrayMove(ids, ids.indexOf(from), ids.indexOf(to)),
  };
}

const detectDrop: CollisionDetection = (args) =>
  args.pointerCoordinates ? pointerWithin(args) : rectIntersection(args);

function UnfiledRow({
  collapsed,
  highlighted,
  disabled,
  toggle,
}: {
  collapsed: boolean;
  highlighted: boolean;
  disabled: boolean;
  toggle: () => void;
}) {
  const { setNodeRef } = useDroppable({ id: unfiled, disabled });
  return (
    <button
      ref={setNodeRef}
      type="button"
      data-folder-id={unfiled}
      aria-expanded={!collapsed}
      disabled={disabled}
      onClick={toggle}
      className={cn(
        sidebarControl,
        rowButton,
        "w-full pl-5",
        highlighted && dropHighlight,
      )}
    >
      <ChevronRight
        className={cn("size-3 shrink-0", !collapsed && "rotate-90")}
      />
      未归档
    </button>
  );
}

export function SidebarProjectTree({
  sidebar,
}: { sidebar: NonNullable<ReturnType<typeof useSidebar>> }) {
  const { tree, loadError, busy, refresh, mutate, navigate } = sidebar;
  const toast = useToast(true);
  const pencil = useOpenPencil();
  const photo = usePhotoCraft();
  const path = usePathname();
  const params = useSearchParams();
  const canvasId = path === "/workflow" ? params.get("id") : null;
  const { create: createCanvas, creating } = useCreateProject();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<(typeof filters)[number]["kind"]>("all");
  const [dialog, setDialog] = useState<SidebarDialogAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const run = async (action: () => Promise<unknown>) => {
    setError(null);
    try {
      await action();
    } catch (cause) {
      const message =
        cause instanceof Error ? cause.message : "项目树操作失败。";
      if (toast) toast.error(message);
      else setError(message);
    }
  };

  const folders = [...(tree?.folders ?? [])].sort(byFolderOrder);
  const phrase = query.trim().toLocaleLowerCase();
  const matches = (title: string) => title.toLocaleLowerCase().includes(phrase);
  const items = (tree?.items ?? [])
    .filter((item) => filter === "all" || filter === item.kind)
    .sort(byItemOrder);
  const matchingItems = (folderId: string | null, matchAll = false) =>
    items.filter(
      (item) => item.folderId === folderId && (matchAll || matches(item.title)),
    );
  const disabled = busy || creating;
  const patchFolder = (
    folder: ProjectFolder,
    patch: Partial<Pick<ProjectFolder, "name" | "pinned" | "collapsed">>,
  ) =>
    mutate(
      (token) => updateProjectFolder(token, folder.id, patch),
      (previous) => ({
        ...previous,
        folders: previous.folders.map((entry) =>
          entry.id === folder.id ? { ...entry, ...patch } : entry,
        ),
      }),
    );
  const move = (item: ProjectTreeItem, folderId: string | null) => {
    if (item.folderId === folderId) return;
    void run(() =>
      mutate(
        (token) => moveProjectTreeItem(token, item.key, folderId),
        (previous) => ({
          ...previous,
          items: previous.items.map((entry) =>
            entry.key === item.key ? { ...entry, folderId } : entry,
          ),
        }),
      ),
    );
  };
  const onDrop = ({ active, over: target }: DragEndEvent) => {
    setDragged(null);
    setOver(null);
    if (!tree || disabled) return;
    const action = dropAction(
      tree,
      String(active.id),
      target ? String(target.id) : null,
    );
    if (!action) return;
    if (action.kind === "move") move(action.item, action.folderId);
    else {
      const { folderIds } = action;
      void run(() =>
        mutate(
          (token) => reorderProjectFolders(token, folderIds),
          (previous) => ({
            ...previous,
            folders: previous.folders.map((folder) => {
              const order = folderIds.indexOf(folder.id);
              return order < 0 ? folder : { ...folder, order };
            }),
          }),
        ),
      );
    }
  };

  const allCollapsed =
    !!tree?.unfiledCollapsed && folders.every((folder) => folder.collapsed);
  const toggleAll = () => {
    if (!tree) return;
    const collapsed = !allCollapsed;
    void run(() =>
      mutate(
        async (token) => {
          let snapshot = tree;
          for (const folder of folders) {
            if (folder.collapsed !== collapsed)
              snapshot = await updateProjectFolder(token, folder.id, {
                collapsed,
              });
          }
          if (tree.unfiledCollapsed !== collapsed)
            snapshot = await setUnfiledCollapsed(token, collapsed);
          return snapshot;
        },
        (previous) => ({
          ...previous,
          unfiledCollapsed: collapsed,
          folders: previous.folders.map((folder) => ({ ...folder, collapsed })),
        }),
      ),
    );
  };

  const pencilSession = pencil?.session;
  const pencilId =
    pencilSession?.kind === "project-document"
      ? pencilSession.binding.documentId
      : undefined;
  const photoId =
    photo?.session?.binding?.documentId ??
    photo?.session?.entry.tree?.documentId;

  const openItem = async (item: ProjectTreeItem) => {
    if (item.kind === "canvas")
      return navigate(`/workflow?id=${item.canvasId}`);
    const target = {
      documentId: item.id,
      projectId: item.projectId,
      title: item.title,
    };
    if (item.kind === "open-pencil" && pencil)
      return pencil.openTreeDocument({ ...target, canvasId: item.canvasId });
    if (item.kind === "photocraft" && photo)
      return photo.openTreeDocument(target);
    throw new Error("设计编辑器暂不可用。");
  };

  const renderItem = (item: ProjectTreeItem) => (
    <SidebarTreeItemRow
      key={item.key}
      item={item}
      folders={folders}
      disabled={disabled}
      active={
        item.kind === "canvas"
          ? item.canvasId === canvasId
          : item.kind === "open-pencil"
            ? item.id === pencilId
            : item.id === photoId
      }
      open={() => void run(() => openItem(item))}
      move={(folderId) => move(item, folderId)}
      pin={() =>
        void run(() =>
          mutate(
            (token) => pinProjectTreeItem(token, item.key, !item.pinned),
            (previous) => ({
              ...previous,
              items: previous.items.map((entry) =>
                entry.key === item.key
                  ? { ...entry, pinned: !item.pinned }
                  : entry,
              ),
            }),
          ),
        )
      }
      rename={() =>
        setDialog({
          title: "重命名项目",
          name: item.title,
          maxLength: item.kind === "canvas" ? 100 : 200,
          submit: async (name) => {
            if (name === item.title) return;
            await mutate(
              async (token) => {
                if (item.kind === "canvas")
                  await updateProject(token, item.id, { name });
                else await renameDesignDocument(token, item.id, name);
                return undefined;
              },
              (previous) => ({
                ...previous,
                items: previous.items.map((entry) =>
                  entry.key === item.key ? { ...entry, title: name } : entry,
                ),
              }),
            );
          },
        })
      }
      remove={() =>
        setDialog({
          title: `删除「${item.title}」？`,
          description:
            item.kind === "canvas"
              ? "项目、聊天记录和媒体将移入回收站，7 天内可恢复。"
              : "将删除此独立设计稿。",
          confirmLabel: item.kind === "canvas" ? "移入回收站" : "删除设计稿",
          submit: async () => {
            if (
              item.kind === "open-pencil" &&
              item.id === pencilId &&
              !(await pencil?.closeOpenPencil())
            )
              return;
            if (
              item.kind === "photocraft" &&
              item.id === photoId &&
              !(await photo?.close())
            )
              return;
            await mutate(
              async (token) => {
                if (item.kind !== "canvas")
                  await deleteDesignDocument(token, item.id);
                else if (item.canvasId === canvasId)
                  await navigate("/projects", () =>
                    deleteProject(token, item.id),
                  );
                else await deleteProject(token, item.id);
                return undefined;
              },
              (previous) => ({
                ...previous,
                items: previous.items.filter((entry) => entry.key !== item.key),
              }),
            );
          },
        })
      }
    />
  );

  const visibleFolders = folders.filter(
    (folder) => matches(folder.name) || matchingItems(folder.id).length > 0,
  );
  const visibleUnfiled = matchingItems(null);
  const highlight = !!tree && !!dragged && !!dropAction(tree, dragged, over);

  return (
    <section
      aria-label="项目树"
      className="mt-3 flex min-h-0 flex-1 flex-col border-t border-foreground/[0.09] pt-2"
    >
      <div className="flex shrink-0 items-center gap-1 px-1">
        <h2 className="flex-1 text-xs font-medium text-muted-foreground">
          项目树
        </h2>
        <button
          type="button"
          aria-label={allCollapsed ? "全部展开" : "全部折叠"}
          title={allCollapsed ? "全部展开" : "全部折叠"}
          disabled={!tree || disabled}
          onClick={toggleAll}
          className={cn(sidebarControl, "grid size-6 place-items-center")}
        >
          {allCollapsed ? (
            <ChevronsUpDown className="size-4" />
          ) : (
            <ChevronsDownUp className="size-4" />
          )}
        </button>
        <button
          type="button"
          aria-label="新建文件夹"
          title="新建文件夹"
          disabled={!tree || disabled}
          onClick={() =>
            setDialog({
              title: "新建文件夹",
              name: "",
              maxLength: 60,
              submit: (name) =>
                mutate((token) => createProjectFolder(token, name)),
            })
          }
          className={cn(sidebarControl, "grid size-6 place-items-center")}
        >
          <Plus className="size-4" />
        </button>
      </div>
      <div className="shrink-0 space-y-2 p-1">
        <label className="flex h-7 items-center gap-1.5 rounded-md bg-foreground/[0.04] px-2 text-muted-foreground focus-within:outline focus-within:outline-foreground/35">
          <Search className="size-3.5 shrink-0" />
          <input
            type="search"
            aria-label="搜索项目树"
            placeholder="搜索项目或文件夹"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="w-full min-w-0 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
          />
        </label>
        <fieldset aria-label="项目类型" className="flex gap-1">
          {filters.map(({ kind, label }) => (
            <button
              type="button"
              key={kind}
              aria-pressed={filter === kind}
              onClick={() => setFilter(kind)}
              className={cn(
                sidebarControl,
                "rounded-full px-2 py-1 text-[11px]",
                filter === kind && "bg-foreground/[0.08] text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </fieldset>
      </div>
      {(loadError || error) && (
        <div
          role="alert"
          className="break-words p-1 text-xs text-muted-foreground"
        >
          {loadError ?? error}
          {loadError && (
            <button
              type="button"
              onClick={() => void refresh()}
              className="ml-1 underline"
            >
              重试
            </button>
          )}
        </div>
      )}
      {!tree && !loadError && (
        <output className="px-1 py-2 text-xs text-muted-foreground">
          加载项目树…
        </output>
      )}
      {tree && (
        <DndContext
          sensors={sensors}
          collisionDetection={detectDrop}
          onDragEnd={onDrop}
          onDragStart={({ active }) => setDragged(String(active.id))}
          onDragOver={({ over: target }) =>
            setOver(target ? String(target.id) : null)
          }
          onDragCancel={() => {
            setDragged(null);
            setOver(null);
          }}
        >
          <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto py-1">
            <SortableContext
              items={visibleFolders.map((folder) => folder.id)}
              strategy={verticalListSortingStrategy}
            >
              {visibleFolders.map((folder) => {
                const children = matchingItems(folder.id, matches(folder.name));
                const collapsed =
                  folder.collapsed &&
                  !(phrase && (matches(folder.name) || children.length));
                return (
                  <div key={folder.id} className="mb-0.5">
                    <SidebarFolderRow
                      folder={folder}
                      collapsed={collapsed}
                      disabled={disabled}
                      highlighted={highlight && over === folder.id}
                      toggle={() =>
                        void run(() =>
                          patchFolder(folder, { collapsed: !folder.collapsed }),
                        )
                      }
                      createCanvas={() =>
                        void createCanvas({
                          folderId: folder.id,
                          sameTab: true,
                        })
                      }
                      createDesign={() =>
                        void run(async () => {
                          if (!pencil) throw new Error("OpenPencil 暂不可用。");
                          await mutate(async (token) => {
                            const { document, projectId, canvasId } =
                              await createStandaloneOpenPencilDocument(token, {
                                folderId: folder.id,
                              });
                            await pencil.openTreeDocument({
                              documentId: document.id,
                              projectId,
                              canvasId,
                            });
                            return undefined;
                          });
                        })
                      }
                      rename={() =>
                        setDialog({
                          title: "重命名文件夹",
                          name: folder.name,
                          maxLength: 60,
                          submit: async (name) => {
                            if (name !== folder.name)
                              await patchFolder(folder, { name });
                          },
                        })
                      }
                      pin={() =>
                        void run(() =>
                          patchFolder(folder, { pinned: !folder.pinned }),
                        )
                      }
                      remove={() =>
                        setDialog({
                          title: `删除文件夹「${folder.name}」？`,
                          description: "夹内项目和设计稿将移回未归档。",
                          confirmLabel: "删除文件夹",
                          submit: () =>
                            mutate(
                              (token) => deleteProjectFolder(token, folder.id),
                              (previous) => ({
                                ...previous,
                                folders: previous.folders.filter(
                                  (entry) => entry.id !== folder.id,
                                ),
                                items: previous.items.map((entry) =>
                                  entry.folderId === folder.id
                                    ? { ...entry, folderId: null }
                                    : entry,
                                ),
                              }),
                            ),
                        })
                      }
                    />
                    {!collapsed && children.map(renderItem)}
                  </div>
                );
              })}
            </SortableContext>
            <UnfiledRow
              disabled={disabled}
              highlighted={highlight && over === unfiled}
              collapsed={
                tree.unfiledCollapsed && !(phrase && visibleUnfiled.length)
              }
              toggle={() =>
                void run(() =>
                  mutate(
                    (token) =>
                      setUnfiledCollapsed(token, !tree.unfiledCollapsed),
                    (previous) => ({
                      ...previous,
                      unfiledCollapsed: !previous.unfiledCollapsed,
                    }),
                  ),
                )
              }
            />
            {(!tree.unfiledCollapsed || phrase) &&
              visibleUnfiled.map(renderItem)}
            {!visibleUnfiled.length && !visibleFolders.length && (
              <p className="px-2 py-1.5 text-xs text-muted-foreground">
                {phrase || filter !== "all" ? "没有匹配的项目" : "还没有项目"}
              </p>
            )}
          </div>
        </DndContext>
      )}
      {dialog && (
        <SidebarNameDialog action={dialog} onClose={() => setDialog(null)} />
      )}
    </section>
  );
}
