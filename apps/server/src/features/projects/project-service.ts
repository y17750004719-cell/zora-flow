import { randomUUID } from "node:crypto";
import {
  type CanvasType,
  OPEN_PENCIL_STANDALONE_NAME,
  OPEN_PENCIL_STANDALONE_SLUG,
  type OpenPencilStandaloneWorkspace,
  type ProjectCreateRequest,
  type ProjectSummary,
  type ProjectUpdateRequest,
} from "@zora/shared";

import { tableRows } from "../../database/file-store.js";
import { runOperation } from "../../database/operations.js";
import { insertRecord } from "../../database/records.js";
import type { AuthenticatedUser, LocalClient } from "../../database/user.js";
import { structuredLogger } from "../../utils/structured-logger.js";
import {
  BootstrapError,
  type ViewerService,
} from "../bootstrap/ensure-user-foundation.js";
import { emptyWorkflowContent } from "../canvas/workflow-canvas-service.js";
import { workflowThumbnailAssetId } from "../canvas/workflow-thumbnail.js";
import { DeletionError, createTrashService } from "../cleanup/trash-service.js";
import {
  localStorageObjectUrl,
  writeLocalAsset,
} from "../uploads/upload-service.js";
import {
  ProjectFolderError,
  assignProjectFolder,
  projectFolderTables,
  pruneProjectFolders,
} from "./project-folder-service.js";

const THUMBNAIL_BUCKET = "project-assets";
const THUMBNAIL_URL_EXPIRY_SECONDS = 3600;
const PROJECT_QUERY_FAILED_MESSAGE = "Unable to load projects.";
const PROJECT_CREATE_FAILED_MESSAGE = "Unable to create project.";
const PROJECT_DELETE_FAILED_MESSAGE = "Unable to delete project.";
const PROJECT_NOT_FOUND_MESSAGE = "Project not found.";
const PROJECT_UPDATE_FAILED_MESSAGE = "Unable to update project.";
const PROJECT_SLUG_TAKEN_MESSAGE =
  "Project slug is already taken in this workspace.";

export type ProjectService = {
  archiveProject(
    user: AuthenticatedUser,
    projectId: string,
    permanent?: boolean,
  ): Promise<void>;
  createProject(
    user: AuthenticatedUser,
    input: ProjectCreateRequest,
  ): Promise<ProjectSummary>;
  ensureOpenPencilStandaloneWorkspace(
    user: AuthenticatedUser,
  ): Promise<OpenPencilStandaloneWorkspace>;
  getProject(
    user: AuthenticatedUser,
    projectId: string,
  ): Promise<{
    id: string;
    name: string;
    slug: string;
    description: string | null;
    workspace_id: string;
    created_at: string;
    updated_at: string;
  }>;
  listProjects(user: AuthenticatedUser): Promise<ProjectSummary[]>;
  saveThumbnail(
    user: AuthenticatedUser,
    projectId: string,
    buffer: Buffer,
    mimeType: string,
  ): Promise<{ thumbnailUrl: string }>;
  updateProject(
    user: AuthenticatedUser,
    projectId: string,
    input: ProjectUpdateRequest,
  ): Promise<void>;
};

export class ProjectServiceError extends Error {
  readonly statusCode: number;
  readonly code:
    | "project_create_failed"
    | "project_delete_failed"
    | "project_not_found"
    | "project_query_failed"
    | "project_slug_taken"
    | "project_update_failed";

  constructor(
    code:
      | "project_create_failed"
      | "project_delete_failed"
      | "project_not_found"
      | "project_query_failed"
      | "project_slug_taken"
      | "project_update_failed",
    message: string,
    statusCode: number,
  ) {
    super(message);
    this.code = code;
    this.statusCode = statusCode;
  }
}

