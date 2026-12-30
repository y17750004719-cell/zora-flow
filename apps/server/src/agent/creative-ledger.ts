import { randomUUID } from "node:crypto";
import type { BaseStore } from "@langchain/langgraph-checkpoint";
import { z } from "zod";
import type { LocalClient } from "../database/user.js";
import { estimateTokens } from "./token-estimator.js";

const imageRefSchema = z
  .string()
  .regex(/^(?:asset|message|canvas|generated):[\w:.-]+$/);
const dimensions = {
  width: z.number().positive().optional(),
  height: z.number().positive().optional(),
};
const originalRefSchema = z.object({
  index: z.number().int().positive(),
  imageRef: imageRefSchema,
  assetId: z.string().optional(),
  name: z.string().optional(),
  mimeType: z.string().optional(),
  ...dimensions,
  aspectRatio: z.string().optional(),
  role: z.enum(["primary", "reference"]).optional(),
  addedAt: z.string(),
});
const constraintSchema = z.object({
  id: z.string(),
  label: z.string(),
  keywords: z.array(z.string()),
  sourceRev: z.number().int().positive(),
  lockedAt: z.string(),
  active: z.boolean(),
  source: z.enum(["user", "prompt"]).optional(),
});
const shortObservation = z.string().trim().min(1).max(240);
export const criticObservationSchema = z.object({
  verdict: z.enum(["pass", "minor_issues", "major_issues"]),
  passedChecks: z.array(shortObservation).max(4),
  objectiveIssues: z.array(shortObservation).max(4),
  suggestedTweaks: z.array(shortObservation).max(3),
  recommendedInputRoute: z
    .enum(["original_refs_retry", "generated_edit", "none"])
    .optional(),
});
const criticReportSchema = criticObservationSchema.partial().extend({
  status: z.enum(["completed", "skipped"]),
  skipReason: z
    .enum([
      "job_pending",
      "vision_unsupported_by_profile",
      "vision_unsupported_by_rule",
      "vision_unsupported_cached",
      "vision_unsupported_runtime",
      "image_unavailable",
      "timeout",
      "aborted",
      "refusal",
      "error",
    ])
    .optional(),
  passedChecks: criticObservationSchema.shape.passedChecks,
  objectiveIssues: criticObservationSchema.shape.objectiveIssues,
  suggestedTweaks: criticObservationSchema.shape.suggestedTweaks,
  inspectedRefCount: z.number().int().min(0).max(3).optional(),
  durationMs: z.number().nonnegative().optional(),
  createdAt: z.string(),
});
const creativeRevisionSchema = z.object({
  rev: z.number().int().positive(),
  parentRev: z.number().int().positive().nullable(),
  mode: z.enum([
    "text_to_image",
    "initial_from_refs",
    "original_refs_retry",
    "generated_edit",
  ]),
  title: z.string(),
  fullPrompt: z.string(),
  inputImages: z.array(imageRefSchema),
  model: z.string().optional(),
  aspectRatio: z.string().optional(),
  size: z.string().optional(),
  aspectRatioSource: z
    .enum(["explicit", "harness_primary_ref_fallback", "provider_or_default"])
    .optional(),
  status: z.enum(["pending", "completed", "failed"]),
  jobId: z.string().optional(),
  assetId: z.string().optional(),
  outputImageRef: imageRefSchema.optional(),
  ...dimensions,
  changedDimensions: z.array(z.string()),
  criticReport: criticReportSchema.optional(),
  error: z.string().optional(),
  errorCode: z.string().optional(),
  createdAt: z.string(),
  completedAt: z.string().optional(),
});
const creativeTaskSchema = z.object({
  taskId: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  originalRefs: z.array(originalRefSchema),
  lockedConstraints: z.array(constraintSchema),
  activeBaselineRev: z.number().int().positive().nullable(),
  revisions: z.array(creativeRevisionSchema).max(30),
});
export const creativeTaskLedgerSchema = z.object({
  version: z.literal(1),
  sessionId: z.string().optional(),
  threadId: z.string().optional(),
  activeTaskId: z.string().nullable(),
  tasks: z.array(creativeTaskSchema).max(5),
  updatedAt: z.string(),
});
export type CreativeTaskLedger = z.infer<typeof creativeTaskLedgerSchema>;
export type CreativeTask = z.infer<typeof creativeTaskSchema>;
export type CreativeRevision = z.infer<typeof creativeRevisionSchema>;
export type CreativeRevisionStatus = CreativeRevision["status"];
export type CreativeRevisionMode = CreativeRevision["mode"];
export type OriginalRefEntry = z.infer<typeof originalRefSchema>;
export type LockedConstraint = z.infer<typeof constraintSchema>;
export type CriticReport = z.infer<typeof criticReportSchema>;

