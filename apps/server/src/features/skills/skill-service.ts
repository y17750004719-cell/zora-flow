import type { SkillCreateRequest, SkillUpdateRequest } from "@zora/shared";
import { dynamicFrom } from "../../database/dynamic.js";
import type { FileState, RecordData } from "../../database/file-store.js";
import {
  deleteRecords,
  insertRecord,
  validateRecord,
} from "../../database/records.js";
import type { AuthenticatedUser, LocalClient } from "../../database/user.js";
import type { ViewerService } from "../bootstrap/ensure-user-foundation.js";
import { installFromMarketplace } from "./marketplace-service.js";
import {
  type ImportedSkill,
  importSkillFromUrl,
} from "./skill-import-service.js";
import {
  type SkillFileRow,
  type SkillRow,
  type WorkspaceInstalledRow,
  mapSkillDetailRow,
  mapSkillFileRow,
  mapSkillRow,
} from "./skill-mapping.js";

export class SkillServiceError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode = 500,
  ) {
    super(message);
  }
}

function uniqueSlug(state: FileState, name: string, exceptId?: unknown) {
  const base =
    name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 100) || "skill";
  let slug = base;
  let suffix = 1;
  while (
    (state.skills ?? []).some((row) => row.id !== exceptId && row.slug === slug)
  ) {
    const ending = `-${suffix++}`;
    slug = `${base.slice(0, 100 - ending.length)}${ending}`;
  }
  return slug;
}

function filesFor(state: FileState, id: unknown) {
  return (state.skill_files ?? [])
    .filter((row) => row.skill_id === id)
    .sort((a, b) => String(a.file_path).localeCompare(String(b.file_path)))
    .map((row) => mapSkillFileRow(row as SkillFileRow));
}

function saveSkill(
  state: FileState,
  user: AuthenticatedUser,
  values: RecordData,
  files: SkillCreateRequest["files"] = [],
  workspaceId?: string,
) {
  const row = insertRecord(state, "skills", {
    ...values,
    slug: uniqueSlug(state, String(values.name)),
    created_by: user.id,
  });
  for (const file of files) {
    if (
      file.filePath.includes("\\") ||
      file.filePath.startsWith("/") ||
      file.filePath
        .split("/")
        .some((part) => !part || part === "." || part === "..")
    )
      throw new SkillServiceError(
        "skill_create_failed",
        "Invalid skill file path.",
        400,
      );
    insertRecord(state, "skill_files", {
      skill_id: row.id,
      file_path: file.filePath,
      content: file.content,
      mime_type: file.mimeType ?? "text/plain",
    });
  }
  if (workspaceId)
    insertRecord(state, "workspace_skills", {
      workspace_id: workspaceId,
      skill_id: row.id,
      installed_by: user.id,
      enabled: true,
    });
  return {
    ...mapSkillDetailRow(row as SkillRow),
    files: filesFor(state, row.id),
  };
}

export type SkillService = ReturnType<typeof createSkillService>;

