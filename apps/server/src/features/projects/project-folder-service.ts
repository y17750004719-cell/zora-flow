import { randomUUID } from "node:crypto";
import {
  OPEN_PENCIL_STANDALONE_NAME,
  OPEN_PENCIL_STANDALONE_SLUG,
  type OpenPencilStandaloneWorkspace,
  type ProjectFolder,
  type ProjectFoldersSettings,
  type ProjectTreeItem,
  type ProjectTreeResponse,
  type UnfiledGroup,
  projectFoldersSettingsSchema,
  projectTreeItemSchema,
  unfiledGroupForKey,
  workflowCanvasContentSchema,
} from "@zora/shared";
import { DEFAULT_AGENT_MODEL } from "../../config/env.js";
import {
  type FileDatabase,
  type FileState,
  type RecordData,
  tableRows,
} from "../../database/file-store.js";
import { insertRecord } from "../../database/records.js";
import { emptyWorkflowContent } from "../canvas/workflow-canvas-service.js";

export const projectFolderTables = [
  "workspaces",
  "workspace_settings",
  "projects",
  "canvases",
  "design_documents",
];

export class ProjectFolderError extends Error {
  constructor(
    readonly code:
      | "folder_not_found"
      | "folder_limit_reached"
      | "folder_update_failed"
      | "design_document_not_found"
      | "project_not_found",
    message: string,
    readonly statusCode = 400,
  ) {
    super(message);
  }
}

export function ensureDesignStudio(
  state: FileState,
  workspaceId: unknown,
  userId: string,
): OpenPencilStandaloneWorkspace {
  const projects = tableRows(state, "projects");
  let project = projects.find(
    (row) =>
      row.workspace_id === workspaceId &&
      row.slug === OPEN_PENCIL_STANDALONE_SLUG,
  );
  if (project && (project.deleted_at || project.archived_at)) {
    const prefix = `${OPEN_PENCIL_STANDALONE_SLUG}-archived-${String(project.id).slice(0, 8)}`;
    project.slug = projects.some(
      (row) => row.workspace_id === workspaceId && row.slug === prefix,
    )
      ? `${prefix}-${randomUUID()}`
      : prefix;
    project = undefined;
  }
  project ??= insertRecord(state, "projects", {
    workspace_id: workspaceId,
    name: OPEN_PENCIL_STANDALONE_NAME,
    slug: OPEN_PENCIL_STANDALONE_SLUG,
    created_by: userId,
  });
  const projectId = project.id;
  const candidates = tableRows(state, "canvases").filter(
    (row) => row.project_id === projectId && !row.deleted_at,
  );
  const workflow = candidates.filter((row) => row.canvas_type === "workflow");
  const canvas =
    workflow.find((row) => row.is_primary) ??
    workflow[0] ??
    insertRecord(state, "canvases", {
      project_id: projectId,
      name: "Main Canvas",
      canvas_type: "workflow",
      content: emptyWorkflowContent,
      created_by: userId,
      is_primary: true,
    });
  for (const candidate of candidates)
    if (candidate !== canvas && candidate.is_primary)
      candidate.is_primary = false;
  canvas.is_primary = true;
  return {
    projectId: String(projectId),
    canvasId: String(canvas.id),
    projectName: String(project.name),
    slug: OPEN_PENCIL_STANDALONE_SLUG,
  };
}

export function personalWorkspace(state: FileState, userId: string) {
  return tableRows(state, "workspaces")
    .filter(
      (row) =>
        !row.deleted_at &&
        row.owner_user_id === userId &&
        row.type === "personal",
    )
    .sort((a, b) =>
      String(a.created_at).localeCompare(String(b.created_at)),
    )[0];
}

