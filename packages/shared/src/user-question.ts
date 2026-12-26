import { z } from "zod";
import {
  runIdSchema,
  sessionIdSchema,
  timestampSchema,
  toolCallIdSchema,
} from "./contracts.js";

export const MAX_USER_QUESTIONS_PER_REQUEST = 6;
export const MAX_USER_QUESTION_OPTIONS = 9;
export const MAX_USER_QUESTION_OTHER_CHARS = 2000;
export const userQuestionOptionSchema = z.object({
  id: z.string().min(1).max(128).optional(),
  label: z.string().trim().min(1).max(200),
  description: z.string().trim().max(500).optional(),
  recommended: z.boolean().optional(),
});
export const userQuestionItemSchema = z.object({
  id: z.string().min(1).max(128),
  header: z.string().trim().max(80).optional(),
  question: z.string().trim().min(1).max(1000),
  multiSelect: z.boolean().default(false),
  allowOther: z.boolean().default(true),
  required: z.boolean().optional(),
  placeholder: z.string().trim().max(120).optional(),
  options: z
    .array(userQuestionOptionSchema)
    .max(MAX_USER_QUESTION_OPTIONS)
    .default([]),
});
export const userQuestionSourceSchema = z.enum(["builtin", "mcp", "codex"]);
export const userQuestionRequestSchema = z.object({
  questionId: z.string().min(1).max(128),
  runId: runIdSchema,
  sessionId: sessionIdSchema,
  toolCallId: toolCallIdSchema,
  source: userQuestionSourceSchema,
  questions: z
    .array(userQuestionItemSchema)
    .min(1)
    .max(MAX_USER_QUESTIONS_PER_REQUEST),
  createdAt: timestampSchema,
  expiresAt: timestampSchema,
});
export const userQuestionAnswerItemSchema = z.object({
  questionId: z.string().min(1).max(128),
  selectedLabels: z
    .array(z.string().trim().min(1).max(200))
    .max(MAX_USER_QUESTION_OPTIONS)
    .default([]),
  otherText: z.string().max(MAX_USER_QUESTION_OTHER_CHARS).optional(),
  skipped: z.boolean().optional(),
});
export const userQuestionResolutionStatusSchema = z.enum([
  "answered",
  "canceled",
  "timeout",
]);
export const userQuestionResolutionSchema = z.object({
  questionId: z.string().min(1).max(128),
  status: userQuestionResolutionStatusSchema,
  answers: z.array(userQuestionAnswerItemSchema).default([]),
  resolvedAt: timestampSchema,
  summary: z.string().max(1000),
});
export const askUserToolInputSchema = z.object({
  questions: z
    .array(userQuestionItemSchema)
    .min(1)
    .max(MAX_USER_QUESTIONS_PER_REQUEST),
});
export const askUserToolOutputSchema = userQuestionResolutionSchema;
export type UserQuestionItem = z.infer<typeof userQuestionItemSchema>;
export type UserQuestionRequest = z.infer<typeof userQuestionRequestSchema>;
export type UserQuestionAnswerItem = z.infer<
  typeof userQuestionAnswerItemSchema
>;
export type UserQuestionResolution = z.infer<
  typeof userQuestionResolutionSchema
>;
export function formatUserQuestionSummary(
  questions: UserQuestionItem[],
  answers: UserQuestionAnswerItem[],
): string {
  return questions
    .map((question) => {
      const answer = answers.find((item) => item.questionId === question.id);
      const values = [
        ...(answer?.selectedLabels ?? []),
        ...(answer?.otherText?.trim() ? [answer.otherText.trim()] : []),
      ];
      return `${question.question}: ${values.join("、") || "已跳过"}`;
    })
    .join("\n")
    .slice(0, 1000);
}
