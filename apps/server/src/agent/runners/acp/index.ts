// Adapted from stablyai/orca (MIT), antigravity session containment, commit acd1a24e.
// Copyright (c) 2026 Lovecast Inc.
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ContentBlock,
  LoadSessionResponse,
  NewSessionRequest,
  NewSessionResponse,
  PromptRequest,
  PromptResponse,
  SessionConfigOption,
  SetSessionConfigOptionResponse,
} from "@agentclientprotocol/sdk";
import type { StreamEvent } from "@zora/shared";
import { resolveAccountEnv } from "../../accounts/account-dirs.js";
import { resolveClaudeRuntimeEnv } from "../../accounts/claude-auth.js";
import { buildUserMessage } from "../builtin/index.js";
import { allowsNativeImageGeneration } from "../codex/image-policy.js";
import { buildSanitizedCodexEnv } from "../codex/sandbox.js";
import { AsyncPushChannel } from "../event-channel.js";
import type { ExternalAgentRunContext } from "../types.js";
import { connectAcp } from "./client.js";
import {
  classifyAcpFailure,
  isAntigravityQuotaNotice,
  isCopilotQuotaNotice,
  providerResetAt,
} from "./dialects.js";
import { createAcpEventMapper } from "./event-mapper.js";
import { canvasMcpServer, withAbsoluteMcpCommands } from "./mcp-attach.js";
import { agySessionDirectory, createAgyNativeImages } from "./native-images.js";
import type { createSafeWorkspaces } from "./safe-workspaces.js";
import { getAcpThinkingOptions } from "./thinking-options.js";

const activeAgySlots = new Set<string>();

export type AcpLaunch = { command: string; args: string[] };

