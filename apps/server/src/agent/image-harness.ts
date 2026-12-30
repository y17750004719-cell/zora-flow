import { dispatchCustomEvent } from "@langchain/core/callbacks/dispatch";
import type { BaseLanguageModel } from "@langchain/core/language_models/base";
import { HumanMessage, ToolMessage } from "@langchain/core/messages";
import type { BaseStore } from "@langchain/langgraph-checkpoint";
import {
  IMAGE_ASPECT_RATIO_AUTO,
  imageModelSupportsAspectRatio,
  mediaGenerationDetailsSchema,
  nearestImageAspectRatio,
  parseImageRatio,
  redactMediaDetailText,
  visualCheckSummarySchema,
} from "@zora/shared";
import { createMiddleware } from "langchain";
import { z } from "zod";
import type { ResolvedContext } from "../config/model-profiles.js";
import type { LocalClient } from "../database/user.js";
import {
  getAvailableImageModels,
  getDefaultImageModelId,
} from "../generation/providers/registry.js";
import { structuredLogger } from "../utils/structured-logger.js";
import {
  type AgentMediaPreferences,
  getAgentConfigurable,
} from "./agent-config.js";
import { contextBudget } from "./context-budget.js";
import {
  type ActiveCreativeTaskPromptMode,
  type CreativeRevision,
  type CreativeTaskLedger,
  type OriginalRefEntry,
  activeCreativeTask,
  canonicalImageRef,
  changesConstraint,
  createCreativeLedgerStore,
  escapeTaskXml,
  formatActiveCreativeTaskXml,
  imageRefAssetId,
  ledgerText,
  reconcilePendingLedgerRevisions,
  recordCreativeRevision,
  requestedRollback,
  startCreativeTask,
} from "./creative-ledger.js";
import { withContent } from "./image-reference.js";
import { type ImageVision, contextKey, executionKey } from "./image-vision.js";
import { runVisualCritic, skippedCritic } from "./visual-critic.js";

const pendingTools = new Set([
  "generate_image",
  "list_images",
  "view_images",
  "task",
]);
const finishTools = new Set(["generate_image", "view_images"]);
const continuation =
  /重跑|重试|微调|调整|改一下|不对|太[大小]|角度|手[势型部]|光照|材质|保留|恢复|回到|第\s*\d+\s*版|\b(?:retry|adjust|tweak|fix|rev(?:ision)?|redo)\b/i;
const resetTask =
  /新任务|新主题|另一个主题|重新开始|另做一张|另起|重新做一张|换个主题|\b(?:new (?:task|subject|image|theme)|start (?:over|fresh)|unrelated)\b/i;
const keepPreviousStyle =
  /(?:保持|保留|沿用|继续用|延续|维持|还是用|照旧用)(?:刚才|刚刚|上一[版轮次张]|之前|原本|原来|当前|现在)?的?[^。；，,.!?！？]{0,12}(?:风格|画风|上色|配色|质感|调性|效果|版本)|\b(?:keep|retain|preserve|maintain|continue|stick\s+with)\s+(?:the\s+)?(?:previous|current|same|last)\s+(?:[\w-]+\s+){0,2}(?:style|aesthetic|look|coloring|palette|vibe)\b/i;
const styleSwitch =
  /(?:换|换成|换个|换一?[个种套]|切换(?:成|为|到)?|改成|改为|试试|尝试|做成|转为|变成)[^。；，,.!?！？]{0,10}(?:画风|风格)|(?:生成|参考|按|照)(?:类似)?(?:这[张个]|新|图\s*\d+)?(?:图片|图)?的?(?:风格|画风)|类似(?:这[张个]|图\s*\d+)(?:图片|图)?(?:的)?(?:风格|画风)|(?:风格|画风)(?:换成|改为|改成|切换|参考(?:这[张个]|新|图\s*\d+))|(?:试试|尝试)(?:这[张个]|新)(?:张)?(?:图片|图|效果|样式)|\b(?:switch\s+to|change\s+(?:the\s+)?style\s+to|change\s+to|try|use\s+(?:a\s+)?(?:new|different))\s+(?:[\w-]+\s+){0,2}(?:style|aesthetic|art\s+style)|\buse\s+(?:a\s+)?[\w-]+\s+(?:style|aesthetic|art\s+style)\b|similar\s+to\s+this\s+(?:image'?s\s+)?style|in\s+this\s+(?:image'?s\s+)?style\b/i;
