import { isDeepStrictEqual } from "node:util";
import {
  LOCAL_USER_EMAIL,
  LOCAL_USER_ID,
  LOCAL_USER_NAME,
  LOCAL_WORKSPACE_ID,
} from "@zora/shared";
import { tableRows } from "./file-store.js";
import type { FileState, RecordData } from "./file-store.js";
import { dataError, insertRecord } from "./records.js";

export function bootstrapViewer(state: FileState) {
  const profile =
    tableRows(state, "profiles").find((p) => p.id === LOCAL_USER_ID) ??
    insertRecord(state, "profiles", {
      id: LOCAL_USER_ID,
      email: LOCAL_USER_EMAIL,
      display_name: LOCAL_USER_NAME,
    });
  if (profile.email === "local@loomic.app") profile.email = LOCAL_USER_EMAIL;
  const workspace =
    tableRows(state, "workspaces").find((w) => w.id === LOCAL_WORKSPACE_ID) ??
    insertRecord(state, "workspaces", {
      id: LOCAL_WORKSPACE_ID,
      name: "My Workspace",
      owner_user_id: LOCAL_USER_ID,
      type: "personal",
    });
  return {
    profile: {
      id: profile.id,
      email: profile.email,
      displayName: profile.display_name,
      avatarUrl: profile.avatar_url,
    },
    workspace: {
      id: workspace.id,
      name: workspace.name,
      type: workspace.type,
      ownerUserId: workspace.owner_user_id,
    },
    membership: {
      userId: LOCAL_USER_ID,
      workspaceId: LOCAL_WORKSPACE_ID,
      role: "owner",
    },
  };
}

export function enqueue(
  state: FileState,
  queue: string,
  message: RecordData,
  delay = 0,
) {
  const msgId = Math.max(
    Date.now() * 1000,
    ...tableRows(state, "queue_messages").map((m) => Number(m.msg_id) + 1),
  );
  const now = new Date().toISOString();
  tableRows(state, "queue_messages").push({
    msg_id: msgId,
    queue,
    read_ct: 0,
    enqueued_at: now,
    vt: new Date(Date.now() + delay * 1000).toISOString(),
    message,
  });
  return msgId;
}

export function runOperation(
  state: FileState,
  name: string,
  args: RecordData = {},
): unknown {
  if (name === "bootstrap_local_viewer") return bootstrapViewer(state);
  if (name === "create_project_with_canvas_local") {
    if (
      args.p_user_id !== LOCAL_USER_ID ||
      args.p_workspace_id !== LOCAL_WORKSPACE_ID
    )
      throw dataError("Expected the local user and workspace", "42501");
    const project = insertRecord(state, "projects", {
      workspace_id: args.p_workspace_id,
      created_by: args.p_user_id,
      name: args.p_name,
      slug: args.p_slug,
      description: args.p_description || null,
    });
    const canvas = insertRecord(state, "canvases", {
      canvas_type: "workflow",
      ...(args.p_canvas_content ? { content: args.p_canvas_content } : {}),
      project_id: project.id,
      created_by: args.p_user_id,
      name: args.p_canvas_name ?? "Main Canvas",
      is_primary: true,
    });
    return { project, canvas };
  }
  if (name === "create_job_and_enqueue") {
    if (
      args.p_created_by !== LOCAL_USER_ID ||
      args.p_workspace_id !== LOCAL_WORKSPACE_ID
    )
      throw dataError("Expected the local user and workspace", "42501");
    if (
      typeof args.p_queue_name !== "string" ||
      !/^[a-z][a-z0-9_]*_jobs$/.test(args.p_queue_name)
    )
      throw dataError("Queue does not match job type");
    const project = tableRows(state, "projects").find(
      (p) => p.id === args.p_project_id,
    );
    const canvas = tableRows(state, "canvases").find(
      (c) => c.id === args.p_canvas_id,
    );
    const session = tableRows(state, "chat_sessions").find(
      (s) => s.id === args.p_session_id,
    );
    if (
      args.p_project_id &&
      (!project || project.workspace_id !== args.p_workspace_id)
    )
      throw dataError("Invalid project");
    if (
      args.p_canvas_id &&
      (!canvas ||
        (args.p_project_id && canvas.project_id !== args.p_project_id))
    )
      throw dataError("Invalid canvas");
    if (
      args.p_session_id &&
      (!session || (args.p_canvas_id && session.canvas_id !== args.p_canvas_id))
    )
      throw dataError("Invalid session");
    // The same agent request may be replayed after compaction or a process restart.
    if (args.p_idempotency_key) {
      const payload = (value: unknown) => {
        const {
          title: _title,
          placement: _placement,
          ...rest
        } = (value ?? {}) as Record<string, unknown>;
        return rest;
      };
      const existing = tableRows(state, "background_jobs").find(
        (job) =>
          job.created_by === args.p_created_by &&
          job.workspace_id === args.p_workspace_id &&
          job.canvas_id === args.p_canvas_id &&
          job.session_id === args.p_session_id &&
          job.job_type === args.p_job_type &&
          (job.idempotency_key === args.p_idempotency_key ||
            (Array.isArray(job.idempotency_keys) &&
              job.idempotency_keys.includes(args.p_idempotency_key)) ||
            (!args.p_strict_idempotency &&
              ["queued", "running"].includes(String(job.status)) &&
              isDeepStrictEqual(
                payload(job.payload),
                payload(args.p_payload),
              ))),
      );
      if (existing) {
        if (
          args.p_strict_idempotency &&
          !isDeepStrictEqual(payload(existing.payload), payload(args.p_payload))
        )
          throw dataError(
            "Idempotency key conflicts with prior job input",
            "23505",
          );
        const keys = Array.isArray(existing.idempotency_keys)
          ? existing.idempotency_keys
          : [];
        if (
          existing.idempotency_key !== args.p_idempotency_key &&
          !keys.includes(args.p_idempotency_key)
        )
          existing.idempotency_keys = [...keys, args.p_idempotency_key];
        return [existing];
      }
    }
    const input = Object.fromEntries(
      Object.entries(args)
        .filter(([key]) => key !== "p_strict_idempotency")
        .map(([key, value]) => [key.replace(/^p_/, ""), value]),
    );
    const job = insertRecord(state, "background_jobs", {
      ...input,
      ...(["image_generation", "midjourney_generation"].includes(
        String(args.p_job_type),
      )
        ? { max_attempts: 1 }
        : {}),
    });
    enqueue(state, String(args.p_queue_name), {
      job_id: job.id,
      job_type: job.job_type,
      workspace_id: job.workspace_id,
      canvas_id: job.canvas_id,
      session_id: job.session_id,
    });
    return [job];
  }
  if (name === "increment_job_attempt") {
    const job = tableRows(state, "background_jobs").find(
      (j) => j.id === args.p_job_id,
    );
    if (!job) throw dataError("Job not found");
    job.attempt_count = Number(job.attempt_count) + 1;
    job.updated_at = new Date().toISOString();
    return [
      { attempt_count: job.attempt_count, max_attempts: job.max_attempts },
    ];
  }
  throw dataError(`Unknown local operation: ${name}`);
}