/** Runtime driver. Launch resolution is supplied by the registry, never by a prompt. */
export function createAcpRun(
  agentId: string,
  resolveLaunch: () => Promise<AcpLaunch>,
  safeWorkspaces?: ReturnType<typeof createSafeWorkspaces>,
  dataRoot?: string,
) {
  return async function* run(
    context: ExternalAgentRunContext,
  ): AsyncGenerator<StreamEvent> {
    const { runId, signal } = context;
    signal.throwIfAborted();
    yield {
      type: "run.started",
      runId,
      timestamp: new Date().toISOString(),
      sessionId: context.request.sessionId,
      conversationId: context.request.conversationId,
    };
    const leased =
      !context.workspaceDir && safeWorkspaces
        ? await safeWorkspaces.acquire(
            context.request.sessionId,
            context.request.agentAccountId ?? "system",
          )
        : undefined;
    const temporary =
      context.workspaceDir || leased
        ? undefined
        : await mkdtemp(join(tmpdir(), "zora-acp-run-"));
    const cwd = context.workspaceDir ?? leased?.path ?? temporary;
    if (!cwd) throw new Error("ACP workspace unavailable");
    const channel = new AsyncPushChannel<StreamEvent>();
    const map = createAcpEventMapper(
      runId,
      agentId,
      randomUUID(),
      context.canvasMcp?.consumeToolStart,
    );
    let client: ReturnType<typeof connectAcp> | undefined;
    let sessionId: string | undefined;
    let cancel: Promise<void> | undefined;
    let nativeImages:
      | Awaited<ReturnType<typeof createAgyNativeImages>>
      | undefined;
    let agySlot: string | undefined;
    let quotaNotice = false;
    let quotaReset: number | undefined;
    const abort = () => {
      if (client)
        cancel ??= sessionId ? client.cancel(sessionId) : client.close();
    };
    signal.addEventListener("abort", abort, { once: true });
    const task = (async () => {
      try {
        const launch = await resolveLaunch();
        signal.throwIfAborted();
        if (agentId === "antigravity-acp") {
          if (!dataRoot) throw new Error("Antigravity data root unavailable.");
          const slot = await agySessionDirectory(
            dataRoot,
            context.request.sessionId,
          );
          if (activeAgySlots.has(slot))
            throw new Error("Antigravity session is already running.");
          activeAgySlots.add(slot);
          agySlot = slot;
          nativeImages = await createAgyNativeImages({
            slot,
            runId,
            signal,
            allowed: allowsNativeImageGeneration(context.request),
            ingest: context.canvasMcp?.ingestNativeImage,
            emit: (event) => channel.push(event),
          });
          const geminiDir = join(homedir(), ".gemini");
          launch.args = [
            ...launch.args,
            "--gemini-dir",
            geminiDir,
            "--app-data-dir",
            relative(geminiDir, slot),
          ];
        }
        const accountAgent = agentId === "claude-acp" ? "claude" : agentId;
        const env =
          accountAgent === "claude"
            ? await resolveClaudeRuntimeEnv(
                buildSanitizedCodexEnv(),
                context.managedAccountHome,
              )
            : resolveAccountEnv(
                buildSanitizedCodexEnv(),
                accountAgent,
                context.managedAccountHome,
              );
        client = connectAcp({
          ...launch,
          cwd,
          env,
          runId,
          ...(agentId === "antigravity-acp"
            ? {
                allowNativeImageGeneration: allowsNativeImageGeneration(
                  context.request,
                ),
              }
            : {}),
          processes: context.processes,
          ...(context.workspaceDir
            ? { workspaceDir: context.workspaceDir }
            : {}),
          onUpdate: (update) => {
            if (
              isAntigravityQuotaNotice(agentId, update) ||
              isCopilotQuotaNotice(agentId, update)
            ) {
              quotaNotice = true;
              const content = (update as { content?: { text?: unknown } })
                .content?.text;
              if (typeof content === "string")
                quotaReset = providerResetAt(content);
              return;
            }
            const ownedByNativeImages = nativeImages?.handle(update) === true;
            const event = ownedByNativeImages ? undefined : map(update);
            if (event) channel.push(event);
          },
        });
        await client.ready;
        const init = await client.agent.request("initialize", {
          protocolVersion: 1,
          clientCapabilities: context.workspaceDir
            ? {
                fs: { readTextFile: true, writeTextFile: true },
                terminal: true,
              }
            : {},
          clientInfo: { name: "zora", version: "1.0.0" },
        });
        if (init.protocolVersion !== 1)
          throw new Error("Unsupported ACP protocol version");
        signal.throwIfAborted();
        const bridgePath = fileURLToPath(
          new URL(
            `../../../mcp/stdio-bridge.${import.meta.url.endsWith(".ts") ? "ts" : "js"}`,
            import.meta.url,
          ),
        );
        const servers = context.canvasMcp
          ? await withAbsoluteMcpCommands(
              [
                canvasMcpServer(
                  context.canvasMcp,
                  init.agentCapabilities?.mcpCapabilities?.http === true,
                  bridgePath,
                ),
              ],
              env,
              cwd,
            )
          : [];
        if (context.canvasMcp && servers.length !== 1)
          throw new Error("Canvas MCP unavailable");
        let resumed = Boolean(
          context.externalSessionId && init.agentCapabilities?.loadSession,
        );
        let configOptions: SessionConfigOption[] = [];
        if (resumed && context.externalSessionId) {
          try {
            const loaded = await client.agent.request<LoadSessionResponse>(
              "session/load",
              {
                sessionId: context.externalSessionId,
                cwd,
                mcpServers: servers,
              },
            );
            sessionId = context.externalSessionId;
            configOptions = loaded.configOptions ?? [];
          } catch (error) {
            // Some agents bind sessions to a cwd; a fresh safe-mode directory cannot load it.
            if (
              !error ||
              typeof error !== "object" ||
              !("code" in error) ||
              error.code !== -32602
            )
              throw error;
            resumed = false;
          }
        }
        if (!resumed) {
          const session = await client.agent.request<
            NewSessionResponse,
            NewSessionRequest
          >("session/new", {
            cwd,
            mcpServers: servers,
          });
          sessionId = session.sessionId;
          configOptions = session.configOptions ?? [];
        }
        if (!sessionId) throw new Error("ACP session unavailable");
        if (context.model) {
          const modelOption = configOptions.find(
            (option) => option.type === "select" && option.category === "model",
          );
          if (!modelOption || modelOption.type !== "select")
            throw new Error("ACP agent does not advertise model selection");
          if (modelOption.currentValue !== context.model) {
            const updated =
              await client.agent.request<SetSessionConfigOptionResponse>(
                "session/set_config_option",
                {
                  sessionId,
                  configId: modelOption.id,
                  value: context.model,
                },
              );
            configOptions = updated?.configOptions ?? configOptions;
          }
        }
        const thinking = getAcpThinkingOptions(configOptions);
        const effort = thinking?.values.get(context.reasoningEffort);
        if (thinking && effort && effort !== thinking.option.currentValue)
          await client.agent.request("session/set_config_option", {
            sessionId,
            configId: thinking.option.id,
            value: effort,
          });
        context.setSessionBinding({
          externalSessionId: sessionId,
          ...(context.model ? { model: context.model } : {}),
        });
        if (signal.aborted) {
          abort();
          signal.throwIfAborted();
        }
        const prompt: ContentBlock[] = [
          {
            type: "text",
            text: [
              context.canvasMcp?.systemPrompt,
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
              .join("\n\n"),
          },
        ];
        if (init.agentCapabilities?.promptCapabilities?.image) {
          for (const image of context.attachments)
            prompt.push({
              type: "image",
              mimeType: image.mimeType,
              data: (await readFile(image.path)).toString("base64"),
            });
        }
        const result = await client.agent.request<
          PromptResponse,
          PromptRequest
        >("session/prompt", {
          sessionId,
          prompt,
        });
        await nativeImages?.settle();
        if (quotaNotice) {
          channel.push({
            type: "run.failed",
            runId,
            timestamp: new Date().toISOString(),
            error: {
              code: "agent_runner_rate_limited",
              message: "智能体达到使用限额，请切换账户后重试。",
              ...(quotaReset ? { details: { resetsAt: quotaReset } } : {}),
            },
          });
          return;
        }
        channel.push({
          type:
            result.stopReason === "cancelled"
              ? "run.canceled"
              : "run.completed",
          runId,
          timestamp: new Date().toISOString(),
        });
      } catch (error) {
        try {
          await nativeImages?.settle();
        } catch (settleError) {
          console.warn(
            "Antigravity image capture could not be settled:",
            settleError instanceof Error
              ? settleError.message
              : "unknown error",
          );
        }
        if (signal.aborted)
          channel.push({
            type: "run.canceled",
            runId,
            timestamp: new Date().toISOString(),
          });
        else {
          const failure =
            error && typeof error === "object"
              ? (error as { code?: number; message?: string; data?: unknown })
              : {};
          const classification = classifyAcpFailure(agentId, failure);
          channel.push({
            type: "run.failed",
            runId,
            timestamp: new Date().toISOString(),
            error: {
              code:
                classification.kind === "rate_limit"
                  ? "agent_runner_rate_limited"
                  : "run_failed",
              ...("resetsAt" in classification &&
              classification.resetsAt !== undefined
                ? { details: { resetsAt: classification.resetsAt } }
                : {}),
              message:
                classification.kind === "rate_limit"
                  ? "智能体达到使用限额，请切换账户后重试。"
                  : "智能体运行失败，请检查配置后重试。",
            },
          });
        }
      } finally {
        channel.close();
      }
    })();
    try {
      yield* channel;
      await task;
    } finally {
      signal.removeEventListener("abort", abort);
      try {
        await cancel;
        await client?.close();
      } finally {
        try {
          if (temporary) await rm(temporary, { recursive: true, force: true });
        } finally {
          if (agySlot) activeAgySlots.delete(agySlot);
          leased?.release();
        }
      }
    }
  };
}