const refChange =
  /(?:替换|换掉|去掉|去除|移除|删掉|删除|拿掉|不用|不要用|别用|剔除|弃用|放弃|排除)(?:掉)?\s*(?:(?:这|那|旧|原|原来|之前|上一[轮张个]|多余|刚才)的?\s*)?(?:图\s*\d+|第\s*\d+\s*张(?:图片|图|参考图)?|参考图|风格图|风格参考|旧图|[\p{Script=Han}]{1,4}(?<!构|贴|地|插|截|草|视|拼|配)图(?!案|标|腾|形)|原风格)|(?:只用|仅用|只保留|仅保留|只传|仅传)\s*[^。；，,.!?！？]{0,18}(?:图\s*\d+|第\s*\d+\s*张|原稿|参考图?|风格图?|这[两三四\d]张)|参考图.{0,6}(?:替换|删|去|移除|换掉)|(?:图\s*\d+|第\s*\d+\s*张|参考图|风格图).{0,6}(?:替换|换掉|去掉|移除|删掉|不用|不要|弃用)|\b(?:replace|swap|drop|remove|exclude|omit|stop\s+using|don'?t\s+use)\s+(?:the\s+)?(?:old\s+|previous\s+)?(?:ref(?:erence)?(?:\s+image)?|style\s+(?:ref(?:erence)?|image)|image\s*#?\d+)|\bonly\s+use\s+(?:the\s+)?(?:original|subject|ref(?:erence)?|image\s*#?\d+)\b/iu;
const explicitEdit =
  /(?:就在|直接在|基于|用)(?:刚才|刚|这|上)?(?:才)?(?:生成的)?(?:这|那|上)?一?张(?:刚生成的?|生成的?|出的?|成)?图(?:上)?|(?:刚才|上一张)的?成图上|edit (?:the|this) generated image/i;
const stopWords = new Set([
  "a",
  "an",
  "and",
  "the",
  "to",
  "of",
  "in",
  "is",
  "with",
  "on",
  "it",
  "为",
  "的",
  "和",
  "在",
  "是",
]);
const imageArgs = z.object({
  prompt: z.string().min(1),
  title: z.string().min(1),
  inputImages: z.array(z.string()).optional(),
  model: z.string().optional(),
  aspectRatio: z.string().optional(),
  size: z.string().optional(),
  outputFormat: z.string().optional(),
});
const imageResult = z
  .object({
    jobPending: z.boolean().optional(),
    jobId: z.string().optional(),
    assetId: z.string().optional(),
    imageRef: z.string().optional(),
    imageUrl: z.string().optional(),
    width: z.number().positive().optional(),
    height: z.number().positive().optional(),
    error: z.string().optional(),
    errorCode: z.string().optional(),
    generationDetails: z.unknown(),
  })
  .passthrough();

type Turn = {
  ledger?: CreativeTaskLedger;
  userText: string;
  attachments: Map<string, Partial<OriginalRefEntry>>;
  dimensions: Map<string, Promise<Partial<OriginalRefEntry>>>;
  newTaskIds: Map<string, string>;
  rollback?: number | undefined;
  rollbackTaskId?: string | undefined;
  initialTaskId?: string | undefined;
  promptMode: ActiveCreativeTaskPromptMode;
  missingWarned: boolean;
  driftWarned: boolean;
  pending: CreativeRevision[];
  outputs: CreativeRevision[];
  submitted: boolean;
  closed: boolean;
  cleanup: () => void;
};

function requestOnly(content: string) {
  return new HumanMessage({
    content,
    additional_kwargs: { zora_request_only: true },
  });
}

function promptTokens(text: string) {
  const tokens = text.toLowerCase().match(/[\p{Script=Han}]+|[a-z\d]+/gu) ?? [];
  return new Set(
    tokens.flatMap((token) => {
      if (!/^\p{Script=Han}/u.test(token))
        return stopWords.has(token) ? [] : [token];
      const chars = Array.from(token).filter((char) => !stopWords.has(char));
      return chars.length < 2
        ? chars
        : chars.slice(1).map((char, index) => `${chars[index]}${char}`);
    }),
  );
}

function driftReport(
  baseline: CreativeRevision,
  prompt: string,
  task: NonNullable<ReturnType<typeof activeCreativeTask>>,
  userText: string,
) {
  const original = promptTokens(baseline.fullPrompt);
  const candidate = promptTokens(prompt);
  const retention = original.size
    ? [...original].filter((token) => candidate.has(token)).length /
      original.size
    : 1;
  const lengthRatio = prompt.length / baseline.fullPrompt.length;
  const droppedConstraints = task.lockedConstraints
    .filter(
      (item) =>
        item.active &&
        item.source !== "prompt" &&
        item.sourceRev <= baseline.rev &&
        !changesConstraint(userText, item) &&
        item.keywords.some((word) =>
          baseline.fullPrompt.toLowerCase().includes(word.toLowerCase()),
        ) &&
        !item.keywords.some((word) =>
          prompt.toLowerCase().includes(word.toLowerCase()),
        ),
    )
    .map(({ id, label }) => ({ id, label }));
  const massiveRewrite = retention < 0.45 || lengthRatio < 0.55;
  return massiveRewrite || droppedConstraints.length
    ? { massiveRewrite, retention, lengthRatio, droppedConstraints }
    : undefined;
}

function referenceRatio(width: number, height: number) {
  let a = width;
  let b = height;
  while (b) [a, b] = [b, a % b];
  return `${width / a}:${height / a}`;
}

export function createImageHarness(deps: {
  store?: BaseStore | undefined;
  imageVision: ImageVision;
  model: BaseLanguageModel;
  resolved: ResolvedContext;
  supportsVision?: boolean | undefined;
  createUserClient: (accessToken: string) => LocalClient;
  mediaPreferences?: AgentMediaPreferences | undefined;
}) {
  const store = createCreativeLedgerStore(deps.store);
  const turns = new Map<string, Turn>();
  const budget = contextBudget(deps.resolved);
  const scope = (runtime: unknown) => {
    const config = getAgentConfigurable(runtime);
    return {
      threadId: config.thread_id,
      sessionId: config.session_id,
      contextKey: contextKey(runtime),
    };
  };
  function readDimensions(
    turn: Turn,
    ref: string,
    runtime: unknown,
    signal?: AbortSignal,
  ) {
    const cached = turn.dimensions.get(ref);
    if (cached) return cached;
    const dimensions: Promise<Partial<OriginalRefEntry>> = deps.imageVision
      .readImageBuffer(ref, runtime, signal)
      .then(({ width, height, mimeType }) => ({
        width,
        height,
        mimeType,
        aspectRatio:
          width && height ? referenceRatio(width, height) : undefined,
      }))
      .catch(() => ({}));
    turn.dimensions.set(ref, dimensions);
    return dimensions;
  }
  const middleware = createMiddleware({
    name: "zoraImageHarness",
    beforeAgent: async (state, runtime) => {
      const key = executionKey(runtime);
      turns.get(key)?.cleanup();
      const latest = [...state.messages]
        .reverse()
        .find((message) => message.getType() === "human");
      const text = latest?.text ?? "";
      const config = getAgentConfigurable(runtime);
      const attachments: Turn["attachments"] = new Map();
      for (const match of text.matchAll(
        /<input_images\b[^>]*>([\s\S]*?)<\/input_images>/g,
      )) {
        for (const entry of (match[1] ?? "").matchAll(/<image\b([^>]+)\/>/g)) {
          const attrs = entry[1] ?? "";
          const id = attrs.match(/\basset_id="([^"]+)"/)?.[1];
          const ref = id && canonicalImageRef(`asset:${id}`);
          if (ref) {
            const name = attrs.match(/\bname="([^"]+)"/)?.[1];
            const mimeType = attrs.match(/\bmime_type="([^"]+)"/)?.[1];
            attachments.set(ref, {
              ...(name !== undefined ? { name } : {}),
              ...(mimeType !== undefined ? { mimeType } : {}),
            });
          }
        }
      }
      const attachmentIds =
        config.user_attachments?.map(({ assetId }) => assetId) ??
        Object.keys(config.user_attachment_map ?? {});
      for (const assetId of attachmentIds) {
        const ref = canonicalImageRef(`asset:${assetId}`);
        if (ref && !attachments.has(ref)) attachments.set(ref, {});
      }
      const turn: Turn = {
        userText: ledgerText(
          text.split(
            /<(?:input_images|human_image_model_mentions|human_brand_kit_mentions|human_skill_mentions)\b/,
          )[0] ?? text,
        ),
        attachments,
        dimensions: new Map(),
        newTaskIds: new Map(),
        missingWarned: false,
        driftWarned: false,
        promptMode: "continue",
        pending: [],
        outputs: [],
        submitted: false,
        closed: false,
        cleanup: () => {
          runtime.signal?.removeEventListener("abort", turn.cleanup);
          turns.delete(key);
        },
      };
      turns.set(key, turn);
      runtime.signal?.addEventListener("abort", turn.cleanup, { once: true });
      try {
        turn.ledger = await store.update(scope(runtime), async (ledger) => {
          if (
            !config.access_token ||
            !config.session_id ||
            runtime.signal?.aborted ||
            !ledger.tasks.some(({ revisions }) =>
              revisions.some(({ status }) => status === "pending"),
            )
          )
            return false;
          const client = deps.createUserClient(config.access_token);
          return reconcilePendingLedgerRevisions(
            ledger,
            client,
            config.session_id,
            runtime.signal,
          );
        });
      } catch {
        structuredLogger.warn("image_harness_ledger_load_failed", {});
      }
      const task = activeCreativeTask(turn.ledger);
      turn.rollback = requestedRollback(turn.userText, task);
      turn.rollbackTaskId = task?.taskId;
      turn.initialTaskId = task?.taskId;
      if (task && turn.rollback === undefined) {
        const origSet = new Set(
          task.originalRefs.map(({ imageRef }) => imageRef),
        );
        const genSet = new Set(
          task.revisions.flatMap(({ outputImageRef }) =>
            outputImageRef ? [outputImageRef] : [],
          ),
        );
        const attached = [...turn.attachments.keys()];
        const newAttached = attached.filter(
          (ref) => !origSet.has(ref) && !genSet.has(ref),
        );
        const reattachedOrig = attached.filter((ref) => origSet.has(ref));
        const omittedOrig = task.originalRefs.some(
          ({ imageRef }) => !turn.attachments.has(imageRef),
        );
        const reattachedFreshBundle =
          attached.length >= 2 &&
          newAttached.length > 0 &&
          reattachedOrig.length > 0 &&
          omittedOrig;
        const keepsStyle = keepPreviousStyle.test(turn.userText);
        const switchesStyle = !keepsStyle && styleSwitch.test(turn.userText);
        const changesRefs = refChange.test(turn.userText);
        if (
          !keepsStyle &&
          (resetTask.test(turn.userText) ||
            reattachedFreshBundle ||
            switchesStyle)
        ) {
          turn.promptMode = "fork_new_direction";
        } else if (keepsStyle && (newAttached.length > 0 || changesRefs)) {
          turn.promptMode = "keep_style_with_new_refs";
        } else if (changesRefs) {
          turn.promptMode = "update_refs";
        }
      }
      await Promise.all(
        [...attachments.keys()].map((ref) =>
          readDimensions(turn, ref, runtime, runtime.signal),
        ),
      );
    },
    afterAgent: (_state, runtime) => {
      turns.get(executionKey(runtime))?.cleanup();
    },
    wrapModelCall: (request, handler) => {
      const turn = turns.get(executionKey(request.runtime));
      if (!turn) return handler(request);
      const messages = [...request.messages];
      let tools = request.tools;
      let toolChoice = request.toolChoice;
      if (turn.submitted) turn.closed = true;
      if (turn.pending.length) {
        if (!turn.outputs.length) {
          for (let i = messages.length - 1; i >= 0; i--) {
            const message = messages[i];
            if (!message || !Array.isArray(message.content)) continue;
            const content = message.content.filter(
              ({ type }) =>
                type !== "image" &&
                type !== "image_url" &&
                type !== "input_image",
            );
            if (content.length === message.content.length) continue;
            if (
              (message.additional_kwargs.zora_request_only ||
                message.additional_kwargs.loomic_request_only) === true
            )
              messages.splice(i, 1);
            else
              messages[i] = withContent(
                message,
                content.length
                  ? content
                  : "[Image omitted while generation is pending]",
              );
          }
        }
        tools = tools.filter(({ name }) => !pendingTools.has(String(name)));
        toolChoice = tools.length ? "none" : undefined;
        messages.push(
          requestOnly(`<pending_generation_guard>
  以下生图任务仍在后台处理，尚未出图。${turn.pending
    .map(({ jobId, rev }) => jobId ?? `版本 ${rev}`)
    .map(escapeTaskXml)
    .join("、")}
  用一两句告知用户任务仍在后台处理，完成后自动出现在画布。不要描述待生成的画面、复盘旧图、建议重复提交或调用工具。
</pending_generation_guard>`),
        );
      } else {
        const task = activeCreativeTask(turn.ledger);
        if (task)
          messages.push(
            requestOnly(
              formatActiveCreativeTaskXml(
                task,
                task.taskId === turn.rollbackTaskId ? turn.rollback : undefined,
                budget.limit,
                task.taskId === turn.initialTaskId
                  ? turn.promptMode
                  : "continue",
              ),
            ),
          );
        if (turn.closed)
          tools = tools.filter(({ name }) => !finishTools.has(String(name)));
      }
      for (const output of turn.outputs) {
        if (!output.criticReport) continue;
        messages.push(
          requestOnly(
            `<latest_visual_critic rev="${output.rev}" status="${output.criticReport.status}">${escapeTaskXml(
              JSON.stringify({
                imageRef: output.outputImageRef,
                ...output.criticReport,
              }),
            )}</latest_visual_critic>`,
          ),
        );
      }
      const { toolChoice: _previousToolChoice, ...nextRequest } = request;
      return handler({
        ...nextRequest,
        messages,
        tools,
        ...(toolChoice ? { toolChoice } : {}),
      });
    },
    wrapToolCall: async (request, handler) => {
      const { runtime, toolCall } = request;
      const turn = turns.get(executionKey(runtime));
      if (!turn) return handler(request);
      const refusal = (errorCode: string, summary: string, details = {}) =>
        new ToolMessage({
          status: "error",
          name: toolCall.name,
          tool_call_id: toolCall.id ?? "",
          content: JSON.stringify({
            error: errorCode,
            errorCode,
            summary,
            ...details,
          }),
        });
      if (turn.closed && turn.pending.length && pendingTools.has(toolCall.name))
        return refusal(
          "guard_generation_pending",
          "Image generation is still running in the background. Do not inspect any older image or resubmit this request.",
        );
      if (turn.closed && finishTools.has(toolCall.name))
        return refusal(
          "guard_generation_finished",
          "Report the completed tool result and wait for the user's decision before generating or opening a new visual review.",
        );
      if (toolCall.name !== "generate_image") return handler(request);
      const parsed = imageArgs.safeParse(toolCall.args);
      if (!parsed.success) return handler(request);
      const args = parsed.data;
      const task = activeCreativeTask(turn.ledger);
      const rollback =
        task?.taskId === turn.rollbackTaskId ? turn.rollback : undefined;
      const originals = task?.originalRefs ?? [];
      const originalSet = new Set(originals.map(({ imageRef }) => imageRef));
      const generationSet = new Set(
        task?.revisions.flatMap(({ outputImageRef }) =>
          outputImageRef ? [outputImageRef] : [],
        ) ?? [],
      );
      const known = new Set([
        ...originalSet,
        ...generationSet,
        ...turn.attachments.keys(),
      ]);
      const inputs = [
        ...new Set(
          args.inputImages?.flatMap(
            (raw) => canonicalImageRef(raw, known) ?? [],
          ) ?? [],
        ),
      ];
      const generatedEdit = inputs.some((ref) => generationSet.has(ref));
      const rollbackOutput = task?.revisions.find(
        ({ rev }) => rev === rollback,
      )?.outputImageRef;
      const explicitGeneratedEdit =
        generatedEdit &&
        (!rollbackOutput || inputs.includes(rollbackOutput)) &&
        explicitEdit.test(turn.userText);
      const newAttachments = [...turn.attachments.keys()].filter(
        (ref) => !originalSet.has(ref) && !generationSet.has(ref),
      );
      const newReferenceTask =
        newAttachments.length > 0 &&
        newAttachments.every((ref) => inputs.includes(ref)) &&
        !generatedEdit &&
        inputs.every((ref) => !originalSet.has(ref));
      const continuing =
        rollback !== undefined || continuation.test(turn.userText);
      const unrelatedReferenceTask =
        !continuing &&
        inputs.length > 0 &&
        inputs.every((ref) => !originalSet.has(ref) && !generationSet.has(ref));
      const missing = originals.filter(
        ({ imageRef }) => !inputs.includes(imageRef),
      );
      const keepsStyle = keepPreviousStyle.test(turn.userText);
      const switchesStyle = !keepsStyle && styleSwitch.test(turn.userText);
      const changesRefs = refChange.test(turn.userText);
      const addedNewInputs = inputs.filter(
        (ref) => !originalSet.has(ref) && !generationSet.has(ref),
      );
      const refReplacementWithNewRef =
        !generatedEdit &&
        inputs.length > 0 &&
        addedNewInputs.length > 0 &&
        (newAttachments.length > 0 || changesRefs || switchesStyle);
      const explicitRefRemovalOrStyleSwitch =
        !generatedEdit && inputs.length > 0 && (changesRefs || switchesStyle);
      const allowsRefSetChange =
        refReplacementWithNewRef || explicitRefRemovalOrStyleSwitch;
      const resetsToText =
        !args.inputImages?.length && resetTask.test(turn.userText);
      if (
        missing.length &&
        !turn.missingWarned &&
        !newReferenceTask &&
        !unrelatedReferenceTask &&
        !explicitGeneratedEdit &&
        !allowsRefSetChange &&
        (generatedEdit ||
          missing.length < originals.length ||
          (!args.inputImages?.length && continuing && !resetsToText))
      ) {
        turn.missingWarned = true;
        return refusal(
          "guard_missing_original_refs",
          "Image generation was not submitted. For a same-direction revision, preserve the complete original reference list. If the user intends to replace or remove an old reference image, switch styles, start an unrelated image, or make a small edit on a generated image, submit again directly with only the intended target inputImages — do not stuff deprecated old reference images back into inputImages.",
          {
            missingOriginalRefs: missing,
            allOriginalRefs: originals,
            passedInputImages: inputs,
          },
        );
      }
      const styleSwitchFork =
        !generatedEdit &&
        !explicitGeneratedEdit &&
        !keepsStyle &&
        rollback === undefined &&
        switchesStyle &&
        inputs.length > 0;
      const refSwapFork =
        !generatedEdit &&
        !explicitGeneratedEdit &&
        !keepsStyle &&
        rollback === undefined &&
        missing.length > 0 &&
        inputs.length > 0 &&
        addedNewInputs.length > 0 &&
        (newAttachments.length > 0 || changesRefs);
      const newTask =
        !task ||
        newReferenceTask ||
        unrelatedReferenceTask ||
        styleSwitchFork ||
        refSwapFork ||
        resetsToText ||
        (!args.inputImages?.length && !continuing);
      const syncRefs =
        !newTask && !generatedEdit && inputs.length > 0 && missing.length > 0;
      const parentRev = newTask ? null : (rollback ?? task.activeBaselineRev);
      const baseline = task?.revisions.find(({ rev }) => rev === parentRev);
      if (
        !turn.driftWarned &&
        !explicitGeneratedEdit &&
        !syncRefs &&
        task &&
        baseline &&
        baseline.fullPrompt.length >= 120
      ) {
        const drift = driftReport(baseline, args.prompt, task, turn.userText);
        if (drift) {
          turn.driftWarned = true;
          return refusal(
            "guard_prompt_drift_warning",
            `Image generation was not submitted. Use the full prompt from rev ${baseline.rev} in <active_creative_task> and change only the requested details. If the rewrite is intentional, submit again.`,
            { baselineRev: baseline.rev, ...drift },
          );
        }
      }

      const config = getAgentConfigurable(runtime);
      const preference =
        deps.mediaPreferences?.imageGenerationPreference ??
        config.imageGenerationPreference;
      const manual = preference?.mode === "manual";
      const model = manual
        ? preference.models[0]
        : (args.model ??
          deps.mediaPreferences?.mentionedImageModels?.[0] ??
          getDefaultImageModelId());
      const caps = getAvailableImageModels().find(
        ({ id }) => id === model,
      )?.imageCapabilities;
      const effectiveOutputFormat =
        args.outputFormat ??
        (manual ? preference.params?.outputFormat : undefined);
      const prevOriginalByRef = new Map(
        originals.map((entry) => [entry.imageRef, entry]),
      );
      let aspectRatio = args.aspectRatio;
      if (
        inputs.length &&
        (!manual ||
          preference.params?.aspectRatio === IMAGE_ASPECT_RATIO_AUTO) &&
        !args.aspectRatio &&
        !args.size &&
        effectiveOutputFormat !== "gif" &&
        imageModelSupportsAspectRatio(caps) &&
        caps?.aspectRatios?.length
      ) {
        const first = inputs[0];
        const primary =
          newTask || syncRefs
            ? undefined
            : (originals.find(
                ({ role, imageRef }) =>
                  role === "primary" && inputs.includes(imageRef),
              ) ?? originals.find(({ imageRef }) => inputs.includes(imageRef)));
        const ref = primary?.imageRef ?? first;
        const knownRef =
          primary ?? (ref ? prevOriginalByRef.get(ref) : undefined);
        const { width, height } =
          knownRef?.width && knownRef.height
            ? knownRef
            : ref
              ? await readDimensions(turn, ref, runtime, runtime.signal)
              : {};
        if (width && height) {
          const candidate = nearestImageAspectRatio(
            `${width}:${height}`,
            caps.aspectRatios,
          );
          if (
            candidate &&
            Math.abs(Math.log(parseImageRatio(candidate) / (width / height))) <=
              0.12
          ) {
            aspectRatio = candidate;
            structuredLogger.info("image_harness_aspect_ratio_aligned", {
              aspectRatio,
              model,
            });
          }
        }
      }
      const aligned = aspectRatio !== args.aspectRatio;
      const response = await handler(
        aligned
          ? {
              ...request,
              toolCall: {
                ...toolCall,
                args: { ...toolCall.args, aspectRatio },
              },
            }
          : request,
      );
      if (
        !(response instanceof ToolMessage) ||
        typeof response.content !== "string"
      )
        return response;
      let output: z.infer<typeof imageResult>;
      try {
        output = imageResult.parse(JSON.parse(response.content));
      } catch {
        return response;
      }
      // Validation and pre-submit failures can be corrected. A submitted job is never retried by the model.
      const pending = output.jobPending === true;
      const ready =
        !pending && !output.error && Boolean(output.assetId || output.imageUrl);
      if (!pending && !ready && !output.error) return response;
      const details = mediaGenerationDetailsSchema.safeParse(
        output.generationDetails,
      ).data;
      if (
        pending ||
        ready ||
        output.jobId ||
        details?.submission === "submitted" ||
        details?.submission === "unconfirmed"
      )
        turn.submitted = true;
      if (pending) deps.imageVision.clearPreviews(runtime);
      const now = new Date().toISOString();
      const status = pending ? "pending" : ready ? "completed" : "failed";
      const revision: CreativeRevision = {
        rev: 1,
        parentRev,
        mode:
          generatedEdit && !newTask
            ? "generated_edit"
            : !args.inputImages?.length
              ? "text_to_image"
              : newTask
                ? "initial_from_refs"
                : "original_refs_retry",
        title: ledgerText(args.title),
        fullPrompt: ledgerText(args.prompt),
        inputImages: inputs,
        model: details?.model ?? model,
        aspectRatio: details?.effective.aspectRatio ?? aspectRatio,
        size: details?.effective.size ?? args.size,
        aspectRatioSource: aligned
          ? "harness_primary_ref_fallback"
          : args.aspectRatio ||
              args.size ||
              (manual &&
                preference.params?.aspectRatio &&
                preference.params.aspectRatio !== IMAGE_ASPECT_RATIO_AUTO)
            ? "explicit"
            : "provider_or_default",
        status,
        jobId: output.jobId,
        assetId: output.assetId,
        outputImageRef: output.assetId
          ? canonicalImageRef(`asset:${output.assetId}`)
          : canonicalImageRef(output.imageRef ?? ""),
        width: output.width,
        height: output.height,
        changedDimensions: turn.userText
          .split(/[\n。；;！？!?，,]/)
          .map((clause) => clause.trim().slice(0, 100))
          .filter(Boolean)
          .slice(0, 8),
        error: output.error && ledgerText(output.error),
        errorCode: output.errorCode,
        createdAt: now,
        completedAt: pending ? undefined : now,
        criticReport: pending ? skippedCritic("job_pending") : undefined,
      };
      if (pending) turn.pending.push(revision);
      if (ready) turn.outputs.push(revision);

      const sameTurnTask = newTask
        ? JSON.stringify(inputs.filter((ref) => !generationSet.has(ref)).sort())
        : undefined;
      const refsForLedger = inputs.filter(
        (ref) =>
          !generationSet.has(ref) &&
          (newTask ||
            syncRefs ||
            (turn.attachments.has(ref) && !originalSet.has(ref))),
      );
      const metadata = await Promise.all(
        refsForLedger.map(async (ref) => {
          const prev = prevOriginalByRef.get(ref);
          const dims =
            prev?.width && prev.height
              ? {
                  width: prev.width,
                  height: prev.height,
                  mimeType: prev.mimeType,
                  aspectRatio: prev.aspectRatio,
                }
              : await readDimensions(turn, ref, runtime, runtime.signal);
          return {
            ...(prev?.name ? { name: prev.name } : {}),
            ...dims,
            ...turn.attachments.get(ref),
            imageRef: ref,
            assetId: imageRefAssetId(ref),
            addedAt: now,
          };
        }),
      );
      let taskId: string | undefined;
      try {
        turn.ledger = await store.update(scope(runtime), (ledger) => {
          const intendedTask =
            sameTurnTask === undefined
              ? task?.taskId
              : turn.newTaskIds.get(sameTurnTask);
          const target =
            ledger.tasks.find(({ taskId }) => taskId === intendedTask) ??
            startCreativeTask(ledger, now);
          taskId = target.taskId;
          if (sameTurnTask !== undefined)
            turn.newTaskIds.set(sameTurnTask, target.taskId);
          recordCreativeRevision(
            target,
            revision,
            metadata,
            turn.userText,
            syncRefs ? { replaceOriginalRefs: true } : undefined,
          );
          return true;
        });
      } catch {
        structuredLogger.warn("image_harness_revision_save_failed", {
          status,
          jobId: revision.jobId,
        });
      }
      const emitVisualCheck = async (value: unknown) => {
        const parsed = visualCheckSummarySchema.safeParse(value);
        if (!parsed.success) return;
        const clean = (text: string) =>
          redactMediaDetailText(text).replace(
            /\/(?:Users|home|Volumes|private|tmp)\/[^\s]*/g,
            "[已隐藏]",
          );
        const visualCheck = {
          ...parsed.data,
          passedChecks: parsed.data.passedChecks.map(clean),
          objectiveIssues: parsed.data.objectiveIssues.map(clean),
          suggestedTweaks: parsed.data.suggestedTweaks.map(clean),
          ...(parsed.data.skipReason
            ? { skipReason: clean(parsed.data.skipReason) }
            : {}),
          ...(revision.assetId ? { checkedAssetId: revision.assetId } : {}),
        };
        try {
          await dispatchCustomEvent("zora.visual_check.recorded", {
            toolCallId: toolCall.id,
            jobId: revision.jobId,
            assetId: revision.assetId,
            visualCheck,
          });
        } catch {
          structuredLogger.warn("image_harness_visual_check_event_failed", {});
        }
      };
      if (pending) await emitVisualCheck(skippedCritic("job_pending"));
      if (pending)
        return withContent(
          response,
          JSON.stringify({
            ...output,
            status: "pending",
            imageReady: false,
            ledgerRev: revision.rev,
            summary: `Image generation job ${output.jobId ?? ""} is still running in the background and has not produced an image yet (imageReady=false). Do not call list_images, view_images or generate_image. Do not review any image for this job. Briefly tell the user generation continues in the background and will appear on the canvas once ready.`,
          }),
        );
      if (!ready) return response;
      const recordedTask = turn.ledger?.tasks.find(
        (item) => item.taskId === taskId,
      );
      const read = async (ref: string, signal: AbortSignal) =>
        (await deps.imageVision.readImageBuffer(ref, runtime, signal)).buffer;
      const report = await runVisualCritic({
        model: deps.model,
        resolved: deps.resolved,
        supportsVision: deps.supportsVision,
        originalRefs: recordedTask?.originalRefs ?? originals,
        lockedConstraints: recordedTask?.lockedConstraints ?? [],
        revision,
        userText: turn.userText,
        signal: runtime.signal,
        readImage: read,
        readOutput: async (signal) => {
          const uri = output.imageUrl;
          if (uri?.startsWith("data:image/") && uri.includes(","))
            return Buffer.from(uri.slice(uri.indexOf(",") + 1), "base64");
          return revision.outputImageRef
            ? read(revision.outputImageRef, signal)
            : undefined;
        },
      });
      if (runtime.signal?.aborted) return response;
      revision.criticReport = report;
      await emitVisualCheck(report);
      if (taskId) {
        try {
          turn.ledger = await store.update(scope(runtime), (ledger) => {
            if (runtime.signal?.aborted) return false;
            const saved = ledger.tasks
              .find((item) => item.taskId === taskId)
              ?.revisions.find(({ rev }) => rev === revision.rev);
            if (!saved) return false;
            saved.criticReport = report;
            return true;
          });
        } catch {
          structuredLogger.warn("image_harness_critic_save_failed", {
            jobId: revision.jobId,
          });
        }
      }
      return response;
    },
  });
  return {
    middleware,
    dispose: () => {
      for (const turn of turns.values()) turn.cleanup();
      store.dispose();
    },
  };
}
