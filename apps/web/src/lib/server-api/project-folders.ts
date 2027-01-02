import { notifyDesignDocumentChanged } from "@/lib/project-tree-sync";
import {
  type ProjectFolder,
  type UnfiledGroup,
  projectFolderAdoptUnfiledResponseSchema,
  projectFolderCreateResponseSchema,
  projectTreeResponseSchema,
} from "@zora/shared";
import { apiRequest, apiVoid, authHeaders, authJsonHeaders } from "./client";

const folders = "/api/workspace/project-folders";

export async function fetchProjectTree(token: string, signal?: AbortSignal) {
  return projectTreeResponseSchema.parse(
    await apiRequest("/api/workspace/project-tree", {
      headers: authHeaders(token),
      cache: "no-store",
      ...(signal && { signal }),
    }),
  );
}

function json(token: string, method: string, body: object) {
  return {
    method,
    headers: authJsonHeaders(token),
    body: JSON.stringify(body),
  };
}

async function changeTree(path: string, request: RequestInit) {
  return projectTreeResponseSchema.parse(await apiRequest(path, request));
}

export async function createProjectFolder(token: string, name: string) {
  const response = await apiRequest(folders, json(token, "POST", { name }));
  return projectFolderCreateResponseSchema.parse(response).tree;
}

export function updateProjectFolder(
  token: string,
  id: string,
  changes: Partial<Pick<ProjectFolder, "name" | "collapsed" | "pinned">>,
) {
  return changeTree(`${folders}/${id}`, json(token, "PATCH", changes));
}

export function deleteProjectFolder(token: string, id: string) {
  return changeTree(`${folders}/${id}`, {
    method: "DELETE",
    headers: authHeaders(token),
  });
}

export function reorderProjectFolders(token: string, folderIds: string[]) {
  return changeTree(`${folders}/reorder`, json(token, "PUT", { folderIds }));
}

export function moveProjectTreeItem(
  token: string,
  itemKey: string,
  folderId: string | null,
) {
  return changeTree(
    `${folders}/items/move`,
    json(token, "PUT", { itemKey, folderId }),
  );
}

export function pinProjectTreeItem(
  token: string,
  itemKey: string,
  pinned: boolean,
) {
  return changeTree(
    `${folders}/items/pin`,
    json(token, "PUT", { itemKey, pinned }),
  );
}

export function setUnfiledCollapsed(
  token: string,
  collapsed: boolean,
  group: UnfiledGroup = "canvas",
) {
  return changeTree(
    `${folders}/unfiled`,
    json(token, "PATCH", { group, collapsed }),
  );
}

export async function adoptUnfiled(
  token: string,
  group: UnfiledGroup,
  name: string,
  pinned: boolean,
) {
  const result = await apiRequest(
    `${folders}/adopt-unfiled`,
    json(token, "POST", { group, name, pinned }),
  );
  return projectFolderAdoptUnfiledResponseSchema.parse(result).tree;
}

export async function renameDesignDocument(
  token: string,
  id: string,
  title: string,
) {
  await apiVoid(`/api/design-documents/${id}`, json(token, "PATCH", { title }));
  notifyDesignDocumentChanged({ id, title });
}

export async function deleteDesignDocument(token: string, id: string) {
  await apiVoid(`/api/design-documents/${id}`, {
    method: "DELETE",
    headers: authHeaders(token),
  });
  notifyDesignDocumentChanged({ id });
}
