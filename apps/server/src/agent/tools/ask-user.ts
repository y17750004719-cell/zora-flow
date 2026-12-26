import { randomUUID } from "node:crypto";
import { dispatchCustomEvent } from "@langchain/core/callbacks/dispatch";
import { askUserToolInputSchema } from "@zora/shared";
import { tool } from "langchain";
import { z } from "zod";
import type { PendingQuestionRegistry } from "../pending-question-registry.js";

export const askUserInputSchema = z.object({
  questions: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        header: z.string().max(80).optional(),
        question: z.string().min(1).max(1000),
        multiSelect: z.boolean().optional(),
        allowOther: z.boolean().optional(),
        required: z.boolean().optional(),
        placeholder: z.string().max(120).optional(),
        options: z
          .array(
            z.object({
              id: z.string().optional(),
              label: z.string().min(1).max(200),
              description: z.string().max(500).optional(),
              recommended: z.boolean().optional(),
            }),
          )
          .max(9)
          .optional(),
      }),
    )
    .min(1)
    .max(6),
});
export function createAskUserTool(registry: PendingQuestionRegistry) {
  return tool(
    async (input, runtime) => {
      const config = runtime.configurable as
        | Record<string, unknown>
        | undefined;
      const { run_id, session_id, user_id, canvas_id } = config ?? {};
      if (
        typeof run_id !== "string" ||
        typeof session_id !== "string" ||
        typeof user_id !== "string" ||
        typeof canvas_id !== "string" ||
        !runtime.signal
      )
        throw new Error("Question context unavailable.");
      const { request, result } = registry.ask({
        runId: run_id,
        sessionId: session_id,
        userId: user_id,
        canvasId: canvas_id,
        toolCallId:
          (runtime.callbacks && !Array.isArray(runtime.callbacks)
            ? runtime.callbacks.getParentRunId()
            : undefined) ??
          runtime.toolCall?.id ??
          randomUUID(),
        source: "builtin",
        questions: askUserToolInputSchema.parse(input).questions,
        signal: runtime.signal,
      });
      try {
        await dispatchCustomEvent("zora.user_question.requested", request);
      } catch (error) {
        registry.resolveAnswer({
          userId: user_id,
          sessionId: session_id,
          runId: run_id,
          questionId: request.questionId,
          action: "cancel",
        });
        throw error;
      }
      const resolution = await result;
      await dispatchCustomEvent("zora.user_question.resolved", resolution);
      return resolution;
    },
    {
      name: "ask_user",
      description:
        "Ask the user to choose when an essential creative decision is ambiguous.",
      schema: askUserInputSchema,
    },
  );
}