export function createSkillService(options: {
  createUserClient: (accessToken: string) => LocalClient;
  viewerService: ViewerService;
}) {
  const clientFor = (user: AuthenticatedUser) =>
    options.createUserClient(user.accessToken);
  async function write<T>(
    user: AuthenticatedUser,
    code: string,
    tables: string[],
    operation: (state: FileState) => T,
  ): Promise<T> {
    try {
      return await clientFor(user).database.transaction(operation, tables);
    } catch (error) {
      if (error instanceof SkillServiceError) throw error;
      throw new SkillServiceError(code, "Unable to save skill changes.");
    }
  }
  function requireOwned(state: FileState, user: AuthenticatedUser, id: string) {
    const row = state.skills?.find(
      (row) =>
        row.id === id && row.created_by === user.id && row.source !== "system",
    );
    if (!row)
      throw new SkillServiceError(
        "skill_not_found",
        "Skill not found or you do not have permission to modify it.",
        404,
      );
    return row;
  }
  async function workspaceId(user: AuthenticatedUser) {
    return (await options.viewerService.ensureViewer(user)).workspace.id;
  }
  async function persistImport(
    user: AuthenticatedUser,
    imported: ImportedSkill,
    packageName?: string,
  ) {
    const workspace = await workspaceId(user);
    return write(
      user,
      "skill_import_failed",
      ["skills", "skill_files", "workspace_skills", "workspaces"],
      (state) =>
        saveSkill(
          state,
          user,
          {
            name: imported.manifest.name,
            description: imported.manifest.description,
            author: imported.manifest.author ?? "unknown",
            version: imported.manifest.version ?? "1.0",
            license: imported.manifest.license ?? null,
            category: "custom",
            source: "user",
            skill_content: imported.skillContent,
            metadata: {
              ...imported.manifest.metadata,
              source_url: imported.sourceUrl,
              ...(packageName ? { package_name: packageName } : {}),
            },
          },
          imported.files,
          workspace,
        ),
    );
  }
  async function setInstalled(
    user: AuthenticatedUser,
    id: string,
    enabled: boolean,
  ) {
    const workspace = await workspaceId(user);
    await write(
      user,
      "skill_install_failed",
      ["skills", "workspaces", "workspace_skills"],
      (state) => {
        if (!state.skills?.some((row) => row.id === id))
          throw new SkillServiceError(
            "skill_not_found",
            "Skill not found.",
            404,
          );
        const previous = state.workspace_skills?.find(
          (row) => row.workspace_id === workspace && row.skill_id === id,
        );
        if (previous)
          Object.assign(previous, {
            enabled,
            updated_at: new Date().toISOString(),
          });
        else
          insertRecord(state, "workspace_skills", {
            workspace_id: workspace,
            skill_id: id,
            enabled,
            installed_by: user.id,
          });
      },
    );
  }
  return {
    async list(user: AuthenticatedUser) {
      const result = await dynamicFrom<SkillRow[]>(clientFor(user), "skills")
        .select("*")
        .order("is_featured", { ascending: false })
        .order("name", { ascending: true });
      if (result.error)
        throw new SkillServiceError(
          "skill_query_failed",
          "Unable to load skills.",
        );
      return (result.data ?? []).map(mapSkillRow);
    },
    async files(user: AuthenticatedUser, id: string) {
      const result = await dynamicFrom<SkillFileRow[]>(
        clientFor(user),
        "skill_files",
      )
        .select("*")
        .eq("skill_id", id)
        .order("file_path", { ascending: true });
      if (result.error)
        throw new SkillServiceError(
          "skill_file_query_failed",
          "Unable to load skill files.",
        );
      return (result.data ?? []).map(mapSkillFileRow);
    },
    async detail(user: AuthenticatedUser, id: string) {
      const result = await dynamicFrom<SkillRow | null>(
        clientFor(user),
        "skills",
      )
        .select("*")
        .eq("id", id)
        .maybeSingle();
      if (result.error)
        throw new SkillServiceError(
          "skill_query_failed",
          "Unable to load skill.",
        );
      if (!result.data)
        throw new SkillServiceError("skill_not_found", "Skill not found.", 404);
      return {
        ...mapSkillDetailRow(result.data),
        files: await this.files(user, id),
      };
    },
    create(user: AuthenticatedUser, input: SkillCreateRequest) {
      return write(
        user,
        "skill_create_failed",
        ["skills", "skill_files"],
        (state) =>
          saveSkill(
            state,
            user,
            {
              name: input.name,
              description: input.description,
              category: input.category,
              skill_content: input.skillContent,
              icon_name: input.iconName ?? null,
              source: "user",
            },
            input.files,
          ),
      );
    },
    update(user: AuthenticatedUser, id: string, input: SkillUpdateRequest) {
      return write(user, "skill_update_failed", ["skills"], (state) => {
        const previous = requireOwned(state, user, id);
        const patch: RecordData = {};
        for (const [from, to] of Object.entries({
          name: "name",
          description: "description",
          category: "category",
          skillContent: "skill_content",
          iconName: "icon_name",
        })) {
          const value = input[from as keyof SkillUpdateRequest];
          if (value !== undefined) patch[to] = value;
        }
        if (!Object.keys(patch).length)
          throw new SkillServiceError(
            "skill_update_failed",
            "No fields to update.",
            400,
          );
        if (input.name !== undefined)
          patch.slug = uniqueSlug(state, input.name, id);
        const updated = {
          ...previous,
          ...patch,
          updated_at: new Date().toISOString(),
        };
        validateRecord(state, "skills", updated, previous);
        Object.assign(previous, updated);
        return mapSkillDetailRow(previous as SkillRow);
      });
    },
    async remove(user: AuthenticatedUser, id: string) {
      await write(
        user,
        "skill_delete_failed",
        ["skills", "skill_files", "workspace_skills"],
        (state) =>
          deleteRecords(state, "skills", [requireOwned(state, user, id)]),
      );
    },
    async importUrl(user: AuthenticatedUser, url: string) {
      return persistImport(user, await importSkillFromUrl(url));
    },
    async importMarketplace(user: AuthenticatedUser, name: string) {
      const result = await installFromMarketplace(name);
      return persistImport(user, result.imported, result.packageName);
    },
    async listInstalled(user: AuthenticatedUser) {
      const workspace = await workspaceId(user);
      const result = await dynamicFrom<WorkspaceInstalledRow[]>(
        clientFor(user),
        "workspace_skills",
      )
        .select("skill_id, enabled, installed_at, skills(*)")
        .eq("workspace_id", workspace)
        .order("installed_at", { ascending: false });
      if (result.error)
        throw new SkillServiceError(
          "skill_query_failed",
          "Unable to load workspace skills.",
        );
      return (result.data ?? []).flatMap((row) =>
        row.skills
          ? [
              {
                ...mapSkillRow(row.skills),
                installed: true,
                enabled: row.enabled,
                installedAt: row.installed_at,
              },
            ]
          : [],
      );
    },
    install: (user: AuthenticatedUser, id: string) =>
      setInstalled(user, id, true),
    toggle: setInstalled,
    async uninstall(user: AuthenticatedUser, id: string) {
      const workspace = await workspaceId(user);
      await write(
        user,
        "skill_uninstall_failed",
        ["workspace_skills"],
        (state) => {
          const rows = state.workspace_skills ?? [];
          const remaining = rows.filter(
            (row) => row.workspace_id !== workspace || row.skill_id !== id,
          );
          if (remaining.length === rows.length)
            throw new SkillServiceError(
              "skill_not_found",
              "Skill is not installed in this workspace.",
              404,
            );
          state.workspace_skills = remaining;
        },
      );
    },
  };
}