export function createProjectService(options: {
  createUserClient: (accessToken: string) => LocalClient;
  defaultModel?: string;
  localStorageRoot?: string;
  localBaseUrl?: string;
  viewerService: ViewerService;
}): ProjectService {
  return {
    async archiveProject(user, projectId, permanent = false) {
      const client = options.createUserClient(user.accessToken);
      try {
        await createTrashService(client).delete(
          "projects",
          projectId,
          permanent,
        );
      } catch (error) {
        throw new ProjectServiceError(
          error instanceof DeletionError && error.statusCode === 404
            ? "project_not_found"
            : "project_delete_failed",
          error instanceof DeletionError
            ? error.message
            : PROJECT_DELETE_FAILED_MESSAGE,
          error instanceof DeletionError ? error.statusCode : 500,
        );
      }
    },
    async getProject(user, projectId) {
      const client = options.createUserClient(user.accessToken);
      const { data, error } = await client
        .from("projects")
        .select(
          "id, name, slug, description, workspace_id, created_at, updated_at",
        )
        .eq("id", projectId)
        .is("archived_at", null)
        .maybeSingle();

      if (error)
        throw new ProjectServiceError(
          "project_query_failed",
          "Failed to load project.",
          500,
        );
      if (!data)
        throw new ProjectServiceError(
          "project_not_found",
          "Project not found.",
          404,
        );
      return data;
    },
    async createProject(user, input) {
      const viewer = await ensureFoundation(
        options.viewerService,
        user,
        "project_create_failed",
      );

      const client = options.createUserClient(user.accessToken);
      const workspace = await resolvePersonalWorkspace(
        client,
        viewer.profile.id,
        "project_create_failed",
      );
      const normalizedName = input.name.trim();
      const slug = slugify(normalizedName);

      const canvasType: CanvasType = "workflow";
      const rpcInput = {
        p_workspace_id: workspace.id,
        p_name: normalizedName,
        p_slug: slug,
        p_description: (normalizeDescription(input.description) ??
          "") as string,
        p_canvas_name: "Main Canvas",
        p_canvas_type: canvasType,
        p_canvas_content: emptyWorkflowContent,
      };
      const args = { ...rpcInput, p_user_id: viewer.profile.id };
      let data: unknown;
      if (input.folderId) {
        const folderId = input.folderId;
        try {
          data = await client.database.transaction((state) => {
            const created = runOperation(
              state,
              "create_project_with_canvas_local",
              args,
            ) as { project: { id: string } };
            assignProjectFolder(
              state,
              workspace.id,
              `canvas:${created.project.id}`,
              folderId,
              options.defaultModel,
            );
            return created;
          }, projectFolderTables);
        } catch (error) {
          if (error instanceof ProjectFolderError) throw error;
          structuredLogger.error("project_create_failed", { error });
          throw mapProjectCreateError(error as { code?: string });
        }
      } else {
        const result = await client.operation(
          "create_project_with_canvas_local",
          args,
        );
        if (result.error) throw mapProjectCreateError(result.error);
        data = result.data;
      }

      const result = data as {
        project: {
          id: string;
          name: string;
          slug: string;
          description: string | null;
          created_at: string;
          updated_at: string;
          workspace_id: string;
        };
        canvas: {
          id: string;
          name: string;
          is_primary: boolean;
        };
      } | null;

      if (!result?.project?.id || !result?.canvas?.id) {
        throw new ProjectServiceError(
          "project_create_failed",
          PROJECT_CREATE_FAILED_MESSAGE,
          500,
        );
      }

      return mapProjectSummary({
        canvas: { ...result.canvas, canvas_type: canvasType },
        project: result.project,
        workspace,
      });
    },
    async ensureOpenPencilStandaloneWorkspace(user) {
      const viewer = await ensureFoundation(
        options.viewerService,
        user,
        "project_create_failed",
      );
      const client = options.createUserClient(user.accessToken);
      const workspace = await resolvePersonalWorkspace(
        client,
        viewer.profile.id,
        "project_create_failed",
      );
      return client.database.transaction((state) => {
        const projects = tableRows(state, "projects");
        let project = projects.find(
          (row) =>
            row.workspace_id === workspace.id &&
            row.slug === OPEN_PENCIL_STANDALONE_SLUG,
        );
        if (project && (project.deleted_at || project.archived_at)) {
          const prefix = `${OPEN_PENCIL_STANDALONE_SLUG}-archived-${String(project.id).slice(0, 8)}`;
          project.slug = projects.some(
            (row) => row.workspace_id === workspace.id && row.slug === prefix,
          )
            ? `${prefix}-${randomUUID()}`
            : prefix;
          project = undefined;
        }
        project ??= insertRecord(state, "projects", {
          workspace_id: workspace.id,
          name: OPEN_PENCIL_STANDALONE_NAME,
          slug: OPEN_PENCIL_STANDALONE_SLUG,
          created_by: viewer.profile.id,
        });
        const projectId = project.id;
        const candidates = tableRows(state, "canvases").filter(
          (row) => row.project_id === projectId && !row.deleted_at,
        );
        const workflow = candidates.filter(
          (row) => row.canvas_type === "workflow",
        );
        const canvas =
          workflow.find((row) => row.is_primary) ??
          workflow[0] ??
          insertRecord(state, "canvases", {
            project_id: projectId,
            name: "Main Canvas",
            canvas_type: "workflow",
            content: emptyWorkflowContent,
            created_by: viewer.profile.id,
            is_primary: true,
          });
        for (const candidate of candidates)
          if (candidate !== canvas && candidate.is_primary)
            candidate.is_primary = false;
        canvas.is_primary = true;
        pruneProjectFolders(state, workspace.id);
        return {
          projectId: String(projectId),
          canvasId: String(canvas.id),
          projectName: String(project.name),
          slug: OPEN_PENCIL_STANDALONE_SLUG,
        };
      }, projectFolderTables);
    },
    async listProjects(user) {
      // Skip bootstrap for read-only queries — user is already authenticated,
      // and /api/viewer handles bootstrap on page load.
      const client = options.createUserClient(user.accessToken);
      const workspace = await resolvePersonalWorkspace(
        client,
        user.id,
        "project_query_failed",
      );
      const { data: projects, error: projectQueryError } = await client
        .from("projects")
        .select(
          "id, name, slug, description, created_at, updated_at, workspace_id, thumbnail_path",
        )
        .eq("workspace_id", workspace.id)
        .is("archived_at", null)
        .order("updated_at", { ascending: false });

      if (projectQueryError) {
        throw new ProjectServiceError(
          "project_query_failed",
          PROJECT_QUERY_FAILED_MESSAGE,
          500,
        );
      }

      if (!projects.length) {
        return [];
      }

      const { data: canvases, error: canvasQueryError } = await client
        .from("canvases")
        .select("id, name, is_primary, project_id, canvas_type, content")
        .in(
          "project_id",
          projects.map((project) => project.id),
        )
        .eq("is_primary", true);

      if (canvasQueryError) {
        throw new ProjectServiceError(
          "project_query_failed",
          PROJECT_QUERY_FAILED_MESSAGE,
          500,
        );
      }

      const primaryCanvasByProjectId = new Map(
        canvases.map((canvas) => [canvas.project_id, canvas]),
      );

      // Generate short-lived URLs for private project thumbnails.
      const thumbnailUrls = await generateThumbnailUrls(
        client,
        projects.filter((p) => p.thumbnail_path),
        options,
      );

      return projects.map((project) => {
        const canvas = primaryCanvasByProjectId.get(project.id);

        if (!canvas) {
          throw new ProjectServiceError(
            "project_query_failed",
            PROJECT_QUERY_FAILED_MESSAGE,
            500,
          );
        }

        return mapProjectSummary({
          canvas,
          project,
          thumbnailUrl: (() => {
            const assetId = workflowThumbnailAssetId(canvas.content);
            return (
              thumbnailUrls.get(project.id) ??
              (assetId
                ? `${options.localBaseUrl ?? "http://localhost:3001"}/api/uploads/${encodeURIComponent(assetId)}/file`
                : null)
            );
          })(),
          workspace,
        });
      });
    },

    async saveThumbnail(user, projectId, buffer, mimeType) {
      const client = options.createUserClient(user.accessToken);

      // Resolve workspace_id — RLS requires first path segment to be the workspace UUID
      const { data: proj } = await client
        .from("projects")
        .select("workspace_id")
        .eq("id", projectId)
        .single();
      if (!proj) {
        throw new ProjectServiceError(
          "project_create_failed",
          "Project not found.",
          404,
        );
      }

      const ext = mimeType === "image/webp" ? "webp" : "png";
      const objectPath = `${proj.workspace_id}/${projectId}/thumbnail.${ext}`;

      if (options.localStorageRoot) {
        try {
          await writeLocalAsset(
            options.localStorageRoot,
            THUMBNAIL_BUCKET,
            objectPath,
            buffer,
            true,
          );
        } catch (error) {
          throw new ProjectServiceError(
            "project_create_failed",
            `Thumbnail upload failed: ${error instanceof Error ? error.message : "local write failed"}`,
            500,
          );
        }
      } else {
        const { error: uploadError } = await client.storage
          .from(THUMBNAIL_BUCKET)
          .upload(objectPath, buffer, { contentType: mimeType, upsert: true });

        if (uploadError) {
          throw new ProjectServiceError(
            "project_create_failed",
            `Thumbnail upload failed: ${uploadError.message}`,
            500,
          );
        }
      }

      const { error: updateError } = await client
        .from("projects")
        .update({ thumbnail_path: objectPath })
        .eq("id", projectId);

      if (updateError) {
        throw new ProjectServiceError(
          "project_create_failed",
          "Failed to save thumbnail reference.",
          500,
        );
      }

      const thumbnailUrl = options.localStorageRoot
        ? localStorageObjectUrl(
            options.localBaseUrl ?? "http://localhost:3001",
            THUMBNAIL_BUCKET,
            objectPath,
          )
        : await createThumbnailUrl(client, objectPath);
      if (!thumbnailUrl) {
        throw new ProjectServiceError(
          "project_create_failed",
          "Thumbnail URL creation failed.",
          500,
        );
      }

      return { thumbnailUrl };
    },

    async updateProject(user, projectId, input) {
      const client = options.createUserClient(user.accessToken);

      const payload: Record<string, unknown> = {};
      if (input.name !== undefined) payload.name = input.name;

      if (Object.keys(payload).length === 0) {
        return;
      }

      const { error: updateError, count } = await client
        .from("projects")
        .update(payload)
        .eq("id", projectId);

      if (updateError) {
        throw new ProjectServiceError(
          "project_update_failed",
          PROJECT_UPDATE_FAILED_MESSAGE,
          500,
        );
      }

      if (count === 0) {
        throw new ProjectServiceError(
          "project_not_found",
          PROJECT_NOT_FOUND_MESSAGE,
          404,
        );
      }
    },
  };
}

