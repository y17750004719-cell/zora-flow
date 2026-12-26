import {
  type UserQuestionResolution,
  askUserToolInputSchema,
} from "@zora/shared";
import { z } from "zod";

const paramsSchema = z.object({
  questions: z
    .array(
      z.object({
        id: z.string(),
        header: z.string().optional(),
        question: z.string(),
        isSecret: z.boolean().optional(),
        isOther: z.boolean().optional(),
        options: z
          .array(
            z.object({ label: z.string(), description: z.string().optional() }),
          )
          .nullable()
          .optional(),
      }),
    )
    .min(1)
    .max(6),
});
export function parseCodexUserInput(params: unknown) {
  const parsed = paramsSchema.parse(params);
  if (parsed.questions.some((question) => question.isSecret))
    throw new Error("Secret questions are not supported.");
  return askUserToolInputSchema.parse({
    questions: parsed.questions.map((question) => ({
      id: question.id,
      header: question.header,
      question: question.question,
      allowOther: !question.options?.length || (question.isOther ?? true),
      options: question.options ?? [],
    })),
  }).questions;
}
export function codexUserInputResponse(resolution: UserQuestionResolution) {
  return {
    answers: Object.fromEntries(
      resolution.answers.map((answer) => [
        answer.questionId,
        {
          answers: [
            ...answer.selectedLabels,
            ...(answer.otherText ? [answer.otherText] : []),
          ],
        },
      ]),
    ),
  };
}
