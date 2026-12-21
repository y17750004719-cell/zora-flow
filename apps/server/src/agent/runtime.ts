import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import type { WebImageProxyRegistry } from "../features/web-images/proxy-token-registry.js";
import type { WebImagePersistService } from "../features/web-images/web-image-persist-service.js";
import type { MediaTaskAdapterFactory } from "./media-task-adapter.js";

import type { BaseLanguageModel } from "@langchain/core/language_models/base";
import { HumanMessage } from "@langchain/core/messages";
import type { PutOperation } from "@langchain/langgraph-checkpoint";
import type {
  ImageAttachment,
  ImageGenerationPreference,
  MessageMention,
  RunCancelResponse,
  RunCreateRequest,
  RunCreateResponse,
  StreamEvent,
  VideoGenerationPreference,
} from "@zora/shared";
import type { ServerEnv } from "../config/env.js";
import type { LocalClient } from "../database/user.js";
import type { AgentRunMetadataService } from "../features/agent-runs/agent-run-service.js";
import type { ViewerService } from "../features/bootstrap/ensure-user-foundation.js";
import { detectImageMimeType } from "../lib/file-validation.js";
import {
  classifyRunError,
  sanitizeErrorForClient,
} from "../utils/error-sanitizer.js";
import { structuredLogger } from "../utils/structured-logger.js";
import { createPipelineLogger } from "../ws/logger.js";
import { createAgentBackend } from "./backends/index.js";
import {
  type ZoraAgent,
  type ZoraAgentFactory,
  createDefaultModelSpecifier,
  createZoraDeepAgent,
} from "./deep-agent.js";
import type { AgentPersistenceService } from "./persistence/index.js";
import { adaptDeepAgentStream } from "./stream-adapter.js";
import {
  type WorkspaceSkillEntry,
  loadWorkspaceSkills,
} from "./workspace-skills.js";

/**
 * Build the text portion of a user message, appending <input_images> XML
 * tags when attachments are present so the LLM can reference them by assetId.
 */
export function buildUserMessage(
  prompt: string,
  attachments: ImageAttachment[],
  mentions: MessageMention[] = [],
): { text: string } {
  const xmlBlocks: string[] = [];

  const inputImagesXml = buildInputImagesXml(attachments);
  if (inputImagesXml) xmlBlocks.push(inputImagesXml);

  const mentionXmlBlocks = buildMentionXmlBlocks(mentions);
  xmlBlocks.push(...mentionXmlBlocks);

  if (!xmlBlocks.length) return { text: prompt };
  return { text: `${prompt}\n\n${xmlBlocks.join("\n\n")}` };
}

function buildInputImagesXml(attachments: ImageAttachment[]): string | null {
  if (attachments.length === 0) return null;

  const imageXml = attachments.map((attachment, i) => {
    const nameAttr = attachment.name
      ? ` name="${escapeXmlAttribute(attachment.name)}"`
      : "";
    return `<image index="${i + 1}" asset_id="${escapeXmlAttribute(attachment.assetId)}" mime_type="${escapeXmlAttribute(attachment.mimeType)}"${nameAttr} />`;
  });

  return xmlSection("input_images", imageXml);
}

