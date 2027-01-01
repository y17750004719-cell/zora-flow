import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { SAFE_THINKING_EFFORT_PATTERN, type StreamEvent } from "@zora/shared";
import {
  credentialWatchPaths,
  readCredentialPathsFingerprint,
} from "../../accounts/account-fingerprint.js";
import { buildUserMessage } from "../builtin/index.js";
import { AsyncPushChannel } from "../event-channel.js";
import type { ExternalAgentRunner } from "../types.js";
import { CodexAppServerClient } from "./app-server-client.js";
import { createCodexEventMapper } from "./event-mapper.js";
import { allowsNativeImageGeneration } from "./image-policy.js";
import { createNativeImageEvents } from "./native-image-events.js";
import { createCodexProbe, resolveCodexBinary } from "./probe.js";
import { CodexRateLimits } from "./rate-limits.js";
import {
  codexUserInputResponse,
  parseCodexUserInput,
} from "./request-user-input.js";
import {
  type CodexSpawnPermissionConfig,
  buildCodexSpawnSpec,
  resolveCodexEffectivePermissionMode,
  validateCodexWorkspaceDir,
} from "./sandbox.js";

type ThreadResponse = { thread: { id: string }; model?: string };
type TurnResponse = { turn: { id: string } };

export function createCodexRunner(dataRoot: string) {
  const rateLimits = new CodexRateLimits();
  const accountRateLimits = new Map<string, CodexRateLimits>([
    ["system", rateLimits],
  ]);
  const accountFingerprints = new Map<string, string>();
  const probe = createCodexProbe(dataRoot, rateLimits);
  return {
    id: "codex",
    displayName: "Codex CLI",
    description: "使用本机已登录的 Codex CLI。",
    get cachedProbe() {
      return probe.cached;
    },
    get cachedRateLimits() {
      return rateLimits.snapshot;
    },
    invalidateAccountProbe() {
      probe.invalidate();
      accountFingerprints.clear();
      accountRateLimits.clear();
      accountRateLimits.set("system", rateLimits);
    },
    async validateConfig(config: CodexSpawnPermissionConfig) {
      if (config.permissionMode === "workspace")
        await validateCodexWorkspaceDir(config.workspaceDir ?? "", dataRoot);
    },
    probe: probe.probe,
    readRateLimits: probe.readRateLimits,
    testConnection: probe.testConnection,
    dispose: probe.dispose,
    async *run(context) {
      const { signal, runId, processes } = context;
      signal.throwIfAborted();
      yield {
        type: "run.started",
        runId,
        timestamp: new Date().toISOString(),
        sessionId: context.request.sessionId,
        conversationId: context.request.conversationId,
      };
      const effectivePermissionMode = resolveCodexEffectivePermissionMode(
        context.config.permissionMode,
        "safe",
      );
      const binary = await resolveCodexBinary(context.config);
      const spec = await buildCodexSpawnSpec(
        context.config,
        dataRoot,
        context.canvasMcp,
        context.managedAccountHome,
        {
          effectivePermissionMode,
          allowNativeImageGeneration: allowsNativeImageGeneration(
            context.request,
          ),
        },
      );
      const channel = new AsyncPushChannel<StreamEvent>();
      const accountId = context.request.agentAccountId ?? "system";
      const fingerprint = await readCredentialPathsFingerprint(
        credentialWatchPaths("codex", context.managedAccountHome),
      );
      if (
        accountFingerprints.get(accountId) !== fingerprint ||
        fingerprint === "unreadable"
      ) {
        if (accountId === "system") rateLimits.snapshot = null;
        else accountRateLimits.delete(accountId);
        if (fingerprint === "unreadable") accountFingerprints.delete(accountId);
        else accountFingerprints.set(accountId, fingerprint);
      }
      let limits = accountRateLimits.get(accountId);
      if (!limits) {
        limits = new CodexRateLimits();
        accountRateLimits.set(accountId, limits);
      }
      const mapper = createCodexEventMapper(
        runId,
        limits,
        context.canvasMcp?.consumeToolStart,
        effectivePermissionMode === "workspace",
        spec.canvasServerName,
      );
      const messageId = randomUUID();
      let client: CodexAppServerClient | undefined;
      let turnId: string | undefined;
      let threadId: string | undefined;
      let model = context.model;
      let interrupt: Promise<unknown> | undefined;
      const nativeImages = createNativeImageEvents({
        runId,
        home: context.managedAccountHome ?? join(homedir(), ".codex"),
        threadId: () => threadId,
        signal,
        enabled: allowsNativeImageGeneration(context.request),
        ingest: context.canvasMcp?.ingestNativeImage,
        emit: (event) => channel.push(event),
      });
      const abort = () => {
        if (client && threadId && turnId)
          interrupt ??= Promise.race([
            client.turnInterrupt({ threadId, turnId }).catch(() => {}),
            delay(300, undefined, { ref: false }),
          ]);
        nativeImages.cancel();
        channel.close();
      };
      signal.addEventListener("abort", abort, { once: true });
      try {
        signal.throwIfAborted();
        client = new CodexAppServerClient(
          binary,
          spec,
          processes,
          runId,
          (method, params) => {
            if (nativeImages.handle(method, params)) return;
            const event = mapper(method, params);
            if (!event) return;
            if (event.type === "run.failed") {
              for (const pending of mapper.settleFailedWebSearches(
                event.error.message,
              ))
                channel.push(pending);
            }
            if (
              event.type === "message.delta" ||
              event.type === "thinking.delta"
            )
              event.messageId = messageId;
            if (
              (event.type === "run.completed" ||
                event.type === "run.failed" ||
                event.type === "run.canceled") &&
              threadId
            ) {
              context.setSessionBinding({
                externalSessionId: threadId,
                ...(model ? { model } : {}),
                ...(event.usage ? { usage: event.usage } : {}),
              });
              void nativeImages.settle("图片生成未完成。").then(() => {
                channel.push(event);
                channel.close();
              });
            } else channel.push(event);
          },
          (error) => {
            void nativeImages
              .settle("图片生成中断。")
              .then(() => channel.close({ error }));
          },
          (method, params) => {
            if (method !== "item/tool/requestUserInput") return undefined;
            return (async () => {
              if (
                !context.pendingQuestions ||
                !context.userId ||
                !context.canvasId
              )
                throw new Error("Question context unavailable.");
              const questions = parseCodexUserInput(params);
              const toolCallId = randomUUID();
              const timestamp = new Date().toISOString();
              const { request, result } = context.pendingQuestions.ask({
                runId,
                sessionId: context.request.sessionId,
                userId: context.userId,
                canvasId: context.canvasId,
                toolCallId,
                source: "codex",
                questions,
                signal,
              });
              channel.push({
                type: "tool.started",
                runId,
                toolCallId,
                toolName: "ask_user",
                input: { questions },
                timestamp,
              });
              channel.push({
                type: "user_question.requested",
                runId,
                timestamp,
                request,
              });
              const resolution = await result;
              const finished = new Date().toISOString();
              channel.push({
                type: "user_question.resolved",
                runId,
                timestamp: finished,
                resolution,
              });
              channel.push({
                type: "tool.completed",
                runId,
                toolCallId,
                toolName: "ask_user",
                output: resolution,
                outputSummary: resolution.summary,
                timestamp: finished,
              });
              if (resolution.status !== "answered")
                throw new Error("User input canceled.");
              return codexUserInputResponse(resolution);
            })();
          },
        );
        await client.initialize();
        signal.throwIfAborted();
        const threadParams = {
          cwd: spec.cwd,
          sandbox: spec.sandbox,
          approvalPolicy: "never",
          model: context.model,
          developerInstructions: context.canvasMcp?.systemPrompt?.replaceAll(
            "zora_canvas",
            spec.canvasServerName,
          ),
        };
        const resumed = context.externalSessionId
          ? await client
              .threadResume<ThreadResponse>({
                ...threadParams,
                threadId: context.externalSessionId,
              })
              .catch((error) => {
                if (!(error instanceof Error) || !error.cause) throw error;
                return undefined;
              })
          : undefined;
        signal.throwIfAborted();
        const thread =
          resumed ?? (await client.threadStart<ThreadResponse>(threadParams));
        threadId = thread.thread.id;
        model = thread.model ?? context.model;
        context.setSessionBinding({
          externalSessionId: threadId,
          ...(model ? { model } : {}),
        });
        const text = [
          resumed ? "" : context.handoffSummary,
          buildUserMessage(
            context.request.prompt,
            context.attachments,
            context.request.mentions,
            "mcp",
            context.request.activeDesignDocument,
          ).text,
        ]
          .filter(Boolean)
          .join("\n\n");
        signal.throwIfAborted();
        const result = await client.turnStart<TurnResponse>({
          threadId,
          cwd: spec.cwd,
          sandboxPolicy: spec.sandboxPolicy,
          approvalPolicy: "never",
          effort:
            context.reasoningEffort &&
            context.reasoningEffort !== "default" &&
            SAFE_THINKING_EFFORT_PATTERN.test(context.reasoningEffort)
              ? context.reasoningEffort
              : undefined,
          input: [
            { type: "text", text, text_elements: [] },
            ...context.attachments.map(({ path }) => ({
              type: "localImage",
              path,
            })),
          ],
        });
        turnId = result.turn.id;
        if (signal.aborted) abort();
        yield* channel;
        signal.throwIfAborted();
      } finally {
        signal.removeEventListener("abort", abort);
        channel.close();
        try {
          await interrupt;
          await nativeImages.settle("图片生成中断。");
          await client?.close();
        } finally {
          await spec.cleanup();
        }
      }
    },
  } satisfies ExternalAgentRunner;
}
