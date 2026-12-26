import { z } from "zod";
import { runCreateRequestSchema } from "./contracts.js";
import { streamEventSchema } from "./events.js";
import { userQuestionAnswerItemSchema } from "./user-question.js";

// --- Server → Client: Push Event (replaces SSE) ---

export const wsServerEventSchema = z.object({
  type: z.literal("event"),
  event: streamEventSchema,
  seq: z.number().int().positive().optional(),
  replay: z.boolean().optional(),
  sessionId: z.string().optional(),
  generation: z.string().optional(),
});

// --- Server → Client: RPC Request ---

export const wsRpcRequestSchema = z.object({
  type: z.literal("rpc.request"),
  id: z.string().min(1),
  method: z.string().min(1),
  params: z.record(z.unknown()).default({}),
});

// --- Server → Client: Command Ack ---

export const wsCommandAckSchema = z.object({
  type: z.literal("command.ack"),
  action: z.string().min(1),
  payload: z.record(z.unknown()),
});

// --- Client → Server: Command ---

export const wsRunCommandSchema = z.object({
  type: z.literal("command"),
  action: z.literal("agent.run"),
  requestId: z.string().min(1).max(128).optional(),
  payload: runCreateRequestSchema,
});

export const wsCancelCommandSchema = z.object({
  type: z.literal("command"),
  action: z.literal("agent.cancel"),
  payload: z.object({ runId: z.string().min(1) }),
});

export const wsResumeCommandSchema = z.object({
  type: z.literal("command"),
  action: z.literal("canvas.resume"),
  requestId: z.string().min(1).max(128).optional(),
  payload: z.object({
    canvasId: z.string().min(1),
    sessionId: z.string().min(1).optional(),
    lastSeq: z.number().int().min(0).default(0),
    replayScope: z.literal("session").optional(),
    generation: z.string().min(1).max(128).optional(),
    runId: z.string().min(1).max(128).optional(),
  }),
});

export const wsQuestionAnswerCommandSchema = z.object({
  type: z.literal("command"),
  action: z.literal("chat.question_answer"),
  requestId: z.string().min(1).max(128).optional(),
  payload: z.object({
    runId: z.string().min(1),
    sessionId: z.string().min(1),
    questionId: z.string().min(1).max(128),
    action: z.enum(["submit", "cancel"]),
    answers: z.array(userQuestionAnswerItemSchema).optional(),
  }),
});

export const wsCommandSchema = z.discriminatedUnion("action", [
  wsRunCommandSchema,
  wsCancelCommandSchema,
  wsResumeCommandSchema,
  wsQuestionAnswerCommandSchema,
]);

// --- Client → Server: RPC Response ---

export const wsRpcResponseSchema = z.object({
  type: z.literal("rpc.response"),
  id: z.string().min(1),
  result: z.record(z.unknown()).optional(),
  error: z.string().optional(),
});

// --- Union: Client → Server ---
// Uses z.union instead of z.discriminatedUnion because wsCommandSchema is itself
// a discriminated union (by "action"), which Zod v3 does not support as a nested
// element in another discriminatedUnion.

export const wsClientMessageSchema = z.union([
  wsRunCommandSchema,
  wsCancelCommandSchema,
  wsResumeCommandSchema,
  wsQuestionAnswerCommandSchema,
  wsRpcResponseSchema,
]);

// --- Union: Server → Client ---

export const wsServerMessageSchema = z.discriminatedUnion("type", [
  wsServerEventSchema,
  wsRpcRequestSchema,
  wsCommandAckSchema,
]);

// --- Type exports ---

export type WsServerEvent = z.infer<typeof wsServerEventSchema>;
export type WsRpcRequest = z.infer<typeof wsRpcRequestSchema>;
export type WsCommandAck = z.infer<typeof wsCommandAckSchema>;
export type WsRunCommand = z.infer<typeof wsRunCommandSchema>;
export type WsCancelCommand = z.infer<typeof wsCancelCommandSchema>;
export type WsResumeCommand = z.infer<typeof wsResumeCommandSchema>;
export type WsCommand = z.infer<typeof wsCommandSchema>;
export type WsRpcResponse = z.infer<typeof wsRpcResponseSchema>;
export type WsClientMessage = z.infer<typeof wsClientMessageSchema>;
export type WsServerMessage = z.infer<typeof wsServerMessageSchema>;