function visibleItems(
  state: FileState,
  workspaceId: unknown,
): ProjectTreeItem[] {
  const projects = tableRows(state, "projects").filter(
    (row) =>
      row.workspace_id === workspaceId && !row.deleted_at && !row.archived_at,
  );
  const primary = new Map(
    tableRows(state, "canvases")
      .filter(
        (row) =>
          !row.deleted_at && row.is_primary && row.canvas_type === "workflow",
      )
      .map((row) => [row.project_id, row]),
  );
  const studio = projects.find(
    (project) => project.slug === OPEN_PENCIL_STANDALONE_SLUG,
  );
  const items: ProjectTreeItem[] = [];
  for (const project of projects) {
    const canvas = primary.get(project.id);
    if (project.slug !== OPEN_PENCIL_STANDALONE_SLUG) {
      if (canvas)
        items.push(
          projectTreeItemSchema.parse({
            key: `canvas:${project.id}`,
            id: project.id,
            kind: "canvas",
            canvasId: canvas.id,
            title: project.name,
            updatedAt:
              String(canvas.updated_at ?? "") > String(project.updated_at)
                ? canvas.updated_at
                : project.updated_at,
            folderId: null,
            pinned: false,
          }),
        );
    }
    for (const doc of tableRows(state, "design_documents")) {
      if (
        doc.project_id !== project.id ||
        doc.workspace_id !== workspaceId ||
        doc.deleted_at
      )
        continue;
      if (doc.app_id !== "photocraft" && doc.app_id !== "open-pencil") continue;
      items.push(
        projectTreeItemSchema.parse({
          key: `${doc.app_id}:${doc.id}`,
          id: doc.id,
          kind: doc.app_id,
          projectId: project.id,
          canvasId:
            doc.app_id === "open-pencil"
              ? (primary.get(studio?.id)?.id ?? null)
              : undefined,
          title: doc.title,
          updatedAt: doc.updated_at,
          revision: doc.revision,
          origin: "standalone",
          folderId: null,
          pinned: false,
        }),
      );
    }
  }
  return items;
}

function folderState(state: FileState, workspaceId: unknown) {
  const row = tableRows(state, "workspace_settings").find(
    (item) => item.workspace_id === workspaceId,
  );
  const settings: ProjectFoldersSettings =
    row?.project_folders === undefined
      ? {
          version: 1,
          folders: [],
          itemFolderMap: {},
          pinnedItems: [],
          unfiledCollapsed: false,
          designUnfiledCollapsed: false,
        }
      : projectFoldersSettingsSchema.parse(row.project_folders);
  const items = visibleItems(state, workspaceId);
  const keys = new Set(items.map((item) => item.key));
  const ids = new Set(settings.folders.map((folder) => folder.id));
  settings.itemFolderMap = Object.fromEntries(
    Object.entries(settings.itemFolderMap).filter(
      ([key, id]) => keys.has(key) && ids.has(id),
    ),
  );
  settings.pinnedItems = [
    ...new Set(settings.pinnedItems.filter((key) => keys.has(key))),
  ];
  return { row, settings, items };
}

function save(
  state: FileState,
  workspaceId: unknown,
  snapshot: ReturnType<typeof folderState>,
  defaultModel = DEFAULT_AGENT_MODEL,
) {
  if (snapshot.row) snapshot.row.project_folders = snapshot.settings;
  else
    insertRecord(state, "workspace_settings", {
      workspace_id: workspaceId,
      default_model: defaultModel,
      project_folders: snapshot.settings,
    });
}

function requireFolder(settings: ProjectFoldersSettings, id: string) {
  const folder = settings.folders.find((item) => item.id === id);
  if (!folder)
    throw new ProjectFolderError("folder_not_found", "找不到文件夹。", 404);
  return folder;
}

function requireItem(items: ProjectTreeItem[], key: string) {
  if (!items.some((item) => item.key === key))
    throw key.startsWith("canvas:")
      ? new ProjectFolderError("project_not_found", "找不到画布。")
      : new ProjectFolderError(
          "design_document_not_found",
          "找不到独立设计稿。",
        );
}

export function assignProjectFolder(
  state: FileState,
  workspaceId: unknown,
  key: string,
  folderId: string,
  defaultModel?: string,
) {
  const snapshot = folderState(state, workspaceId);
  requireFolder(snapshot.settings, folderId);
  requireItem(snapshot.items, key);
  snapshot.settings.itemFolderMap[key] = folderId;
  save(state, workspaceId, snapshot, defaultModel);
}

export function pruneProjectFolders(state: FileState, workspaceId: unknown) {
  const snapshot = folderState(state, workspaceId);
  if (snapshot.row) save(state, workspaceId, snapshot);
}

