import type {
  ChatMessageCreateRequest,
  MessageCreateResponse,
  MessageListResponse,
  RunCreateRequest,
  RunCreateResponse,
  SessionCreateResponse,
  SessionListResponse,
  SessionStats,
} from "@zora/shared";
import {
  type UserQuestionAnswerItem,
  sessionStatsSchema,
  userQuestionRequestSchema,
} from "@zora/shared";
import { dedupeRequest } from "../dedupe-request";
import { getServerBaseUrl } from "../env";
import { apiRequest, apiVoid, authHeaders, authJsonHeaders } from "./client";

export async function createRun(
  payload: RunCreateRequest,
  options?: { accessToken?: string },
) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (options?.accessToken) {
    headers.Authorization = `Bearer ${options.accessToken}`;
  }

  const response = await fetch(`${getServerBaseUrl()}/api/agent/runs`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw new Error(`Run creation failed with status ${response.status}`);
  }

  return (await response.json()) as RunCreateResponse;
}

export async function listPendingQuestionsHttp(
  accessToken: string,
  runId: string,
) {
  const result = await apiRequest<{ pendingQuestions: unknown[] }>(
    `/api/agent/runs/${encodeURIComponent(runId)}/questions/pending`,
    { headers: authHeaders(accessToken) },
  );
  return result.pendingQuestions.map((question) =>
    userQuestionRequestSchema.parse(question),
  );
}

export async function listSessionPendingQuestionsHttp(
  accessToken: string,
  sessionId: string,
) {
  const result = await apiRequest<{ pendingQuestions: unknown[] }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/questions/pending`,
    { headers: authHeaders(accessToken) },
  );
  return result.pendingQuestions.map((question) =>
    userQuestionRequestSchema.parse(question),
  );
}

export async function submitQuestionAnswerHttp(
  accessToken: string,
  payload: {
    runId: string;
    sessionId: string;
    questionId: string;
    action: "submit" | "cancel";
    answers?: UserQuestionAnswerItem[];
  },
) {
  return apiRequest<{ status: string }>(
    `/api/agent/runs/${encodeURIComponent(payload.runId)}/questions/${encodeURIComponent(payload.questionId)}/answer`,
    {
      method: "POST",
      headers: authJsonHeaders(accessToken),
      body: JSON.stringify({
        sessionId: payload.sessionId,
        action: payload.action,
        answers: payload.answers,
      }),
    },
  );
}

export function fetchSessions(
  accessToken: string,
  canvasId: string,
): Promise<SessionListResponse> {
  return dedupeRequest(`sessions:${canvasId}`, async () => {
    return apiRequest<SessionListResponse>(
      `/api/canvases/${canvasId}/sessions`,
      { headers: authHeaders(accessToken) },
    );
  });
}

export async function createSession(
  accessToken: string,
  canvasId: string,
  title?: string,
): Promise<SessionCreateResponse> {
  return apiRequest(`/api/canvases/${canvasId}/sessions`, {
    method: "POST",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify(title ? { title } : {}),
  });
}

export async function updateSessionTitle(
  accessToken: string,
  sessionId: string,
  title: string,
): Promise<void> {
  return apiVoid(`/api/sessions/${sessionId}`, {
    method: "PATCH",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify({ title }),
  });
}

export async function deleteSession(
  accessToken: string,
  sessionId: string,
): Promise<void> {
  return apiVoid(`/api/sessions/${sessionId}`, {
    method: "DELETE",
    headers: authHeaders(accessToken),
  });
}

export async function fetchMessages(
  accessToken: string,
  sessionId: string,
  page?: {
    limit?: number | undefined;
    before?: string | undefined;
    after?: string | undefined;
    messageId?: string | undefined;
  },
  signal?: AbortSignal,
): Promise<MessageListResponse> {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(page ?? {}))
    if (value !== undefined) query.set(key, String(value));
  return apiRequest(
    `/api/sessions/${sessionId}/messages${query.size ? `?${query}` : ""}`,
    { headers: authHeaders(accessToken), ...(signal ? { signal } : {}) },
  );
}

export async function fetchSessionStats(
  accessToken: string,
  sessionId: string,
): Promise<SessionStats> {
  return sessionStatsSchema.parse(
    await apiRequest(`/api/sessions/${sessionId}/stats`, {
      headers: authHeaders(accessToken),
    }),
  );
}

export async function saveMessage(
  accessToken: string,
  sessionId: string,
  data: ChatMessageCreateRequest,
): Promise<MessageCreateResponse> {
  return apiRequest(`/api/sessions/${sessionId}/messages`, {
    method: "POST",
    headers: authJsonHeaders(accessToken),
    body: JSON.stringify(data),
  });
}