function buildMentionXmlBlocks(mentions: MessageMention[]): string[] {
  const xmlBlocks: string[] = [];

  const mentionedModels = mentions.filter(
    (
      mention,
    ): mention is Extract<MessageMention, { mentionType: "image-model" }> =>
      mention.mentionType === "image-model",
  );
  if (mentionedModels.length > 0) {
    const modelXml = mentionedModels.map(
      (mention, i) =>
        `<model index="${i + 1}" id="${escapeXmlAttribute(mention.id)}" display_name="${escapeXmlAttribute(mention.label)}" />`,
    );

    xmlBlocks.push(xmlSection("human_image_model_mentions", modelXml));
  }

  const mentionedBrandKitAssets = mentions.filter(
    (
      mention,
    ): mention is Extract<MessageMention, { mentionType: "brand-kit-asset" }> =>
      mention.mentionType === "brand-kit-asset",
  );
  if (mentionedBrandKitAssets.length > 0) {
    const assetXml = mentionedBrandKitAssets.map((mention, i) => {
      const textContentAttr =
        mention.textContent != null
          ? ` text_content="${escapeXmlAttribute(mention.textContent)}"`
          : "";
      const fileUrlAttr =
        mention.fileUrl != null
          ? ` file_url="${escapeXmlAttribute(mention.fileUrl)}"`
          : "";
      return `<brand_kit_asset index="${i + 1}" id="${escapeXmlAttribute(mention.id)}" type="${escapeXmlAttribute(mention.assetType)}" display_name="${escapeXmlAttribute(mention.label)}"${textContentAttr}${fileUrlAttr} />`;
    });

    xmlBlocks.push(xmlSection("human_brand_kit_mentions", assetXml));
  }

  // Skill mentions — tell the agent to read and follow the mentioned skill
  const mentionedSkills = mentions.filter(
    (mention): mention is Extract<MessageMention, { mentionType: "skill" }> =>
      mention.mentionType === "skill",
  );
  if (mentionedSkills.length > 0) {
    const skillXml = mentionedSkills.map(
      (mention, i) =>
        `<skill index="${i + 1}" id="${escapeXmlAttribute(mention.id)}" name="${escapeXmlAttribute(mention.label)}" slug="${escapeXmlAttribute(mention.slug)}">\nThe user explicitly requested this skill. Read \`/workspace-skills/${mention.slug}/SKILL.md\` for full instructions and follow them.\n</skill>`,
    );
    xmlBlocks.push(xmlSection("human_skill_mentions", skillXml));
  }

  return xmlBlocks;
}

function xmlSection(name: string, items: string[]) {
  return `<${name} count="${items.length}">\n  ${items.join("\n  ")}\n</${name}>`;
}

