import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import type { StreamEvent } from "@zora/shared";
import {
  askUserToolInputSchema,
  readImageGenerationToolInput,
  readMediaGenerationParams,
  redactMediaDetailText,
} from "@zora/shared";
import type { BackendFactory } from "deepagents";
import sharp from "sharp";
import { z } from "zod";
import { createAgentBackend } from "../agent/backends/index.js";
import {
  activeCreativeTask,
  canonicalImageRef,
  createCreativeLedgerStore,
  ledgerText,
  reconcilePendingLedgerRevisions,
  recordCreativeRevision,
  startCreativeTask,
} from "../agent/creative-ledger.js";
import { AGENT_IMAGE_PIXEL_LIMIT } from "../agent/image-limits.js";
import { contextKey, createImageVision } from "../agent/image-vision.js";
import {
  formatImageModelCatalogForAgent,
  formatVideoModelCatalogForAgent,
} from "../agent/media-model-catalog-prompt.js";
import { buildAttachmentDataMap } from "../agent/runners/builtin/index.js";
import { allowsNativeImageGeneration } from "../agent/runners/codex/image-policy.js";
import type { ExternalAgentRunContext } from "../agent/runners/types.js";
import type {
  RuntimeBaseOptions,
  RuntimeRunRecord,
} from "../agent/runtime/base-types.js";
import {
  formatToolCompletedEvent,
  formatToolStartedEvent,
  isRecord,
} from "../agent/tool-stream-events.js";
import { askUserInputSchema } from "../agent/tools/ask-user.js";
import { createMainAgentTools } from "../agent/tools/index.js";
import { openPencilToolNames } from "../agent/tools/open-pencil-tools.js";
import { loadWorkspaceSkills } from "../agent/workspace-skills.js";
import { insertExternalGeneratedMedia } from "../features/canvas/generated-media-writer.js";
import {
  createOpenPencilSessions,
  designFailure,
} from "../features/editors/open-pencil-session-manager.js";
import {
  getAvailableImageModels,
  getAvailableVideoModels,
} from "../generation/providers/registry.js";
import { structuredLogger } from "../utils/structured-logger.js";

const canvasToolNames = new Set([
  "remember_fact",
  "forget_fact",
  "read_memory_topic",
  "update_soul",
  "inspect_canvas",
  "list_images",
  "view_images",
  "generate_image",
  "generate_video",
  "image_search",
  "link_preview",
  "project_search",
  ...openPencilToolNames,
]);
const safeSlug = /^[A-Za-z0-9_-]+$/;
function safePath(path: string) {
  return path
    .split("/")
    .every((part) => /^[\w.-]+$/.test(part) && part !== "." && part !== "..");
}