async function ensureFoundation(
  viewerService: ViewerService,
  user: AuthenticatedUser,
  errorCode: "project_create_failed" | "project_query_failed",
) {
  try {
    return await viewerService.ensureViewer(user);
  } catch (error) {
    if (error instanceof BootstrapError) {
      throw new ProjectServiceError(
        errorCode,
        errorCode === "project_create_failed"
          ? PROJECT_CREATE_FAILED_MESSAGE
          : PROJECT_QUERY_FAILED_MESSAGE,
        500,
      );
    }
    throw error;
  }
}

async function resolvePersonalWorkspace(
  client: LocalClient,
  userId: string,
  errorCode: "project_create_failed" | "project_query_failed",
) {
  const { data, error } = await client
    .from("workspaces")
    .select("id, name, type, owner_user_id")
    .eq("owner_user_id", userId)
    .eq("type", "personal")
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (error || !data) {
    throw new ProjectServiceError(
      errorCode,
      errorCode === "project_create_failed"
        ? PROJECT_CREATE_FAILED_MESSAGE
        : PROJECT_QUERY_FAILED_MESSAGE,
      500,
    );
  }

  return {
    id: data.id,
    name: data.name,
    ownerUserId: data.owner_user_id,
    type: data.type,
  } as const;
}

function mapProjectCreateError(error: { code?: string; message?: string }) {
  if (error.code === "23505") {
    return new ProjectServiceError(
      "project_slug_taken",
      PROJECT_SLUG_TAKEN_MESSAGE,
      409,
    );
  }

  return new ProjectServiceError(
    "project_create_failed",
    PROJECT_CREATE_FAILED_MESSAGE,
    500,
  );
}

