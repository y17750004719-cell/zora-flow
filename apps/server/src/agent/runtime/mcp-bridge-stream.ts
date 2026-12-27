import type { StreamEvent } from "@zora/shared";
import { createCanvasMcpTools } from "../../mcp/canvas-mcp-tools.js";
import { ZORA_EXTERNAL_AGENT_SYSTEM_PROMPT } from "../prompts/external-agent-system.js";
import type { prepareRunnerAttachments } from "../runners/attachments.js";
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
  const abort = () => channel.close();
  let producer: Promise<void> | undefined;
  try {
    const token = bridge.registerRun({ runId: run.runId, signal, tools });
    signal.addEventListener("abort", abort, { once: true });
    const botContextBlock = await buildRunBotContext(options, run);
    const driverContext = {
      ...context,
      canvasMcp: {
        url: `http://127.0.0.1:${options.env.port}/api/mcp/canvas`,
        token,
        systemPrompt: [ZORA_EXTERNAL_AGENT_SYSTEM_PROMPT, botContextBlock]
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
          channel.push(event);
          if (isTerminalEvent(event) || signal.aborted) break;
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
    signal.removeEventListener("abort", abort);
    channel.close();
    await producer;
    await tools.dispose();
  }
}
