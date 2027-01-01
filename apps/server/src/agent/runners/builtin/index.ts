import { rm } from "node:fs/promises";
import { buildRunBotContext } from "../../runtime/bot-run-context.js";

import { HumanMessage } from "@langchain/core/messages";
import type { PutOperation } from "@langchain/langgraph-checkpoint";
import type {
  ImageAttachment,
  MessageMention,
  StreamEvent,
} from "@zora/shared";
import type { LocalClient } from "../../../database/user.js";
import {
  createOpenPencilSessions,
  designFlushFailed,
} from "../../../features/editors/open-pencil-session-manager.js";
import { detectImageMimeType } from "../../../lib/file-validation.js";
import { structuredLogger } from "../../../utils/structured-logger.js";
import { createPipelineLogger } from "../../../ws/logger.js";
import { createAgentBackend } from "../../backends/index.js";
import {
  type ZoraAgent,
  type ZoraAgentFactory,
  createDefaultModelSpecifier,
  createZoraDeepAgent,
} from "../../deep-agent.js";
import { adaptDeepAgentStream } from "../../stream-adapter.js";
import {
  type WorkspaceSkillEntry,
  loadWorkspaceSkills,
} from "../../workspace-skills.js";

import type {
  RuntimeBaseOptions,
  RuntimeRunRecord,
} from "../../runtime/base-types.js";

/**
 * Build the text portion of a user message, appending <input_images> XML
 * tags when attachments are present so the LLM can reference them by assetId.
 */
export function buildUserMessage<
  T extends Pick<ImageAttachment, "assetId" | "mimeType" | "name">,
>(
  prompt: string,
  attachments: readonly T[],
  mentions: MessageMention[] = [],
  skillAccess: "workspace" | "mcp" = "workspace",
  design?: RuntimeRunRecord["activeDesignDocument"],
): { text: string } {
  const xmlBlocks: string[] = [];

  const inputImagesXml = buildInputImagesXml(attachments);
  if (inputImagesXml) xmlBlocks.push(inputImagesXml);

  const mentionXmlBlocks = buildMentionXmlBlocks(mentions, skillAccess);
  xmlBlocks.push(...mentionXmlBlocks);

  if (design?.mode === "project-document") {
    const title = design.title
      ? ` title="${escapeXmlAttribute(design.title)}"`
      : "";
    xmlBlocks.push(
      `<active_design_document mode="project-document" documentId="${escapeXmlAttribute(design.documentId)}" revision="${design.revision}"${title} />`,
    );
  } else if (design) {
    xmlBlocks.push('<active_design_document mode="standalone" />');
  }

  if (!xmlBlocks.length) return { text: prompt };
  return { text: `${prompt}\n\n${xmlBlocks.join("\n\n")}` };
}

function buildInputImagesXml(
  attachments: readonly Pick<
    ImageAttachment,
    "assetId" | "mimeType" | "name"
  >[],
): string | null {
  if (attachments.length === 0) return null;

  const imageXml = attachments.map((attachment, i) => {
    const nameAttr = attachment.name
      ? ` name="${escapeXmlAttribute(attachment.name)}"`
      : "";
    return `<image index="${i + 1}" asset_id="${escapeXmlAttribute(attachment.assetId)}" mime_type="${escapeXmlAttribute(attachment.mimeType)}"${nameAttr} />`;
  });

  return xmlSection("input_images", imageXml);
}

function buildMentionXmlBlocks(
  mentions: MessageMention[],
  skillAccess: "workspace" | "mcp",
): string[] {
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
        `<skill index="${i + 1}" id="${escapeXmlAttribute(mention.id)}" name="${escapeXmlAttribute(mention.label)}" slug="${escapeXmlAttribute(mention.slug)}">\nThe user explicitly requested this skill. ${skillAccess === "mcp" ? "Call read_skill with the slug above and follow its instructions." : `Read \`/workspace-skills/${mention.slug}/SKILL.md\` for full instructions and follow them.`}\n</skill>`,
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

function normalizeImageMimeType(
  value: string | null | undefined,
): string | null {
  const mime = value?.split(";", 1)[0]?.trim().toLowerCase();
  return mime && /^image\/[a-z0-9.+-]+$/.test(mime) ? mime : null;
}

export function createBuiltinRunner(options: RuntimeBaseOptions) {
  const resolvedAgentFactory: ZoraAgentFactory =
    options.agentFactory ??
    ((agentOptions) =>
      createZoraDeepAgent({
        ...agentOptions,
        ...(options.createUserClient
          ? { createUserClient: options.createUserClient }
          : {}),
      }));

  return {
    id: "builtin" as const,
    async *run(
      run: RuntimeRunRecord,
      now: () => string,
      handoffSummary: string,
    ): AsyncGenerator<StreamEvent> {
      const { runId } = run;
      const designEvents: StreamEvent[] = [];
      const openPencilSessions = createOpenPencilSessions(
        options,
        run,
        now,
        (event) => designEvents.push(event),
      );
      const signal = run.controller.signal;
      const rlog = createPipelineLogger("runtime", { runId });
      const prompt = handoffSummary
        ? `${handoffSummary}\n\n${run.prompt}`
        : run.prompt;
      const persistence =
        run.threadId && options.agentPersistenceService
          ? await options.agentPersistenceService.getPersistence()
          : null;
      rlog.lap("persistence_init");

      if (run.threadId && !persistence) {
        throw new Error(
          "Local persistence is required for persisted agent threads.",
        );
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
        signal.throwIfAborted();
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
          const storeNamespace = ["projects", run.canvasId, "workspace-skills"];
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

        const botContextBlock = await buildRunBotContext(options, run);
        agent = resolvedAgentFactory({
          openPencilSessions,
          ...(options.botService ? { botService: options.botService } : {}),
          ...(botContextBlock ? { botContextBlock } : {}),
          pendingQuestions: options.pendingQuestions,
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
          ...(run.thinkingEffort ? { thinkingEffort: run.thinkingEffort } : {}),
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
                const dataUriMatch = a.url.match(/^data:([^;]+);base64,(.+)$/);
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
            prompt,
            attachments.map((attachment, index) => ({
              ...attachment,
              mimeType: downloaded[index]?.mimeType ?? attachment.mimeType,
            })),
            run.mentions,
            "workspace",
            run.activeDesignDocument,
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
            prompt,
            [],
            run.mentions,
            "workspace",
            run.activeDesignDocument,
          );
          userMessage = new HumanMessage(enrichedPrompt);
        }

        rlog.lap("stream_call_start");
        signal.throwIfAborted();
        const stream = agent.streamEvents(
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
                    run_id: run.runId,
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

        for await (const event of adaptDeepAgentStream({
          conversationId: run.conversationId,
          now,
          runId,
          sessionId: run.sessionId,
          signal,
          stream,
        })) {
          if (event.type === "run.completed" && openPencilSessions) {
            try {
              await openPencilSessions.flushAll();
            } catch (error) {
              signal.throwIfAborted();
              yield* designEvents.splice(0);
              yield designFlushFailed(runId, now(), error);
              return;
            }
          }
          yield* designEvents.splice(0);
          yield event;
        }
      } finally {
        await openPencilSessions?.dispose();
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
}