export async function createCanvasMcpTools(
  options: RuntimeBaseOptions,
  run: RuntimeRunRecord,
  attachments: ExternalAgentRunContext["attachments"],
  emitEvent: (event: StreamEvent) => void,
  now: () => string,
) {
  const signal = run.controller.signal;
  const createUserClient =
    options.createUserClient ??
    (() => {
      throw new Error("User client unavailable");
    });
  const client = run.accessToken
    ? createUserClient(run.accessToken)
    : undefined;
  const skills =
    client && run.canvasId
      ? await loadWorkspaceSkills(client, run.canvasId)
      : [];
  const persistence = await options.agentPersistenceService?.getPersistence();
  const ledgerStore = createCreativeLedgerStore(persistence?.store);
  const imageVision = createImageVision({
    botService: options.botService,
    createUserClient,
    webImageProxyRegistry: options.webImageProxyRegistry,
    webImagePersistService: options.webImagePersistService,
    ...(options.env.authMode === "local"
      ? { localStorageRoot: options.env.localStorageRoot }
      : {}),
  });
  const mediaPreferences = {
    imageGenerationPreference: run.imageGenerationPreference,
    videoGenerationPreference: run.videoGenerationPreference,
    mentionedImageModels: run.mentions
      ?.filter((mention) => mention.mentionType === "image-model")
      .map(({ id }) => id),
  };
  const attachmentData = await Promise.all(
    attachments.map(async ({ assetId, path, mimeType, name }) => ({
      name,
      assetId,
      mimeType,
      base64: (await readFile(path, { signal })).toString("base64"),
    })),
  );
  const userAttachmentMap = buildAttachmentDataMap(attachmentData);
  const userAttachments = attachmentData.map(
    ({ assetId, mimeType, base64, name }) => ({
      assetId,
      dataUri: `data:${mimeType};base64,${base64}`,
      ...(name ? { name } : {}),
    }),
  );
  signal.throwIfAborted();
  const backend =
    run.canvasId || options.env.agentBackendMode === "filesystem"
      ? createAgentBackend(options.env, run.canvasId)
      : undefined;
  const mediaTasks = options.createMediaTasks?.({
    runId: run.runId,
    signal,
    ...mediaPreferences,
    ...(run.accessToken ? { accessToken: run.accessToken } : {}),
    ...(run.userId ? { userId: run.userId } : {}),
    ...(run.canvasId ? { canvasId: run.canvasId } : {}),
    ...(run.sessionId ? { sessionId: run.sessionId } : {}),
    ...(run.canvasVisibleBounds
      ? { canvasVisibleBounds: run.canvasVisibleBounds }
      : {}),
  });
  const config = {
    signal,
    configurable: {
      access_token: run.accessToken,
      createUserClient,
      user_id: run.userId,
      canvas_id: run.canvasId,
      session_id: run.sessionId,
      thread_id: run.threadId,
      user_attachment_map: userAttachmentMap,
      user_attachments: userAttachments,
      ...mediaPreferences,
    },
  };
  const openPencilSessions = createOpenPencilSessions(
    options,
    run,
    now,
    emitEvent,
  );
  const tools = createMainAgentTools(
    ({ state }) => {
      if (!backend) throw new Error("Project access requires a canvas");
      return backend.factory({
        state: state ?? { messages: [] },
        ...(persistence?.store
          ? {
              store: persistence.store as unknown as NonNullable<
                Parameters<BackendFactory>[0]["store"]
              >,
            }
          : {}),
      });
    },
    {
      createUserClient,
      imageVision,
      openPencilSessions,
      mediaPreferences,
      botService: options.botService,
      ...mediaTasks,
      providerConnections: options.env.providerConnections,
      ...(options.webImageProxyRegistry
        ? { webImageProxyRegistry: options.webImageProxyRegistry }
        : {}),
      ...(options.env.authMode === "local"
        ? { localStorageRoot: options.env.localStorageRoot }
        : {}),
    },
  ).filter(({ name }) => canvasToolNames.has(name));

  const readSkillSchema = z.object({
    slug: z.string().regex(safeSlug),
    path: z.string().refine(safePath).default("SKILL.md"),
  });
  const localTools = {
    list_image_models: {
      schema: z.object({}),
      description:
        "List available image and video models and current media preferences.",
      execute: () => ({
        imageModels: formatImageModelCatalogForAgent(getAvailableImageModels()),
        videoModels: formatVideoModelCatalogForAgent(getAvailableVideoModels()),
        preferences: {
          image: {
            mode: mediaPreferences.imageGenerationPreference?.mode ?? "auto",
            nativeAllowed:
              (run.agentEngine === "codex" ||
                run.agentEngine === "antigravity-acp") &&
              allowsNativeImageGeneration(run),
            models: mediaPreferences.imageGenerationPreference?.models ?? [],
            params: readMediaGenerationParams(
              mediaPreferences.imageGenerationPreference?.params ?? {},
            ),
          },
          video: {
            mode: mediaPreferences.videoGenerationPreference?.mode ?? "auto",
            models: mediaPreferences.videoGenerationPreference?.models ?? [],
          },
          mentionedImageModels: mediaPreferences.mentionedImageModels ?? [],
        },
      }),
    },
    list_skills: {
      schema: z.object({}),
      description: "List installed skills available to this run.",
      execute: () => ({
        skills: skills
          .filter(({ name }) => safeSlug.test(name))
          .map(({ name, description }) => ({ slug: name, description })),
      }),
    },
    read_skill: {
      schema: readSkillSchema,
      description: "Read SKILL.md or a bundled file from an installed skill.",
      execute: (input: unknown) => {
        const { slug, path } = readSkillSchema.parse(input);
        const skill = skills.find(({ name }) => name === slug);
        if (!skill) throw new Error("Skill unavailable");
        const content =
          path === "SKILL.md"
            ? skill.content
            : skill.files.find(
                (file) => file.path === path && safePath(file.path),
              )?.content;
        if (content === undefined) throw new Error("Skill file unavailable");
        return { slug, path, content };
      },
    },
  };
  const list: { name: string; description: string; inputSchema: object }[] = [
    ...(options.pendingQuestions
      ? [
          {
            name: "ask_user",
            description:
              "Ask the user to choose an essential creative direction.",
            inputSchema: z.toJSONSchema(askUserInputSchema, {
              io: "input",
            }),
          },
        ]
      : []),
    ...tools.map(({ name, description, schema }) => ({
      name,
      description,
      inputSchema: name.startsWith("design_")
        ? schema
        : z.toJSONSchema(schema as z.ZodType, {
            io: "input",
            unrepresentable: "any",
          }),
    })),
    ...Object.entries(localTools).map(([name, { description, schema }]) => ({
      name,
      description,
      inputSchema: z.toJSONSchema(schema, { io: "input" }),
    })),
  ];

  async function recordImage(
    input: Record<string, unknown>,
    output: Record<string, unknown>,
    strict = false,
    externalId?: string,
  ) {
    const args = readImageGenerationToolInput(input);
    const pending = output.jobPending === true;
    const outputImageRef =
      typeof output.imageRef === "string"
        ? canonicalImageRef(output.imageRef)
        : undefined;
    if (!args || (!pending && !outputImageRef && !output.error)) return;
    const scope = {
      threadId: run.threadId,
      sessionId: run.sessionId,
      contextKey: contextKey(config),
    };
    const refs = Array.isArray(args.inputImages)
      ? args.inputImages.flatMap((ref: unknown) =>
          typeof ref === "string" ? (canonicalImageRef(ref) ?? []) : [],
        )
      : [];
    const timestamp = now();
    try {
      await ledgerStore.update(scope, async (ledger) => {
        const existing =
          externalId &&
          ledger.tasks
            .flatMap((task) => task.revisions)
            .find((revision) => revision.jobId === `external-${externalId}`);
        if (existing) {
          output.ledgerRev = existing.rev;
          return false;
        }
        if (client)
          await reconcilePendingLedgerRevisions(
            ledger,
            client,
            run.sessionId,
            signal,
          );
        const active = activeCreativeTask(ledger);
        const parent = active?.revisions
          .slice()
          .reverse()
          .find(
            (revision) =>
              revision.outputImageRef && refs.includes(revision.outputImageRef),
          );
        const uniqueRefs = [...new Set(refs)];
        const retry =
          active &&
          uniqueRefs.length > 0 &&
          uniqueRefs.every((ref) =>
            active.originalRefs.some(({ imageRef }) => imageRef === ref),
          );
        const task =
          active && (parent || retry)
            ? active
            : startCreativeTask(ledger, timestamp);
        const revision = {
          rev: 1,
          parentRev:
            parent?.rev ?? (retry ? task.activeBaselineRev : null) ?? null,
          mode: parent
            ? ("generated_edit" as const)
            : retry
              ? ("original_refs_retry" as const)
              : refs.length
                ? ("initial_from_refs" as const)
                : ("text_to_image" as const),
          title: ledgerText(typeof args.title === "string" ? args.title : ""),
          fullPrompt: ledgerText(
            typeof args.prompt === "string" ? args.prompt : "",
          ),
          inputImages: refs,
          status: pending
            ? ("pending" as const)
            : output.error
              ? ("failed" as const)
              : ("completed" as const),
          jobId: externalId
            ? `external-${externalId}`
            : typeof output.jobId === "string"
              ? output.jobId
              : undefined,
          assetId:
            typeof output.assetId === "string" ? output.assetId : undefined,
          outputImageRef,
          changedDimensions: [],
          createdAt: timestamp,
          completedAt: pending ? undefined : timestamp,
        };
        const replaceOriginalRefs = Boolean(
          active &&
            !parent &&
            retry &&
            uniqueRefs.length < active.originalRefs.length,
        );
        recordCreativeRevision(
          task,
          revision,
          refs
            .filter((imageRef) => imageRef !== parent?.outputImageRef)
            .map((imageRef) => ({ imageRef, addedAt: timestamp })),
          run.prompt,
          replaceOriginalRefs ? { replaceOriginalRefs: true } : undefined,
        );
        output.ledgerRev = revision.rev;
        return true;
      });
    } catch (error) {
      structuredLogger.warn("mcp_creative_revision_save_failed", {
        runId: run.runId,
      });
      if (strict) throw error;
    }
  }

  return {
    list,
    async ingestNativeImage(
      id: string,
      image: {
        buffer: Buffer;
        mimeType: string;
        width: number;
        height: number;
      },
      prompt: string,
      engine: "codex" | "antigravity-acp" = "codex",
    ) {
      if (!client || !run.canvasId || !mediaTasks?.persistImage)
        throw new Error("Image persistence is unavailable.");
      if (
        !allowsNativeImageGeneration(run) ||
        (run.agentEngine && run.agentEngine !== engine)
      )
        throw new Error("当前图片模型已锁定，拒绝保存原生生图。");
      signal.throwIfAborted();
      const model =
        engine === "codex" ? "codex/native-image" : "antigravity/native-image";
      const modelDisplayName =
        engine === "codex" ? "Codex 原生生图" : "Antigravity 原生生图";
      const effectivePrompt = prompt || run.prompt;
      const title =
        effectivePrompt.replace(/\s+/g, " ").trim().slice(0, 40) || "生成图片";
      const persisted = await mediaTasks.persistImage(
        `data:${image.mimeType};base64,${image.buffer.toString("base64")}`,
        image.mimeType,
        effectivePrompt,
        26214400,
      );
      signal.throwIfAborted();
      const placement = await insertExternalGeneratedMedia(
        client,
        run.canvasId,
        id,
        {
          asset_id: persisted.assetId,
          signed_url: persisted.url,
          object_path: "",
          width: image.width,
          height: image.height,
          mime_type: image.mimeType,
        },
        {
          title,
          prompt: effectivePrompt,
          model,
          placement: {
            run_id: run.runId,
            ...(run.canvasVisibleBounds
              ? { visible_bounds: run.canvasVisibleBounds }
              : {}),
          },
        },
      );
      const output = {
        assetId: persisted.assetId,
        imageUrl: persisted.url,
        width: image.width,
        height: image.height,
        mimeType: image.mimeType,
        title,
        summary: title,
        source: engine === "antigravity-acp" ? "Antigravity CLI" : "Codex CLI",
        canvasNodeId: placement.canvas_node_id,
        canvasInsertError: placement.canvas_insert_error,
        generationDetails: {
          version: 1,
          medium: "image",
          preferenceMode: "auto",
          modelSource: "agent_auto",
          model,
          modelDisplayName,
          submission: "submitted",
          effective: {},
          task: { inputImageCount: 0, hasInputVideo: false },
        },
      };
      const imageRef = imageVision.rememberGenerated(config, {
        ...output,
        prompt: effectivePrompt,
      });
      try {
        await recordImage(
          { prompt: effectivePrompt, title: output.title },
          { ...output, imageRef },
          true,
          id,
        );
      } catch (error) {
        if (placement.canvas_node_id)
          emitEvent({
            type: "canvas.sync",
            runId: run.runId,
            timestamp: now(),
          });
        throw error;
      }
      return output;
    },
    async flushDirtyDesignDocuments() {
      await openPencilSessions?.flushAll();
    },
    async dispose() {
      await openPencilSessions?.dispose();
      imageVision.dispose();
      ledgerStore.dispose();
      mediaTasks?.dispose?.();
      if (backend?.sandboxDir)
        await rm(backend.sandboxDir, { recursive: true, force: true });
    },
    async call(name: string, input: Record<string, unknown>) {
      const identity = {
        runId: run.runId,
        toolCallId: randomUUID(),
        toolName: name,
        timestamp: now(),
      };
      const tool = tools.find((entry) => entry.name === name);
      const local = Object.hasOwn(localTools, name)
        ? localTools[name as keyof typeof localTools]
        : undefined;
      const invocation = {
        ...config,
        configurable: {
          ...config.configurable,
          checkpoint_ns: `${identity.toolCallId}|tool`,
        },
      };
      const isDesignTool = tool && name.startsWith("design_");
      const isDesignPreview = name === "design_export_image";
      emitEvent(formatToolStartedEvent(identity, input));
      let result: Record<string, unknown>;
      const images: { type: "image"; data: string; mimeType: "image/png" }[] =
        [];
      try {
        signal.throwIfAborted();
        if (
          isDesignTool &&
          (Object.hasOwn(input, "path") || Object.hasOwn(input, "image_data"))
        )
          throw new Error("设计工具不接受本地 path 或原始 image_data 参数。");
        let output: unknown;
        if (name === "ask_user" && options.pendingQuestions) {
          if (!run.userId || !run.canvasId)
            throw new Error("Question context unavailable.");
          options.mcpRunBridge?.touch(run.runId);
          const { request, result } = options.pendingQuestions.ask({
            ...identity,
            userId: run.userId,
            canvasId: run.canvasId,
            sessionId: run.sessionId,
            source: "mcp",
            questions: askUserToolInputSchema.parse(input).questions,
            signal,
          });
          emitEvent({
            type: "user_question.requested",
            runId: run.runId,
            timestamp: now(),
            request,
          });
          output = await result;
          emitEvent({
            type: "user_question.resolved",
            runId: run.runId,
            timestamp: now(),
            resolution: output as Awaited<typeof result>,
          });
        } else
          output = tool
            ? await tool.invoke(input, invocation)
            : await local?.execute(input);
        if (!isRecord(output) || Array.isArray(output))
          throw new Error("Invalid tool result");
        result = output;
        if (name === "generate_image") {
          await recordImage(input, result);
          if (
            !result.jobPending &&
            !result.error &&
            typeof result.imageRef === "string"
          ) {
            try {
              const { buffer } = await imageVision.readImageBuffer(
                result.imageRef,
                invocation,
                signal,
              );
              const png = await sharp(buffer, {
                limitInputPixels: AGENT_IMAGE_PIXEL_LIMIT,
              })
                .rotate()
                .resize(1024, 1024, { fit: "inside", withoutEnlargement: true })
                .png()
                .toBuffer();
              images.push({
                type: "image",
                data: png.toString("base64"),
                mimeType: "image/png",
              });
            } catch {
              structuredLogger.warn("mcp_generated_preview_failed", {
                runId: run.runId,
              });
            }
          }
        }
        if (name === "view_images" || isDesignPreview) {
          for (const preview of imageVision.readPreviews(invocation)) {
            if (isDesignPreview && preview.imageRef !== result.previewRef)
              continue;
            images.push({
              type: "image",
              data: preview.dataUri.slice("data:image/png;base64,".length),
              mimeType: "image/png",
            });
          }
        }
        signal.throwIfAborted();
      } catch (error) {
        signal.throwIfAborted();
        structuredLogger.warn("mcp_tool_call_failed", {
          runId: run.runId,
          toolName: name,
        });
        result = isDesignTool
          ? designFailure(error)
          : {
              error: "Tool call failed. Check the arguments and try again.",
            };
        images.length = 0;
      } finally {
        if (name === "view_images" || isDesignPreview)
          imageVision.clearPreviews(invocation);
      }
      if (
        result.jobPending === true &&
        (name === "generate_image" || name === "generate_video")
      ) {
        result = {
          ...result,
          imageReady: name === "generate_image" ? false : undefined,
          summary:
            "Generation is running in the background. No new media is ready for review yet.",
        };
      }
      result = redactToolErrors(result);
      const completed = formatToolCompletedEvent(
        { ...identity, timestamp: now() },
        result,
      );
      emitEvent(completed);
      if (result.canvasNodeId && !result.jobPending)
        emitEvent({ type: "canvas.sync", runId: run.runId, timestamp: now() });
      const failed = Boolean(result.error);
      const text = JSON.stringify(
        failed && !isDesignTool
          ? {
              error: result.error,
              summary: result.summary,
              ...(completed.output?.generationDetails
                ? { generationDetails: completed.output.generationDetails }
                : {}),
            }
          : result,
      );
      return {
        content: [{ type: "text" as const, text }, ...images],
        ...(failed ? { isError: true } : {}),
      };
    },
  };
}

function redactToolErrors(
  value: Record<string, unknown>,
): Record<string, unknown> {
  return JSON.parse(
    JSON.stringify(value, (key, entry) => {
      if (
        typeof entry === "string" &&
        (key === "error" ||
          key === "canvasInsertError" ||
          (key === "summary" && value.error))
      ) {
        return redactMediaDetailText(entry).slice(0, 1000);
      }
      return entry;
    }),
  );
}
