import type { StreamEvent } from "@zora/shared";
import { designFlushFailed } from "../../features/editors/open-pencil-session-manager.js";
import { createCanvasMcpTools } from "../../mcp/canvas-mcp-tools.js";
import { ZORA_EXTERNAL_AGENT_SYSTEM_PROMPT } from "../prompts/external-agent-system.js";
import type { prepareRunnerAttachments } from "../runners/attachments.js";
import { allowsNativeImageGeneration } from "../runners/codex/image-policy.js";
import { AsyncPushChannel } from "../runners/event-channel.js";
import type { ExternalAgentRunContext } from "../runners/types.js";
import { buildRunBotContext } from "./bot-run-context.js";
import { isTerminalEvent } from "./run-persistence.js";
import type {
  CreateAgentRuntimeOptions,
  ExternalRunSessionState,
  RuntimeRunRecord,
} from "./types.js";

type BridgeOptions = {
  options: CreateAgentRuntimeOptions;
  run: RuntimeRunRecord;
  now: () => string;
  context: ExternalAgentRunContext;
  attachments: Awaited<ReturnType<typeof prepareRunnerAttachments>>;
  state: ExternalRunSessionState;
  runWithSwitch: (
    context: ExternalAgentRunContext,
  ) => AsyncGenerator<StreamEvent>;
};

export async function* wrapExternalEventsWithMcpBridge({
  options,
  run,
  now,
  context,
  attachments,
  state,
  runWithSwitch,
}: BridgeOptions) {
  const signal = run.controller.signal;
  const bridge = options.mcpRunBridge;
  if (!bridge) {
    yield* runWithSwitch(context);
    return;
  }
  const channel = new AsyncPushChannel<StreamEvent>();
  const mcpStarts = new Map<string, number>();
  const tools = await createCanvasMcpTools(
    options,
    run,
    attachments.files,
    (event) => {
      if (event.type === "tool.started") {
        state.toolSideEffectObserved = true;
        mcpStarts.set(event.toolName, (mcpStarts.get(event.toolName) ?? 0) + 1);
      }
      channel.push(event);
    },
    now,
  );
  let producer: Promise<void> | undefined;
  try {
    const token = bridge.registerRun({ runId: run.runId, signal, tools });
    const botContextBlock = await buildRunBotContext(options, run);
    const driverContext = {
      ...context,
      canvasMcp: {
        url: `http://127.0.0.1:${options.env.port}/api/mcp/canvas`,
        token,
        ingestNativeImage: tools.ingestNativeImage,
        systemPrompt: [
          ZORA_EXTERNAL_AGENT_SYSTEM_PROMPT,
          (run.agentEngine === "codex" ||
            run.agentEngine === "antigravity-acp") &&
          allowsNativeImageGeneration(run)
            ? run.imageGenerationPreference?.mode === "agent-native"
              ? "本轮优先使用当前智能体原生生图，结果自动入库并上画布；不要重复生成同一张图。"
              : "按需在当前智能体原生生图和 zora_canvas.generate_image 项目模型之间选择，选择一种后不要重复生成同一张图。"
            : "本轮生图统一使用 zora_canvas.generate_image，禁止调用原生生图或 Antigravity image-generator 子代理。",
          botContextBlock,
        ]
          .filter(Boolean)
          .join("\n\n"),
        consumeToolStart(name: string) {
          const count = mcpStarts.get(name) ?? 0;
          if (!count) return false;
          mcpStarts.set(name, count - 1);
          return true;
        },
      },
    };
    producer = (async () => {
      try {
        for await (const event of runWithSwitch(driverContext)) {
          if (event.type === "run.completed") {
            bridge.revoke(run.runId);
            try {
              await tools.flushDirtyDesignDocuments();
            } catch (error) {
              signal.throwIfAborted();
              channel.push(designFlushFailed(run.runId, now(), error));
              break;
            }
          }
          channel.push(event);
          if (isTerminalEvent(event)) break;
        }
        channel.close();
      } catch (error) {
        channel.close({ error });
      } finally {
        bridge.revoke(run.runId);
      }
    })();
    yield* channel;
    signal.throwIfAborted();
  } finally {
    bridge.revoke(run.runId);
    channel.close();
    await producer;
    await tools.dispose();
  }
}