function mapProjectSummary(options: {
  canvas: {
    canvas_type?: string;
    id: string;
    is_primary: boolean;
    name: string;
  };
  project: {
    created_at: string;
    description: string | null;
    id: string;
    name: string;
    slug: string;
    updated_at: string;
  };
  thumbnailUrl?: string | null;
  workspace: {
    id: string;
    name: string;
    ownerUserId: string;
    type: "personal" | "team";
  };
}): ProjectSummary {
  return {
    createdAt: options.project.created_at,
    description: options.project.description,
    id: options.project.id,
    name: options.project.name,
    primaryCanvas: {
      id: options.canvas.id,
      isPrimary: options.canvas.is_primary,
      name: options.canvas.name,
      canvasType: "workflow",
    },
    slug: options.project.slug,
    ...(options.thumbnailUrl ? { thumbnailUrl: options.thumbnailUrl } : {}),
    updatedAt: options.project.updated_at,
    workspace: {
      id: options.workspace.id,
      name: options.workspace.name,
      ownerUserId: options.workspace.ownerUserId,
      type: options.workspace.type,
    },
  };
}

function normalizeDescription(description: string | undefined) {
  const normalized = description?.trim();
  return normalized || null;
}

function slugify(value: string) {
  const base = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

  const suffix = Math.random().toString(36).slice(2, 8);
  return base ? `${base}-${suffix}` : `project-${suffix}`;
}

