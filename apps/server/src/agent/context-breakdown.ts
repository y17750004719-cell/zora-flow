import type { BaseMessage } from "@langchain/core/messages";
import { convertToOpenAITool } from "@langchain/core/utils/function_calling";
import type { ContextBreakdown, ModelContext } from "@zora/shared";
import {
  estimateMessageTokens,
  estimateRequestMessage,
  estimateTokens,
} from "./token-estimator.js";

export async function measureContextBreakdown(input: {
  systemMessage: BaseMessage;
  tools: unknown[];
  messages: BaseMessage[];
  temporary: BaseMessage[];
  profile: ModelContext;
}): Promise<ContextBreakdown> {
  const system = estimateMessageTokens(input.systemMessage);
  const tools = estimateTokens(
    input.tools.map((tool) => {
      try {
        return convertToOpenAITool(tool as never);
      } catch {
        return tool;
      }
    }),
  );
  const summaryMessages = input.messages.filter(
    (message) => message.additional_kwargs.lc_source === "summarization",
  );
  const ordinaryMessages = input.messages.filter(
    (message) => message.additional_kwargs.lc_source !== "summarization",
  );
  const sumTokens = async (messages: BaseMessage[]) =>
    (
      await Promise.all(
        messages.map((message) =>
          estimateRequestMessage(message, input.profile),
        ),
      )
    ).reduce((sum, tokens) => sum + tokens, 0);
  const [messages, temporary, summary] = await Promise.all([
    sumTokens(ordinaryMessages),
    sumTokens(input.temporary),
    sumTokens(summaryMessages),
  ]);

  return {
    system,
    tools,
    messages,
    temporary,
    summary,
    total: system + tools + messages + temporary + summary,
    source: "estimated",
  };
}
