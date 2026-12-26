"use client";

import {
  type StreamEvent,
  type UserQuestionAnswerItem,
  type UserQuestionRequest,
  userQuestionRequestSchema,
} from "@zora/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  listPendingQuestionsHttp,
  listSessionPendingQuestionsHttp,
  submitQuestionAnswerHttp,
} from "../lib/server-api";
import type { WebSocketHandle } from "./use-websocket";

export function usePendingQuestion(
  sessionId: string | null,
  accessToken: string,
  ws: WebSocketHandle,
) {
  const [question, setQuestion] = useState<UserQuestionRequest | null>(null);
  const sessionRef = useRef(sessionId);
  const version = useRef(0);
  const submission = useRef<AbortController | null>(null);
  sessionRef.current = sessionId;
  useEffect(() => {
    version.current++;
    const startVersion = version.current;
    setQuestion(null);
    if (sessionId) {
      void listSessionPendingQuestionsHttp(accessToken, sessionId)
        .then((items) => {
          if (
            sessionRef.current === sessionId &&
            version.current === startVersion
          )
            setQuestion(
              items.find((item) => item.sessionId === sessionId) ?? null,
            );
        })
        .catch((error) =>
          console.error("[question] session recovery failed:", error),
        );
    }
    return () => {
      version.current++;
      submission.current?.abort();
      submission.current = null;
    };
  }, [accessToken, sessionId]);
  const handleEvent = useCallback((event: StreamEvent) => {
    if (
      event.type === "user_question.requested" ||
      event.type === "user_question.resolved" ||
      event.type === "run.completed" ||
      event.type === "run.failed" ||
      event.type === "run.canceled"
    )
      version.current++;
    if (
      event.type === "user_question.requested" &&
      event.request.sessionId === sessionRef.current
    )
      setQuestion(event.request);
    if (event.type === "user_question.resolved")
      setQuestion((current) =>
        current?.questionId === event.resolution.questionId ? null : current,
      );
    if (
      event.type === "run.completed" ||
      event.type === "run.failed" ||
      event.type === "run.canceled"
    )
      setQuestion((current) =>
        current?.runId === event.runId ? null : current,
      );
  }, []);
  const sync = useCallback(
    (pending: unknown, runId: unknown, expectedSession: string) => {
      if (sessionRef.current !== expectedSession) return;
      version.current++;
      if (Array.isArray(pending)) {
        const parsed = pending
          .map((item) => userQuestionRequestSchema.safeParse(item))
          .find(
            (item) => item.success && item.data.sessionId === expectedSession,
          );
        setQuestion(parsed?.success ? parsed.data : null);
      }
      if (typeof runId === "string") {
        const startVersion = version.current;
        void listPendingQuestionsHttp(accessToken, runId)
          .then((items) => {
            if (
              sessionRef.current === expectedSession &&
              version.current === startVersion
            )
              setQuestion(
                items.find((item) => item.sessionId === expectedSession) ??
                  null,
              );
          })
          .catch((error) =>
            console.error("[question] pending recovery failed:", error),
          );
      }
    },
    [accessToken],
  );
  const answer = useCallback(
    async (action: "submit" | "cancel", answers?: UserQuestionAnswerItem[]) => {
      if (!question) throw new Error("问题已结束");
      const payload = {
        runId: question.runId,
        sessionId: question.sessionId,
        questionId: question.questionId,
        action,
        ...(answers ? { answers } : {}),
      };
      const controller = new AbortController();
      submission.current?.abort();
      submission.current = controller;
      const deadline = Date.now() + 10 * 60 * 1000;
      try {
        let status: string | undefined;
        if (ws.connected && ws.answerQuestion) {
          status = await new Promise<string | undefined>((resolve) => {
            const timer = setTimeout(() => resolve(undefined), 5000);
            const sent = ws.answerQuestion?.(payload, (ack) => {
              clearTimeout(timer);
              resolve(
                typeof ack.payload.status === "string"
                  ? ack.payload.status
                  : undefined,
              );
            });
            if (!sent) {
              clearTimeout(timer);
              resolve(undefined);
            }
          });
        }
        while (!status) {
          if (controller.signal.aborted) throw new Error("提问已关闭");
          try {
            status = (await submitQuestionAnswerHttp(accessToken, payload))
              .status;
          } catch (error) {
            if (!(error instanceof TypeError) || Date.now() >= deadline)
              throw error;
            await new Promise<void>((resolve, reject) => {
              const onAbort = () => {
                clearTimeout(timer);
                reject(new Error("提问已关闭"));
              };
              const timer = setTimeout(() => {
                controller.signal.removeEventListener("abort", onAbort);
                resolve();
              }, 2000);
              controller.signal.addEventListener("abort", onAbort, {
                once: true,
              });
              if (controller.signal.aborted) onAbort();
            });
          }
        }
        if (controller.signal.aborted) throw new Error("提问已关闭");
        if (status !== "accepted" && status !== "already_resolved")
          throw new Error(`提交失败：${status}`);
        version.current++;
        setQuestion((current) =>
          current?.questionId === question.questionId ? null : current,
        );
      } finally {
        if (submission.current === controller) submission.current = null;
      }
    },
    [accessToken, question, ws],
  );
  return {
    question: question?.sessionId === sessionId ? question : null,
    sync,
    answer,
    handleEvent,
  };
}