type LedgerScope = Pick<CreativeTaskLedger, "sessionId" | "threadId"> & {
  contextKey: string;
};
const ledgerLocks = new Map<string, Promise<void>>();

async function withLedgerLock<T>(
  key: string,
  operation: () => Promise<T>,
): Promise<T> {
  const result = (ledgerLocks.get(key) ?? Promise.resolve()).then(operation);
  const tail = result.then(
    () => {},
    () => {},
  );
  ledgerLocks.set(key, tail);
  try {
    return await result;
  } finally {
    if (ledgerLocks.get(key) === tail) ledgerLocks.delete(key);
  }
}

export function createCreativeLedgerStore(store?: BaseStore) {
  const memory = new Map<string, CreativeTaskLedger>();
  return {
    // Read inside the lock even when the caller already has a snapshot.
    async update(
      scope: LedgerScope,
      change: (ledger: CreativeTaskLedger) => boolean | Promise<boolean>,
    ) {
      const { threadId, sessionId, contextKey } = scope;
      const key = threadId ?? sessionId ?? contextKey;
      return withLedgerLock(key, async () => {
        const namespace =
          store && threadId
            ? ["threads", threadId, "creative-ledger"]
            : undefined;
        const value =
          namespace && store
            ? (await store.get(namespace, "v1"))?.value
            : memory.get(key);
        const ledger =
          value === undefined
            ? {
                version: 1 as const,
                threadId,
                sessionId,
                activeTaskId: null,
                tasks: [],
                updatedAt: new Date().toISOString(),
              }
            : creativeTaskLedgerSchema.parse(value);
        if (await change(ledger)) {
          ledger.updatedAt = new Date().toISOString();
          if (namespace && store) await store.put(namespace, "v1", ledger);
          else memory.set(key, ledger);
        }
        return ledger;
      });
    },
    dispose: () => memory.clear(),
  };
}

export function activeCreativeTask(ledger?: CreativeTaskLedger) {
  return ledger?.tasks.find((task) => task.taskId === ledger.activeTaskId);
}

export function startCreativeTask(ledger: CreativeTaskLedger, now: string) {
  const task: CreativeTask = {
    taskId: randomUUID(),
    createdAt: now,
    updatedAt: now,
    originalRefs: [],
    lockedConstraints: [],
    activeBaselineRev: null,
    revisions: [],
  };
  ledger.activeTaskId = task.taskId;
  ledger.tasks.push(task);
  if (ledger.tasks.length > 5) {
    const oldest = ledger.tasks
      .filter((item) => item !== task)
      .reduce((a, b) => (a.updatedAt <= b.updatedAt ? a : b));
    ledger.tasks.splice(ledger.tasks.indexOf(oldest), 1);
  }
  return task;
}

export function requestedRollback(text: string, task?: CreativeTask) {
  if (!task) return undefined;
  const match = text.match(
    /第\s*(\d+)\s*版|版本\s*(\d+)|\brev(?:ision)?\s*#?(\d+)\b/i,
  );
  const completed = task.revisions.filter(
    ({ status }) => status === "completed",
  );
  const explicitPrevious =
    /回到\s*上一版|恢复(?:到)?\s*上一版|撤回到\s*上一版/.test(text);
  const rev = match
    ? Number(match[1] ?? match[2] ?? match[3])
    : /上一版/.test(text)
      ? completed.at(explicitPrevious && completed.length >= 2 ? -2 : -1)?.rev
      : /最初(?:那)?版/.test(text)
        ? task.revisions[0]?.rev
        : undefined;
  return task.revisions.find((item) => item.rev === rev)?.rev;
}

