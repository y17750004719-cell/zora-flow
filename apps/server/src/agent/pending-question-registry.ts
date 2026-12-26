import { randomUUID } from "node:crypto";
import {
  type UserQuestionAnswerItem,
  type UserQuestionRequest,
  type UserQuestionResolution,
  formatUserQuestionSummary,
  userQuestionAnswerItemSchema,
  userQuestionRequestSchema,
} from "@zora/shared";

type Entry = {
  request: UserQuestionRequest;
  userId: string;
  canvasId: string;
  settle: (
    status: UserQuestionResolution["status"],
    answers?: UserQuestionAnswerItem[],
  ) => UserQuestionResolution;
};
type AskInput = {
  userId: string;
  canvasId: string;
  runId: string;
  sessionId: string;
  toolCallId: string;
  source: UserQuestionRequest["source"];
  questions: UserQuestionRequest["questions"];
  signal: AbortSignal;
  timeoutMs?: number;
};
export class PendingQuestionRegistry {
  private readonly pending = new Map<string, Entry>();
  private readonly recent = new Map<
    string,
    { userId: string; sessionId: string; runId: string; expires: number }
  >();
  private disposed = false;

  ask(input: AskInput): {
    request: UserQuestionRequest;
    result: Promise<UserQuestionResolution>;
  } {
    if (this.disposed) throw new Error("Question registry is closed.");
    if (
      [...this.pending.values()].some(
        (entry) => entry.request.sessionId === input.sessionId,
      )
    )
      throw new Error("A question is already pending for this session.");
    const created = Date.now();
    const timeoutMs = input.timeoutMs ?? 600_000;
    const request = userQuestionRequestSchema.parse({
      ...input,
      questionId: randomUUID(),
      createdAt: new Date(created).toISOString(),
      expiresAt: new Date(created + timeoutMs).toISOString(),
    });
    if (
      new Set(request.questions.map((q) => q.id)).size !==
      request.questions.length
    )
      throw new Error("Duplicate question IDs.");
    let finish!: (resolution: UserQuestionResolution) => void;
    const result = new Promise<UserQuestionResolution>((resolve) => {
      finish = resolve;
    });
    let settled: UserQuestionResolution | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const abort = () => settle("canceled");
    const settle: Entry["settle"] = (status, answers = []) => {
      if (settled) return settled;
      if (timer) clearTimeout(timer);
      input.signal.removeEventListener("abort", abort);
      this.pending.delete(request.questionId);
      this.recent.set(request.questionId, {
        userId: input.userId,
        sessionId: input.sessionId,
        runId: input.runId,
        expires: Date.now() + 60_000,
      });
      while (this.recent.size > 128)
        this.recent.delete(this.recent.keys().next().value as string);
      settled = {
        questionId: request.questionId,
        status,
        answers,
        resolvedAt: new Date().toISOString(),
        summary:
          status === "timeout"
            ? "等待用户回复超时，未收到选择。"
            : status === "canceled"
              ? "用户已取消。"
              : formatUserQuestionSummary(request.questions, answers),
      };
      finish(settled);
      return settled;
    };
    this.pending.set(request.questionId, {
      request,
      userId: input.userId,
      canvasId: input.canvasId,
      settle,
    });
    if (input.signal.aborted) settle("canceled");
    else {
      input.signal.addEventListener("abort", abort, { once: true });
      timer = setTimeout(() => settle("timeout"), timeoutMs);
      timer.unref();
    }
    return { request, result };
  }

  resolveAnswer(input: {
    userId: string;
    sessionId: string;
    runId: string;
    questionId: string;
    action: "submit" | "cancel";
    answers?: unknown;
  }): "ok" | "already_resolved" | "not_found" | "forbidden" | "invalid" {
    const entry = this.pending.get(input.questionId);
    if (!entry) {
      const recent = this.recent.get(input.questionId);
      if (!recent || recent.expires <= Date.now()) {
        this.recent.delete(input.questionId);
        return "not_found";
      }
      return recent.userId === input.userId &&
        recent.sessionId === input.sessionId &&
        recent.runId === input.runId
        ? "already_resolved"
        : "forbidden";
    }
    if (
      entry.userId !== input.userId ||
      entry.request.sessionId !== input.sessionId ||
      entry.request.runId !== input.runId
    )
      return "forbidden";
    if (input.action === "cancel") {
      entry.settle("canceled");
      return "ok";
    }
    const parsed = userQuestionAnswerItemSchema
      .array()
      .max(6)
      .safeParse(input.answers ?? []);
    if (!parsed.success) return "invalid";
    const answers = parsed.data.map((a) => ({
      ...a,
      selectedLabels: a.selectedLabels.map((s) => s.trim()).filter(Boolean),
      ...(a.otherText !== undefined ? { otherText: a.otherText.trim() } : {}),
    }));
    if (new Set(answers.map((a) => a.questionId)).size !== answers.length)
      return "invalid";
    for (const answer of answers) {
      const q = entry.request.questions.find(
        (item) => item.id === answer.questionId,
      );
      if (
        !q ||
        (!q.multiSelect &&
          answer.selectedLabels.length + Number(Boolean(answer.otherText)) >
            1) ||
        (!q.allowOther && answer.otherText) ||
        answer.selectedLabels.some(
          (label) => !q.options.some((option) => option.label === label),
        ) ||
        new Set(answer.selectedLabels).size !== answer.selectedLabels.length ||
        (answer.skipped &&
          (answer.selectedLabels.length > 0 || answer.otherText))
      )
        return "invalid";
    }
    if (
      entry.request.questions.some(
        (q) =>
          q.required &&
          !answers.some(
            (a) =>
              a.questionId === q.id &&
              !a.skipped &&
              (a.selectedLabels.length || a.otherText),
          ),
      )
    )
      return "invalid";
    entry.settle("answered", answers);
    return "ok";
  }
  listPendingForSession(userId: string, sessionId: string) {
    return [...this.pending.values()]
      .filter(
        (entry) =>
          entry.userId === userId && entry.request.sessionId === sessionId,
      )
      .map((entry) => entry.request);
  }
  listPendingForRun(userId: string, runId: string) {
    return [...this.pending.values()]
      .filter(
        (entry) => entry.userId === userId && entry.request.runId === runId,
      )
      .map((entry) => entry.request);
  }
  dispose() {
    this.disposed = true;
    for (const entry of this.pending.values()) entry.settle("canceled");
    this.recent.clear();
  }
}
