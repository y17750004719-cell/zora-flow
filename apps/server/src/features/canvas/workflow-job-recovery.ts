import type { WorkflowCanvasContent } from "@zora/shared";
import type { BackgroundJobType } from "@zora/shared";
import {
  getNodeDescriptors,
  imageActionDescriptors,
} from "../../addons/registry.js";
import type { LocalClient } from "../../database/user.js";

function recoveryLabel(kind?: string) {
  if (kind === "expand") return "扩图";
  if (kind === "upscale") return "高清";
  if (kind === "decompose") return "拆图层";
}

export async function recoverWorkflowJobs(
  client: LocalClient,
  canvasId: string,
  content: WorkflowCanvasContent,
) {
  const descriptors = getNodeDescriptors();
  const unresolved = content.nodes.filter((node) => {
    const descriptor = descriptors.find((item) => item.type === node.type);
    const { imageAction: action } = node.data;
    const data = node.data as Record<string, unknown>;
    const midjourneyRun =
      !action &&
      node.type === "image-generator" &&
      typeof data.mjRunKey === "string";
    return (
      (data.imageAction || descriptor?.jobType || midjourneyRun) &&
      !data.jobId &&
      (["queued", "running"].includes(String(data.status)) ||
        (data.status === "failed" &&
          (((action?.kind === "expand" || action?.kind === "decompose") &&
            (Boolean(action.requestId) ||
              imageActionDescriptors.some(
                ({ idempotencyField }) =>
                  typeof action[idempotencyField] === "string",
              ))) ||
            (action?.kind === "upscale" &&
              (Boolean(action.requestId) ||
                imageActionDescriptors.some(
                  ({ idempotencyField }) =>
                    typeof action[idempotencyField] === "string",
                ))))) ||
        Boolean(descriptor?.pendingField && data[descriptor.pendingField]) ||
        midjourneyRun)
    );
  });
  if (!unresolved.length) return;
  await client.database.ready();
  // A tab can close after enqueueing but before saving the job ID; fetch only the latest ID per unresolved node.
  const latestJob = client.database.sqlite.prepare(`
    SELECT id FROM background_jobs
    WHERE canvas_id = ? AND json_extract(data, '$.payload.node_id') = ? AND job_type = ?
      AND (? IS NULL OR json_extract(data,'$.idempotency_key') = ?)
      AND coalesce(deleted_at, '') = ''
    ORDER BY created_at DESC, rowid DESC LIMIT 1
  `);
  for (const node of unresolved) {
    const descriptor = descriptors.find((item) => item.type === node.type);
    const action = node.data.imageAction;
    const actionDescriptor =
      action &&
      imageActionDescriptors.find((item) =>
        action.source
          ? item.sourceType === action.source.type
          : typeof action[item.idempotencyField] === "string",
      );
    const label = recoveryLabel(action?.kind);
    const modelRequest = label && action?.requestId;
    const data = node.data as Record<string, unknown>;
    const midjourneyRun =
      !action &&
      node.type === "image-generator" &&
      typeof data.mjRunKey === "string"
        ? data.mjRunKey
        : undefined;
    const jobType = modelRequest
      ? "image_generation"
      : midjourneyRun
        ? "midjourney_generation"
        : action
          ? actionDescriptor?.jobType
          : descriptor?.jobType;

    const idempotencyKey = modelRequest
      ? `${action?.kind}:${modelRequest}`
      : midjourneyRun
        ? midjourneyRun
        : action && actionDescriptor
          ? action[actionDescriptor.idempotencyField]
          : descriptor?.idempotencyField
            ? data[descriptor.idempotencyField]
            : null;
    const canLookup =
      jobType && (!action || typeof idempotencyKey === "string");
    if (!canLookup && action?.kind !== "upscale") continue;
    const latest = canLookup
      ? (latestJob.get(
          canvasId,
          node.id,
          jobType as BackgroundJobType,
          idempotencyKey ?? null,
          idempotencyKey ?? null,
        ) as { id: string } | undefined)
      : undefined;
    const outputs = node.data.outputs as { jobId: string }[] | undefined;
    if (
      latest &&
      node.data.uncertainJobId !== latest.id &&
      !(node.data.status === "failed" && !canLookup) &&
      !outputs?.some((output) => output.jobId === latest.id)
    )
      node.data.jobId = latest.id;
    else if (action && label) {
      if (!latest) {
        action.source = undefined;
        action.requestId = undefined;
        for (const { idempotencyField } of imageActionDescriptors)
          action[idempotencyField] = undefined;
      }
      if (node.data.status !== "failed" || action.kind === "upscale") {
        node.data.status = "failed";
        node.data.error = `${label}任务未能恢复，请重试。`;
      }
    } else if (node.data.status !== "failed") node.data.status = "idle";
  }
}