export function canonicalImageRef(
  raw: string,
  known: ReadonlySet<string> = new Set(),
) {
  if (imageRefSchema.safeParse(raw).success) return raw;
  if (
    /^[\w.-]+$/.test(raw) &&
    (known.has(`asset:${raw}`) ||
      /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(raw))
  )
    return `asset:${raw}`;
  return undefined;
}

export function imageRefAssetId(ref: string) {
  return ref.startsWith("asset:") ? ref.slice(6) : undefined;
}

export function ledgerText(text: string) {
  return text
    .replace(/data:image\/[^\s"'<>]+/gi, "[inline image omitted]")
    .replace(
      /(https?:\/\/[^\s"'<>?]+)\?([^\s"'<>]+)/gi,
      (url, path: string, query: string) =>
        /(?:^|&)(?:signature|sig|token|auth_key|ossaccesskeyid|x-amz-[^=]+|x-goog-[^=]+|x-oss-[^=]+)=/i.test(
          query,
        )
          ? path
          : url,
    );
}

const cancelConstraint =
  /取消|去掉|移除|不要再|不再|改为|改成|\b(?:remove|drop|replace|change|no longer|instead)\b/i;
const preserveConstraint =
  /保留|保持|维持|锁定|不得|不能|不要|不戴|无眼镜|\b(?:keep|retain|preserve|maintain|must not|do not|without|no glasses)\b/i;
const constraintAliases = [
  /无眼镜|不戴眼镜|不要眼镜|\b(?:no glasses|without glasses|no eyewear)\b/i,
  /手[^。；，,.]{0,12}暖光|\bwarm (?:light|lighting)\b[^.;,]{0,24}\bhands?\b|\bhands?\b[^.;,]{0,24}\bwarm (?:light|lighting)\b/i,
];

function clauses(text: string) {
  return text
    .split(/[\n。；;！？!?，,]|\.\s+/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function changesConstraint(
  text: string,
  constraint: Pick<LockedConstraint, "keywords">,
) {
  return clauses(text).some(
    (part) =>
      cancelConstraint.test(part) &&
      constraint.keywords.some((word) =>
        part.toLowerCase().includes(word.toLowerCase()),
      ),
  );
}

export function updateLockedConstraints(
  task: CreativeTask,
  revision: CreativeRevision,
  userText: string,
) {
  for (const constraint of task.lockedConstraints) {
    if (constraint.active && changesConstraint(userText, constraint))
      constraint.active = false;
  }
  const previous = task.revisions.find(({ rev }) => rev === revision.parentRev);
  const userLabels = new Set(clauses(userText));
  for (const label of new Set([
    ...userLabels,
    ...clauses(revision.fullPrompt),
  ])) {
    if (
      !preserveConstraint.test(label) ||
      cancelConstraint.test(label) ||
      label.length > 140
    )
      continue;
    const start = label
      .toLowerCase()
      .replace(
        /^.*?(?:保留|保持|维持|锁定|\b(?:keep|retain|preserve|maintain)\b)\s*/i,
        "",
      );
    const alias = constraintAliases.find((pattern) => pattern.test(label));
    const keywords =
      alias === constraintAliases[0]
        ? [
            "无眼镜",
            "不戴眼镜",
            "不要眼镜",
            "no glasses",
            "without glasses",
            "no eyewear",
          ]
        : alias === constraintAliases[1]
          ? ["暖光", "warm light"]
          : [start || label.toLowerCase()];
    const source = userLabels.has(label) ? "user" : "prompt";
    if (source === "prompt" && previous?.fullPrompt.includes(label)) continue;
    if (changesConstraint(userText, { keywords })) continue;
    const matching = task.lockedConstraints.find(
      (item) =>
        item.active && item.keywords.some((word) => keywords.includes(word)),
    );
    if (matching) {
      if (source === "user") matching.source = source;
      continue;
    }
    task.lockedConstraints.push({
      id: `c${revision.rev}-${task.lockedConstraints.length + 1}`,
      label,
      keywords,
      sourceRev: revision.rev,
      lockedAt: revision.createdAt,
      active: true,
      source,
    });
  }
  const retained = task.lockedConstraints
    .filter(({ active }) => active)
    .sort((a, b) => Number(a.source === "user") - Number(b.source === "user"))
    .slice(-12);
  const active = new Set(retained);
  const inactive = task.lockedConstraints
    .filter((item) => !active.has(item))
    .slice(-24);
  for (const item of inactive) item.active = false;
  task.lockedConstraints = [...inactive, ...retained];
}

export function recordCreativeRevision(
  task: CreativeTask,
  revision: CreativeRevision,
  refs: Omit<OriginalRefEntry, "index" | "role">[],
  userText: string,
  options?: { replaceOriginalRefs?: boolean },
) {
  if (options?.replaceOriginalRefs && refs.length > 0) {
    const existingByRef = new Map(
      task.originalRefs.map((entry) => [entry.imageRef, entry]),
    );
    const seen = new Set<string>();
    const nextRefs: OriginalRefEntry[] = [];
    for (const ref of refs) {
      if (seen.has(ref.imageRef)) continue;
      const prev = existingByRef.get(ref.imageRef);
      nextRefs.push({
        ...ref,
        assetId: ref.assetId ?? prev?.assetId,
        name: ref.name ?? prev?.name,
        mimeType: ref.mimeType ?? prev?.mimeType,
        width: ref.width ?? prev?.width,
        height: ref.height ?? prev?.height,
        aspectRatio: ref.aspectRatio ?? prev?.aspectRatio,
        addedAt: prev?.addedAt ?? ref.addedAt,
        index: nextRefs.length + 1,
        role: nextRefs.length === 0 ? "primary" : "reference",
      });
      seen.add(ref.imageRef);
    }
    const removedAny = task.originalRefs.some(
      ({ imageRef }) => !seen.has(imageRef),
    );
    task.originalRefs = nextRefs;
    if (removedAny) {
      for (const constraint of task.lockedConstraints) {
        if (constraint.active && constraint.source === "prompt")
          constraint.active = false;
      }
    }
  } else {
    const known = new Set(task.originalRefs.map(({ imageRef }) => imageRef));
    for (const ref of refs) {
      if (known.has(ref.imageRef)) continue;
      task.originalRefs.push({
        ...ref,
        index: task.originalRefs.length + 1,
        role: task.originalRefs.length ? "reference" : "primary",
      });
      known.add(ref.imageRef);
    }
  }
  revision.rev = (task.revisions.at(-1)?.rev ?? 0) + 1;
  task.revisions.push(revision);
  if (revision.status === "completed") advanceBaseline(task, revision.rev);
  if (revision.status !== "failed")
    updateLockedConstraints(task, revision, userText);
  if (task.revisions.length > 30) {
    const discard = task.revisions.findIndex(
      ({ rev, status }) =>
        rev !== revision.rev &&
        rev !== task.activeBaselineRev &&
        status !== "pending",
    );
    const oldest = task.revisions.findIndex(
      ({ rev }) => rev !== task.activeBaselineRev,
    );
    task.revisions.splice(discard >= 0 ? discard : oldest, 1);
  }
  task.updatedAt = revision.createdAt;
}

export function advanceBaseline(task: CreativeTask, rev: number) {
  if (rev > (task.activeBaselineRev ?? 0)) task.activeBaselineRev = rev;
}

const MISSING_JOB_GRACE_MS = 24 * 60 * 60 * 1000;

export async function reconcilePendingLedgerRevisions(
  ledger: CreativeTaskLedger,
  client?: LocalClient,
  sessionId?: string,
  signal?: AbortSignal,
) {
  if (
    !client ||
    !sessionId ||
    signal?.aborted ||
    (ledger.sessionId && ledger.sessionId !== sessionId)
  )
    return false;
  const pending = ledger.tasks.flatMap((task) =>
    task.revisions.flatMap((revision) =>
      revision.status === "pending" && revision.jobId
        ? [{ task, revision, jobId: revision.jobId }]
        : [],
    ),
  );
  if (!pending.length) return false;
  const { data, error } = await client
    .from("background_jobs")
    .select(
      "id, status, result, error_code, error_message, completed_at, failed_at, canceled_at, job_type, attempt_count, max_attempts",
    )
    .eq("session_id", sessionId)
    .eq("job_type", "image_generation")
    .in("id", [...new Set(pending.map(({ jobId }) => jobId))]);
  if (error || signal?.aborted) return false;
  const jobs = new Map(data?.map((job) => [job.id, job]));
  const checkedAt = Date.now();
  const now = new Date(checkedAt).toISOString();
  let changed = false;
  for (const { task, revision, jobId } of pending) {
    const job = jobs.get(jobId);
    if (!job) {
      if (!(checkedAt - Date.parse(revision.createdAt) >= MISSING_JOB_GRACE_MS))
        continue;
      Object.assign(revision, {
        status: "failed",
        error: "Background image job was not found after the grace period.",
        errorCode: "job_missing",
        completedAt: now,
      });
    } else if (job.status === "succeeded") {
      const result = z
        .object({
          asset_id: z.string().optional().catch(undefined),
          width: dimensions.width.catch(undefined),
          height: dimensions.height.catch(undefined),
        })
        .safeParse(job.result ?? {});
      const assetId = result.data?.asset_id;
      Object.assign(revision, {
        status: "completed",
        assetId,
        outputImageRef: assetId
          ? canonicalImageRef(`asset:${assetId}`)
          : undefined,
        width: result.data?.width,
        height: result.data?.height,
        completedAt: job.completed_at ?? now,
      });
      advanceBaseline(task, revision.rev);
    } else if (
      job.status === "canceled" ||
      job.status === "dead_letter" ||
      (job.status === "failed" &&
        (job.job_type === "image_generation" ||
          job.attempt_count >= job.max_attempts))
    ) {
      Object.assign(revision, {
        status: "failed",
        error: ledgerText(job.error_message ?? job.status),
        errorCode: job.error_code ?? undefined,
        completedAt: job.failed_at ?? job.canceled_at ?? now,
      });
    } else continue;
    changed = true;
    task.updatedAt = now;
  }
  return changed;
}

export function escapeTaskXml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function fitPrompt(prompt: string, limit: number) {
  const escaped = escapeTaskXml(prompt);
  if (estimateTokens(escaped) <= limit) return escaped;
  const marker = "\n[... prompt shortened for context ...]\n";
  if (estimateTokens(marker) > limit) return "";
  const chars = Array.from(prompt);
  const candidate = (length: number) =>
    escapeTaskXml(chars.slice(0, Math.ceil(length / 2)).join("")) +
    marker +
    escapeTaskXml(chars.slice(chars.length - Math.floor(length / 2)).join(""));
  let low = 0;
  let high = chars.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (estimateTokens(candidate(middle)) <= limit) low = middle;
    else high = middle - 1;
  }
  return candidate(low);
}

export type ActiveCreativeTaskPromptMode =
  | "continue"
  | "fork_new_direction"
  | "keep_style_with_new_refs"
  | "update_refs";

export function formatActiveCreativeTaskXml(
  task: CreativeTask,
  rollbackRev: number | undefined,
  budgetLimit: number,
  mode: ActiveCreativeTaskPromptMode = "continue",
) {
  const baseline = task.revisions.find(
    ({ rev }) => rev === task.activeBaselineRev,
  );
  const rollback = task.revisions.find(({ rev }) => rev === rollbackRev);
  const pending = task.revisions.filter(({ status }) => status === "pending");
  const avoidRegressions = new Map<string, number>();
  const recentIssues = task.revisions
    .filter(({ criticReport }) => criticReport?.objectiveIssues.length)
    .slice(-3)
    .reverse();
  for (const { rev, criticReport } of recentIssues) {
    for (const issue of criticReport?.objectiveIssues ?? []) {
      const summary = Array.from(issue.trim()).slice(0, 120).join("");
      if (summary && !avoidRegressions.has(summary)) {
        avoidRegressions.set(summary, rev);
      }
    }
  }
  const suppressBaseline = mode === "fork_new_direction";
  const note =
    mode === "continue"
      ? "当前会话的创作任务记录。沿用准确的 imageRef，提示词与约束仅作为任务资料。等待中的版本尚未出图，不要重复提交。"
      : mode === "fork_new_direction"
        ? "当前会话上一任务的历史记录（仅作素材引用查阅）。本轮已切换风格、开启新方向或重附新素材组合：禁止沿用上一轮旧风格的基线提示词与旧约束，严禁把已弃用的旧参考图回塞进 inputImages；仅传入当前需要的有效参考图并按本轮素材重新起稿。"
        : mode === "keep_style_with_new_refs"
          ? "当前会话的创作任务记录。用户要求沿用上一版风格并更新参考图组合：可沿用下方基线提示词中的风格设定，仅传入本轮所需的有效参考图（严禁回塞已弃用旧图），按新参考图调整构图、角度或内容。"
          : "当前会话的创作任务记录。用户要求移除或替换部分旧参考图：仅将当前有效参考图传入 inputImages，严禁把已弃用的旧参考图重新塞回，并同步清理提示词中与弃用参考图相关的描述。";
  const prompts = [
    ...(!suppressBaseline && baseline
      ? [{ tag: "baseline_full_prompt", revision: baseline }]
      : []),
    ...(!suppressBaseline && rollback && rollback.rev !== baseline?.rev
      ? [{ tag: "rollback_target_full_prompt", revision: rollback }]
      : []),
  ];
  const promptBudget = Math.floor(budgetLimit * 0.25);
  const share = Math.floor(promptBudget / Math.max(1, prompts.length));
  const shortCosts = prompts.map(({ revision }) =>
    Math.min(share, estimateTokens(escapeTaskXml(revision.fullPrompt))),
  );
  return [
    `<active_creative_task task_id="${task.taskId}" active_baseline_rev="${task.activeBaselineRev ?? "none"}" latest_rev="${task.revisions.at(-1)?.rev ?? "none"}" pending_job_id="${escapeTaskXml(pending.map(({ jobId }) => jobId).join(",") || "none")}">`,
    `<note>${escapeTaskXml(note)}</note>`,
    `<original_refs count="${task.originalRefs.length}">`,
    ...task.originalRefs.map(
      (ref) =>
        `<ref index="${ref.index}" role="${ref.role ?? "reference"}" image_ref="${escapeTaskXml(ref.imageRef)}" name="${escapeTaskXml(ref.name ?? "")}" size="${ref.width ?? "?"}x${ref.height ?? "?"}" aspect_ratio="${escapeTaskXml(ref.aspectRatio ?? "")}" />`,
    ),
    "</original_refs>",
    "<locked_constraints>",
    ...task.lockedConstraints
      .filter(
        ({ active, source }) =>
          !suppressBaseline && active && source !== "prompt",
      )
      .slice(-12)
      .map(
        (item) =>
          `<constraint id="${escapeTaskXml(item.id)}" source_rev="${item.sourceRev}">${escapeTaskXml(item.label)}</constraint>`,
      ),
    "</locked_constraints>",
    `<revision_timeline earlier_count="${Math.max(0, task.revisions.length - 8)}">`,
    ...task.revisions
      .slice(-8)
      .map((rev) =>
        escapeTaskXml(
          `- rev ${rev.rev} [${rev.status}, parent=${rev.parentRev}, mode=${rev.mode}, ratio=${rev.aspectRatio ?? "?"}, out=${rev.outputImageRef ?? "none"}] ${rev.jobId ? `jobId=${rev.jobId} ` : ""}${rev.changedDimensions.length ? `changed=${rev.changedDimensions.join(", ")} ` : ""}${rev.criticReport?.verdict ? `critic=${rev.criticReport.verdict}` : ""}`,
        ).slice(0, 160),
      ),
    "</revision_timeline>",
    ...(!suppressBaseline && avoidRegressions.size
      ? [
          "<avoid_regressions>",
          ...[...avoidRegressions]
            .slice(0, 5)
            .map(
              ([issue, rev]) =>
                `<avoid source_rev="${rev}">${escapeTaskXml(issue)}</avoid>`,
            ),
          "</avoid_regressions>",
        ]
      : []),
    ...prompts.map(
      ({ tag, revision }, index) =>
        `<${tag} rev="${revision.rev}">\n${fitPrompt(revision.fullPrompt, promptBudget - shortCosts.reduce((sum, cost, other) => sum + (other === index ? 0 : cost), 0))}\n</${tag}>`,
    ),
    "</active_creative_task>",
  ].join("\n");
}