export function updateDesignDocumentCards(
  state: FileState,
  document: RecordData,
  title?: string,
) {
  const projects = new Set(
    tableRows(state, "projects")
      .filter(
        (project) =>
          project.workspace_id === document.workspace_id && !project.deleted_at,
      )
      .map((project) => project.id),
  );
  for (const canvas of tableRows(state, "canvases")) {
    if (
      !projects.has(canvas.project_id) ||
      canvas.deleted_at ||
      canvas.canvas_type !== "workflow"
    )
      continue;
    const content = workflowCanvasContentSchema.parse(canvas.content);
    const matches = new Set(
      content.nodes
        .filter(
          (node) =>
            node.type === document.app_id &&
            node.data.designDocumentId === document.id,
        )
        .map((node) => node.id),
    );
    if (!matches.size) continue;
    if (title === undefined) {
      content.nodes = content.nodes.filter((node) => !matches.has(node.id));
      content.edges = content.edges.filter(
        (edge) => !matches.has(edge.source) && !matches.has(edge.target),
      );
    } else {
      for (const node of content.nodes)
        if (matches.has(node.id)) node.data.label = title;
    }
    canvas.content = content;
    canvas.version = Number(canvas.version ?? 1) + 1;
    canvas.updated_at = document.updated_at;
  }
}

function sorted(folders: ProjectFolder[]) {
  return [...folders].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || a.order - b.order,
  );
}

function tree(
  settings: ProjectFoldersSettings,
  items: ProjectTreeItem[],
): ProjectTreeResponse {
  const pinned = new Set(settings.pinnedItems);
  return {
    version: settings.version,
    unfiledCollapsed: settings.unfiledCollapsed,
    designUnfiledCollapsed: settings.designUnfiledCollapsed,
    folders: sorted(settings.folders),
    items: items
      .map((item) => ({
        ...item,
        folderId: settings.itemFolderMap[item.key] ?? null,
        pinned: pinned.has(item.key),
      }))
      .sort(
        (a, b) =>
          Number(b.pinned) - Number(a.pinned) ||
          b.updatedAt.localeCompare(a.updatedAt),
      ),
  };
}