async function generateThumbnailUrls(
  client: LocalClient,
  projects: Array<{ id: string; thumbnail_path: string | null }>,
  options: { localStorageRoot?: string; localBaseUrl?: string },
): Promise<Map<string, string>> {
  const urlMap = new Map<string, string>();
  if (projects.length === 0) {
    return urlMap;
  }

  await Promise.all(
    projects.map(async (project) => {
      if (!project.thumbnail_path) return;

      if (options.localStorageRoot) {
        urlMap.set(
          project.id,
          localStorageObjectUrl(
            options.localBaseUrl ?? "http://localhost:3001",
            THUMBNAIL_BUCKET,
            project.thumbnail_path,
          ),
        );
        return;
      }

      const { data, error } = await client.storage
        .from(THUMBNAIL_BUCKET)
        .createSignedUrl(project.thumbnail_path, THUMBNAIL_URL_EXPIRY_SECONDS);
      if (error || !data?.signedUrl) {
        structuredLogger.warn("project_thumbnail_url_failed", {
          error,
          projectId: project.id,
        });
        return;
      }
      urlMap.set(project.id, data.signedUrl);
    }),
  );
  return urlMap;
}

async function createThumbnailUrl(
  client: LocalClient,
  objectPath: string,
): Promise<string | null> {
  const { data, error } = await client.storage
    .from(THUMBNAIL_BUCKET)
    .createSignedUrl(objectPath, THUMBNAIL_URL_EXPIRY_SECONDS);
  return error ? null : (data?.signedUrl ?? null);
}