function escapeXmlAttribute(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

/**
 * Build a lookup map from assetId to base64 data URI.
 * Stored in configurable so tools can resolve assetId references.
 */
export function buildAttachmentDataMap(
  downloaded: Array<{ assetId: string; mimeType: string; base64: string }>,
): Record<string, string> {
  return Object.fromEntries(
    downloaded.map((item) => [
      item.assetId,
      `data:${item.mimeType};base64,${item.base64}`,
    ]),
  );
}

type RuntimeRunStatus =
  | "accepted"
  | "canceled"
  | "completed"
  | "failed"
  | "running";

type RuntimeRunRecord = RunCreateRequest & {
  accessToken?: string;
  consumed: boolean;
  controller: AbortController;
  expiresAt: number;
  retainedForSocket: boolean;
  modelOverride?: string;
  runId: string;
  status: RuntimeRunStatus;
  threadId?: string;
  userId?: string;
};

type CreateAgentRuntimeOptions = {
  webImageProxyRegistry?: WebImageProxyRegistry | undefined;
  webImagePersistService?: WebImagePersistService | undefined;

  agentPersistenceService?: AgentPersistenceService;
  agentFactory?: ZoraAgentFactory;
  agentRunMetadataService?: AgentRunMetadataService;
  createMediaTasks?: MediaTaskAdapterFactory;
  createUserClient?: (accessToken: string) => LocalClient;
  env: ServerEnv;
  eventDelayMs?: number;
  model?: BaseLanguageModel | string;
  now?: () => string;
  runIdFactory?: () => string;
  viewerService?: ViewerService;
};

export type AgentRunService = ReturnType<typeof createAgentRunService>;

export function createAgentRunService(options: CreateAgentRuntimeOptions) {
  const now = options.now ?? (() => new Date().toISOString());
  const runs = new Map<string, RuntimeRunRecord>();
  const pendingTtlMs = 5 * 60_000;
  const recent = new Map<
    string,
    { expiresAt: number; consumed: boolean; canceled: boolean }
  >();
  let cleanupTimer: ReturnType<typeof setInterval> | undefined;
  const findRun = (runId: string) => {
    const run = runs.get(runId);
    if (run && !run.consumed && run.expiresAt <= Date.now()) {
      runs.delete(runId);
      return undefined;
    }
    return run;
  };
  const getRecentRun = (runId: string) => {
    const record = recent.get(runId);
    if (record && record.expiresAt > Date.now()) return record;
    recent.delete(runId);
    return undefined;
  };
  const retainTerminal = (
    runId: string,
    consumed: boolean,
    canceled: boolean,
  ) => {
    if (recent.size >= 128) recent.delete(recent.keys().next().value ?? "");
    recent.set(runId, { expiresAt: Date.now() + 60_000, consumed, canceled });
  };
  const runIdFactory = options.runIdFactory ?? (() => randomUUID());

  const resolvedAgentFactory: ZoraAgentFactory =
    options.agentFactory ??
    ((agentOptions) =>
      createZoraDeepAgent({
        ...agentOptions,
        ...(options.createUserClient
          ? { createUserClient: options.createUserClient }
          : {}),
      }));

  const service = {
    cancelRun(runId: string): RunCancelResponse | null {
      const run = findRun(runId);
      if (!run && getRecentRun(runId)?.canceled)
        return { runId, status: "canceled" };
      if (!run || run.status === "completed" || run.status === "failed") {
        return null;
      }

      if (!run.controller.signal.aborted) {
        run.controller.abort();
      }

      run.status = "canceled";
      if (!run.consumed && !run.retainedForSocket) {
        runs.delete(runId);
        retainTerminal(runId, false, true);
      }
      return {
        runId,
        status: "canceled",
      };
    },

    createRun(
      input: RunCreateRequest,
      runOptions?: {
        accessToken?: string;
        model?: string;
        retainedForSocket?: boolean;
        threadId?: string;
        userId?: string;
      },
    ): RunCreateResponse {
      const runId = runIdFactory();
      const { accessToken: _ignoredAccessToken, ...runInput } = input;

      runs.set(runId, {
        ...runInput,
        ...(runOptions?.accessToken
          ? { accessToken: runOptions.accessToken }
          : {}),
        consumed: false,
        controller: new AbortController(),
        expiresAt: Date.now() + pendingTtlMs,
        retainedForSocket: Boolean(runOptions?.retainedForSocket),
        ...(runOptions?.model ? { modelOverride: runOptions.model } : {}),
        ...(runOptions?.threadId ? { threadId: runOptions.threadId } : {}),
        ...(runOptions?.userId ? { userId: runOptions.userId } : {}),
        runId,
        status: "accepted",
      });

      cleanupTimer ??= setInterval(() => {
        for (const id of runs.keys()) findRun(id);
        for (const id of recent.keys()) getRecentRun(id);
      }, 60_000).unref();

      return {
        conversationId: input.conversationId,
        runId,
        sessionId: input.sessionId,
        status: "accepted",
      };
    },

    hasRun(runId: string) {
      return Boolean(findRun(runId));
    },

    async *streamRun(
      runId: string,
      streamOptions?: { deferSettlement: boolean },
    ): AsyncGenerator<StreamEvent> {
      const run = runs.get(runId);
      if (!run) {
        throw new Error(`Run not found: ${runId}`);
      }

      if (run.consumed) {
        return;
      }

      run.consumed = true;
      run.status = "running";

      const settlementService = streamOptions?.deferSettlement
        ? undefined
        : options.agentRunMetadataService;
      const rlog = createPipelineLogger("runtime", { runId });
      const signal = run.controller.signal;
      const cancelEvent = () => {
        run.status = "canceled";
        return syncPersistedRunFromEvent(
          settlementService,
          run,
          { runId, timestamp: now(), type: "run.canceled" },
          now,
        );
      };
      const markFailed = (error: unknown) => {
        const event = toFailedEvent(runId, now, error);
        run.status = "failed";
        return event;
      };
      const failRun = async (error: unknown) => {
        const event = markFailed(error);
        await updatePersistedRunFailure(settlementService, run, now, error);
        return event;
      };
      if (signal.aborted) {
        yield await cancelEvent();
        return;
      }

      try {
        await updatePersistedRunStatus(
          options.agentRunMetadataService,
          run,
          "running",
        );
      } catch (error) {
        yield markFailed(error);
        return;
      }

      let persistence: Awaited<
        ReturnType<NonNullable<AgentPersistenceService["getPersistence"]>>
      > | null = null;
      try {
        persistence =
          run.threadId && options.agentPersistenceService
            ? await options.agentPersistenceService.getPersistence()
            : null;
        rlog.lap("persistence_init");
      } catch (error) {
        yield await failRun(error);
        return;
      }

      if (run.threadId && !persistence) {
        yield await failRun(
          new Error(
            "Local persistence is required for persisted agent threads.",
          ),
        );
        return;
      }

      const mentionedImageModels = run.mentions
        ?.filter((mention) => mention.mentionType === "image-model")
        .map(({ id }) => id);
      const {
        submitImageJob,
        submitVideoJob,
        persistImage,
        dispose: disposeMediaTasks,
      } = options.createMediaTasks?.({
        runId: run.runId,
        signal: run.controller.signal,
        mentionedImageModels,
        imageGenerationPreference: run.imageGenerationPreference,
        videoGenerationPreference: run.videoGenerationPreference,
        ...(run.accessToken ? { accessToken: run.accessToken } : {}),
        ...(run.userId ? { userId: run.userId } : {}),
        ...(run.canvasId ? { canvasId: run.canvasId } : {}),
        ...(run.canvasVisibleBounds
          ? { canvasVisibleBounds: run.canvasVisibleBounds }
          : {}),
        ...(run.sessionId ? { sessionId: run.sessionId } : {}),
      }) ?? {};

      // Load workspace skills (user-installed skills from DB).
      // Done before backend creation so we know whether to add the
      // /workspace-skills/ Store route.
      let workspaceSkills: WorkspaceSkillEntry[] = [];
      if (run.canvasId && run.accessToken && options.createUserClient) {
        try {
          const wsClient = options.createUserClient(
            run.accessToken,
          ) as LocalClient;
          workspaceSkills = await loadWorkspaceSkills(wsClient, run.canvasId);
          rlog.lap("workspace_skills_loaded", {
            count: workspaceSkills.length,
          });
        } catch (err) {
          // Non-fatal: agent runs without workspace skills
          structuredLogger.warn("runtime_workspace_skills_load_failed", {
            error: err,
          });
        }
      }

      // Every backend route is read-only to the agent; media jobs persist separately.
      const backendResult = createAgentBackend(options.env, run.canvasId, {
        hasWorkspaceSkills: workspaceSkills.length > 0,
      });

      let agent: ZoraAgent | undefined;
      try {
        if (signal.aborted) {
          yield await cancelEvent();
          return;
        }
        try {
          const resolvedModel = run.modelOverride
            ? createDefaultModelSpecifier({
                ...options.env,
                agentModel: run.modelOverride,
              })
            : options.model;

          // Pre-write workspace skill SKILL.md files AND associated files
          // (scripts/, references/, assets/) into the Store so the agent can
          // read_file them via the /workspace-skills/ route.
          const store = persistence?.store;
          if (workspaceSkills.length > 0 && store && run.canvasId) {
            const storeNamespace = [
              "projects",
              run.canvasId,
              "workspace-skills",
            ];
            const now_ = new Date().toISOString();

            const writeOps: PutOperation[] = [];
            for (const skill of workspaceSkills) {
              // Write SKILL.md
              writeOps.push({
                namespace: storeNamespace,
                key: `/${skill.name}/SKILL.md`,
                value: {
                  content: skill.content.split("\n"),
                  created_at: now_,
                  modified_at: now_,
                },
              });
              // Write associated files (scripts/, references/, assets/)
              for (const file of skill.files) {
                writeOps.push({
                  namespace: storeNamespace,
                  key: `/${skill.name}/${file.path}`,
                  value: {
                    content: file.content.split("\n"),
                    created_at: now_,
                    modified_at: now_,
                  },
                });
              }
            }

            await store.batch(writeOps);
            const totalFiles = workspaceSkills.reduce(
              (sum, s) => sum + s.files.length,
              0,
            );
            rlog.lap("workspace_skills_stored", {
              count: workspaceSkills.length,
              files: totalFiles,
            });
          }

          agent = resolvedAgentFactory({
            backendResult,
            webImageProxyRegistry: options.webImageProxyRegistry,
            webImagePersistService: options.webImagePersistService,
            ...(run.canvasId ? { canvasId: run.canvasId } : {}),
            ...(persistence ? { checkpointer: persistence.checkpointer } : {}),
            env: options.env,
            ...(options.createUserClient
              ? { createUserClient: options.createUserClient }
              : {}),
            ...(resolvedModel ? { model: resolvedModel } : {}),
            ...(run.thinkingEffort
              ? { thinkingEffort: run.thinkingEffort }
              : {}),
            mediaPreferences: {
              mentionedImageModels,
              imageGenerationPreference: run.imageGenerationPreference,
              videoGenerationPreference: run.videoGenerationPreference,
            },
            ...(persistImage ? { persistImage } : {}),
            ...(submitImageJob ? { submitImageJob } : {}),
            ...(submitVideoJob ? { submitVideoJob } : {}),
            ...(persistence ? { store: persistence.store } : {}),
            ...(workspaceSkills.length > 0 ? { workspaceSkills } : {}),
          });
          rlog.lap("agent_factory_done");
        } catch (error) {
          yield await failRun(error);
          return;
        }

        let stream: AsyncIterable<unknown>;
        try {
          const attachments = run.attachments ?? [];
          const hasAttachments = attachments.length > 0;
          let userMessage: HumanMessage;
          let orderedUserAttachments: Array<{
            assetId: string;
            dataUri: string;
            name?: string;
          }> = [];

          if (hasAttachments) {
            // Pixels stay in runtime config for vision/tool resolution, outside graph state.
            const downloaded = await Promise.all(
              attachments.map(async (a) => {
                try {
                  let b64: string;
                  let declaredMime = normalizeImageMimeType(a.mimeType);
                  let detectedMime: string | null;
                  let responseMime: string | null = null;

                  // Handle data URIs directly (canvas-ref images) — no fetch needed
                  const dataUriMatch = a.url.match(
                    /^data:([^;]+);base64,(.+)$/,
                  );
                  if (dataUriMatch) {
                    const [, matchedMime, matchedData] = dataUriMatch;
                    if (!matchedMime || !matchedData) {
                      throw new Error("Invalid image data URI");
                    }
                    const bytes = Buffer.from(matchedData, "base64");
                    detectedMime = await detectImageMimeType(bytes);
                    declaredMime =
                      normalizeImageMimeType(matchedMime) ?? declaredMime;
                    b64 = matchedData;
                  } else {
                    const res = await fetch(a.url, { signal });
                    if (!res.ok)
                      throw new Error("Image attachment could not be loaded");
                    const buf = Buffer.from(await res.arrayBuffer());
                    detectedMime = await detectImageMimeType(buf);
                    responseMime = normalizeImageMimeType(
                      res.headers.get("content-type"),
                    );
                    b64 = buf.toString("base64");
                  }

                  const mime =
                    detectedMime ?? responseMime ?? declaredMime ?? "image/png";
                  if (
                    declaredMime &&
                    detectedMime &&
                    detectedMime !== declaredMime
                  ) {
                    structuredLogger.warn("agent_attachment_mime_corrected", {
                      assetId: a.assetId,
                      declaredMimeType: declaredMime,
                      detectedMimeType: detectedMime,
                    });
                  }

                  return {
                    assetId: a.assetId,
                    mimeType: mime,
                    base64: b64,
                  };
                } catch (error) {
                  signal.throwIfAborted();
                  structuredLogger.warn("agent_attachment_load_failed", {
                    assetId: a.assetId,
                    error,
                  });
                  // Some remote URLs are reachable by the provider but not this server.
                  return null;
                }
              }),
            );

            // Build XML text tags for LLM to reference by assetId. The actual
            // pixels are injected by imageVision middleware for this request
            // only, so they never enter the graph checkpoint.
            const { text: enrichedPrompt } = buildUserMessage(
              run.prompt,
              attachments.map((attachment, index) => ({
                ...attachment,
                mimeType: downloaded[index]?.mimeType ?? attachment.mimeType,
              })),
              run.mentions,
            );

            orderedUserAttachments = attachments.map(
              ({ assetId, url, name }, index) => {
                const image = downloaded[index];
                return {
                  assetId,
                  dataUri: image
                    ? `data:${image.mimeType};base64,${image.base64}`
                    : url,
                  ...(name ? { name } : {}),
                };
              },
            );

            userMessage = new HumanMessage({
              content: enrichedPrompt,
            });
          } else {
            const { text: enrichedPrompt } = buildUserMessage(
              run.prompt,
              [],
              run.mentions,
            );
            userMessage = new HumanMessage(enrichedPrompt);
          }

          rlog.lap("stream_call_start");
          signal.throwIfAborted();
          stream = agent.streamEvents(
            {
              messages: [userMessage],
            },
            {
              ...(run.threadId ||
              run.sessionId ||
              run.canvasId ||
              run.accessToken ||
              run.userId ||
              run.imageGenerationPreference ||
              run.videoGenerationPreference ||
              orderedUserAttachments.length > 0
                ? {
                    configurable: {
                      ...(run.imageGenerationPreference
                        ? {
                            imageGenerationPreference:
                              run.imageGenerationPreference,
                          }
                        : {}),
                      ...(run.videoGenerationPreference
                        ? {
                            videoGenerationPreference:
                              run.videoGenerationPreference,
                          }
                        : {}),
                      ...(run.threadId ? { thread_id: run.threadId } : {}),
                      ...(run.canvasId ? { canvas_id: run.canvasId } : {}),
                      ...(run.sessionId ? { session_id: run.sessionId } : {}),
                      ...(run.accessToken
                        ? { access_token: run.accessToken }
                        : {}),
                      ...(run.userId ? { user_id: run.userId } : {}),
                      ...(orderedUserAttachments.length > 0
                        ? {
                            user_attachments: orderedUserAttachments,
                            user_attachment_map: Object.fromEntries(
                              orderedUserAttachments.map(
                                ({ assetId, dataUri }) => [assetId, dataUri],
                              ),
                            ),
                          }
                        : {}),
                      ...(options.createUserClient
                        ? { createUserClient: options.createUserClient }
                        : {}),
                    },
                  }
                : {}),
              signal: run.controller.signal,
              version: "v2",
            },
          );
          rlog.lap("stream_call_returned");
        } catch (error) {
          if (signal.aborted) {
            yield await cancelEvent();
            return;
          }
          yield await failRun(error);
          return;
        }

        try {
          for await (const event of adaptDeepAgentStream({
            conversationId: run.conversationId,
            now,
            runId,
            sessionId: run.sessionId,
            signal: run.controller.signal,
            stream,
          })) {
            run.status = mapEventToStatus(event);
            let synchronizedEvent: StreamEvent;
            try {
              synchronizedEvent = await syncPersistedRunFromEvent(
                settlementService,
                run,
                event,
                now,
              );
            } catch (error) {
              yield markFailed(error);
              return;
            }
            yield synchronizedEvent;

            if (!isTerminalEvent(event) && options.eventDelayMs) {
              try {
                await delay(options.eventDelayMs, undefined, {
                  signal: run.controller.signal,
                });
              } catch {
                yield await cancelEvent();
                return;
              }
            }
          }
        } catch (streamError) {
          // Catch DB / checkpoint errors that bubble up from the LangGraph stream
          // (e.g. unavailable local persistence).
          // Instead of crashing the process, yield a clean failure event.
          structuredLogger.error("agent_runtime_stream_failed", {
            error: streamError,
          });
          const failedEvent = markFailed(streamError);
          await updatePersistedRunFailure(
            settlementService,
            run,
            now,
            streamError,
          ).catch((persistErr) =>
            structuredLogger.error("agent_runtime_failure_persist_failed", {
              error: persistErr,
            }),
          );
          yield failedEvent;
          return;
        }
      } finally {
        disposeMediaTasks?.();
        agent?.dispose?.();
        if (backendResult.sandboxDir) {
          rm(backendResult.sandboxDir, { recursive: true, force: true }).catch(
            (err) =>
              structuredLogger.warn("agent_sandbox_cleanup_failed", {
                error: err,
              }),
          );
        }
      }
    },
  };

  return {
    ...service,
    async *streamRun(
      ...args: Parameters<typeof service.streamRun>
    ): AsyncGenerator<StreamEvent> {
      const [runId] = args;
      const run = findRun(runId);
      if (!run) {
        const cancellation = getRecentRun(runId);
        if (!cancellation) throw new Error(`Run not found: ${runId}`);
        if (cancellation.canceled && !cancellation.consumed) {
          cancellation.consumed = true;
          yield { type: "run.canceled", runId, timestamp: now() };
        }
        return;
      }
      if (run.consumed) return;
      const release = () => {
        if (runs.get(runId) !== run) return;
        runs.delete(runId);
        retainTerminal(runId, true, run.status === "canceled");
      };
      const stream = service.streamRun(...args);
      try {
        for await (const event of stream) {
          if (isTerminalEvent(event)) {
            await stream.return(undefined);
            release();
            yield event;
            return;
          }
          yield event;
        }
      } finally {
        release();
      }
    },
    dispose() {
      clearInterval(cleanupTimer);
      cleanupTimer = undefined;
      for (const run of runs.values()) run.controller.abort();
      runs.clear();
      recent.clear();
    },
  };
}

function normalizeImageMimeType(
  value: string | null | undefined,
): string | null {
  const mime = value?.split(";", 1)[0]?.trim().toLowerCase();
  return mime && /^image\/[a-z0-9.+-]+$/.test(mime) ? mime : null;
}

function isTerminalEvent(event: StreamEvent) {
  return (
    event.type === "run.canceled" ||
    event.type === "run.completed" ||
    event.type === "run.failed"
  );
}

function mapEventToStatus(event: StreamEvent): RuntimeRunStatus {
  switch (event.type) {
    case "run.canceled":
      return "canceled";
    case "run.completed":
      return "completed";
    case "run.failed":
      return "failed";
    default:
      return "running";
  }
}

function toFailedEvent(
  runId: string,
  now: () => string,
  error: unknown,
): StreamEvent {
  const message = sanitizeErrorForClient(error);
  const errorCode = classifyRunError(error);
  structuredLogger.error("agent_run_failed", {
    runId,
    error: message,
    errorCode,
  });

  return {
    error: {
      code: "run_failed",
      message,
      details: { errorCode },
    },
    runId,
    timestamp: now(),
    type: "run.failed",
  };
}

async function updatePersistedRunStatus(
  agentRunMetadataService: AgentRunMetadataService | undefined,
  run: RuntimeRunRecord,
  status: "running" | "completed",
  options?: {
    completedAt?: string;
    performance?: Extract<
      StreamEvent,
      { type: "run.completed" }
    >["performance"];
    usage?: Extract<StreamEvent, { type: "run.completed" }>["usage"];
  },
) {
  if (!agentRunMetadataService || !run.threadId) {
    return;
  }

  await agentRunMetadataService.updateRun({
    ...(options?.completedAt ? { completedAt: options.completedAt } : {}),
    ...(options?.performance ? { performance: options.performance } : {}),
    runId: run.runId,
    status,
    ...(options?.usage ? { usage: options.usage } : {}),
  });
}

async function updatePersistedRunFailure(
  agentRunMetadataService: AgentRunMetadataService | undefined,
  run: RuntimeRunRecord,
  now: () => string,
  error: unknown,
) {
  if (!agentRunMetadataService || !run.threadId) {
    return;
  }

  await agentRunMetadataService.updateRun({
    completedAt: now(),
    errorCode: classifyRunError(error),
    errorMessage:
      error instanceof Error ? error.message : "Deep agent runtime failed.",
    runId: run.runId,
    status: "failed",
  });
}

async function syncPersistedRunFromEvent(
  agentRunMetadataService: AgentRunMetadataService | undefined,
  run: RuntimeRunRecord,
  event: StreamEvent,
  now: () => string,
): Promise<StreamEvent> {
  if (event.type === "run.completed") {
    await updatePersistedRunStatus(agentRunMetadataService, run, "completed", {
      completedAt: now(),
      performance: event.performance,
      usage: event.usage,
    });
    if (agentRunMetadataService) {
      try {
        return {
          ...event,
          sessionStats: await agentRunMetadataService.getSessionStats(
            run.sessionId,
          ),
        };
      } catch (error) {
        structuredLogger.warn("agent_run_session_stats_read_failed", {
          runId: run.runId,
          error,
        });
      }
    }
    return event;
  }

  if (event.type === "run.failed") {
    await updatePersistedRunFailure(
      agentRunMetadataService,
      run,
      now,
      Object.assign(new Error(event.error.message), {
        details: event.error.details,
      }),
    );
  }
  if (
    event.type === "run.canceled" &&
    agentRunMetadataService &&
    run.threadId
  ) {
    await agentRunMetadataService.updateRun({
      completedAt: now(),
      errorCode: "run_canceled",
      errorMessage: "Agent run was canceled.",
      runId: run.runId,
      status: "failed",
    });
  }
  return event;
}