export function createProjectFolderService(
  database: FileDatabase,
  defaultModel?: string,
) {
  function read(
    userId: string,
    change?: (
      settings: ProjectFoldersSettings,
      items: ProjectTreeItem[],
    ) => void,
  ) {
    return database.transaction((state) => {
      const workspace = personalWorkspace(state, userId);
      if (!workspace && change)
        throw new ProjectFolderError(
          "folder_update_failed",
          "工作区尚未初始化。",
          404,
        );
      const snapshot = folderState(state, workspace?.id);
      if (change) {
        change(snapshot.settings, snapshot.items);
        save(state, workspace?.id, snapshot, defaultModel);
      }
      return tree(snapshot.settings, snapshot.items);
    }, projectFolderTables);
  }
  return {
    getTree: (userId: string) => read(userId),
    async create(userId: string, name: string) {
      const now = new Date().toISOString();
      const folder: ProjectFolder = {
        id: randomUUID(),
        name,
        pinned: false,
        collapsed: false,
        order: 0,
        createdAt: now,
        updatedAt: now,
      };
      const result = await read(userId, (settings) => {
        if (settings.folders.length >= 100)
          throw new ProjectFolderError(
            "folder_limit_reached",
            "文件夹已达上限。",
            409,
          );
        folder.order = nextOrder(settings, false);
        settings.folders.push(folder);
      });
      return { folder, tree: result };
    },
    update(
      userId: string,
      id: string,
      patch: {
        name?: string | undefined;
        pinned?: boolean | undefined;
        collapsed?: boolean | undefined;
      },
    ) {
      return read(userId, (settings) => {
        const folder = requireFolder(settings, id);
        if (patch.pinned !== undefined && patch.pinned !== folder.pinned)
          folder.order = nextOrder(settings, patch.pinned);
        if (patch.name !== undefined) folder.name = patch.name;
        if (patch.pinned !== undefined) folder.pinned = patch.pinned;
        if (patch.collapsed !== undefined) folder.collapsed = patch.collapsed;
        folder.updatedAt = new Date().toISOString();
      });
    },
    remove(userId: string, id: string) {
      return read(userId, (settings) => {
        requireFolder(settings, id);
        settings.folders = settings.folders.filter(
          (folder) => folder.id !== id,
        );
        settings.itemFolderMap = Object.fromEntries(
          Object.entries(settings.itemFolderMap).filter(
            ([, folderId]) => folderId !== id,
          ),
        );
      });
    },
    reorder(userId: string, ids: string[]) {
      return read(userId, (settings) => {
        const folders = sorted(settings.folders);
        const selected = ids.map((id) =>
          folders.find((folder) => folder.id === id),
        );
        const group = folders.filter(
          (folder) => folder.pinned === selected[0]?.pinned,
        );
        if (
          new Set(ids).size !== ids.length ||
          selected.some(
            (folder) => !folder || folder.pinned !== selected[0]?.pinned,
          )
        )
          throw new ProjectFolderError(
            "folder_update_failed",
            "文件夹排序无效。",
          );
        const keys = new Set(ids);
        const ordered = [...selected];
        const now = new Date().toISOString();
        group.forEach((folder, order) => {
          const next = keys.has(folder.id) ? ordered.shift() : folder;
          if (next && next.order !== order)
            Object.assign(next, { order, updatedAt: now });
        });
      });
    },
    move(userId: string, key: string, folderId: string | null) {
      return read(userId, (settings, items) => {
        requireItem(items, key);
        if (folderId === null) delete settings.itemFolderMap[key];
        else {
          requireFolder(settings, folderId);
          settings.itemFolderMap[key] = folderId;
        }
      });
    },
    pin(userId: string, key: string, pinned: boolean) {
      return read(userId, (settings, items) => {
        requireItem(items, key);
        const keys = new Set(settings.pinnedItems);
        if (pinned) keys.add(key);
        else keys.delete(key);
        settings.pinnedItems = [...keys];
      });
    },
    setUnfiled(
      userId: string,
      collapsed: boolean,
      group: UnfiledGroup = "canvas",
    ) {
      return read(userId, (settings) => {
        settings[collapsedKey(group)] = collapsed;
      });
    },
    async adoptUnfiled(
      userId: string,
      group: UnfiledGroup,
      name: string,
      pinned: boolean,
    ) {
      return database.transaction((state) => {
        const workspace = personalWorkspace(state, userId);
        if (!workspace)
          throw new ProjectFolderError(
            "folder_update_failed",
            "工作区尚未初始化。",
            404,
          );
        const snapshot = folderState(state, workspace.id);
        const { settings, items } = snapshot;
        if (settings.folders.length >= 100)
          throw new ProjectFolderError(
            "folder_limit_reached",
            "文件夹已达上限。",
            409,
          );
        const unfiled = items.filter(
          (item) =>
            !settings.itemFolderMap[item.key] &&
            unfiledGroupForKey(item.key) === group,
        );
        if (!unfiled.length)
          return { folder: null, adoptedCount: 0, tree: tree(settings, items) };
        const now = new Date().toISOString();
        const folder: ProjectFolder = {
          id: randomUUID(),
          name,
          pinned,
          collapsed: false,
          order: nextOrder(settings, pinned),
          createdAt: now,
          updatedAt: now,
        };
        settings.folders.push(folder);
        for (const item of unfiled)
          settings.itemFolderMap[item.key] = folder.id;
        settings[collapsedKey(group)] = false;
        save(state, workspace.id, snapshot, defaultModel);
        return {
          folder,
          adoptedCount: unfiled.length,
          tree: tree(settings, items),
        };
      }, projectFolderTables);
    },
  };
}

function collapsedKey(group: UnfiledGroup) {
  return group === "canvas" ? "unfiledCollapsed" : "designUnfiledCollapsed";
}

function nextOrder(settings: ProjectFoldersSettings, pinned: boolean) {
  return (
    1 +
    Math.max(
      -1,
      ...settings.folders
        .filter((folder) => folder.pinned === pinned)
        .map((folder) => folder.order),
    )
  );
}

export type ProjectFolderService = ReturnType<
  typeof createProjectFolderService
>;
