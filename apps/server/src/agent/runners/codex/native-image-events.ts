// Adapted from stablyai/orca (MIT), codex-image-item-translation.ts and codex-unfinished-item-body.ts, commit 8fd66e8.
// Copyright (c) 2026 Lovecast Inc.
import { createHash } from "node:crypto";
import type { StreamEvent } from "@zora/shared";
import { readExternalGeneratedImage } from "../../external-generated-image-ingestor.js";
import {
  formatToolCompletedEvent,
  formatToolStartedEvent,
} from "../../tool-stream-events.js";

export function createNativeImageEvents(options: {
  runId: string;
  home: string;
  threadId: () => string | undefined;
  signal: AbortSignal;
  enabled?: boolean | undefined;
  ingest?:
    | ((
        id: string,
        image: Awaited<ReturnType<typeof readExternalGeneratedImage>>,
        prompt: string,
      ) => Promise<Record<string, unknown>>)
    | undefined;
  emit: (event: StreamEvent) => void;
}) {
  const active = new Set<string>();
  const seen = new Set<string>();
  const pending = new Set<Promise<void>>();
  const identity = (id: string) => ({
    runId: options.runId,
    toolCallId: id,
    toolName: "generate_image",
    timestamp: new Date().toISOString(),
  });
  const finish = (id: string, output: Record<string, unknown>) => {
    if (!active.delete(id)) return;
    options.emit(formatToolCompletedEvent(identity(id), output));
  };
  return {
    handle(method: string, params: unknown) {
      if (method !== "item/started" && method !== "item/completed")
        return false;
      const item = (params as { item?: Record<string, unknown> } | null)?.item;
      if (item?.type !== "imageGeneration" || typeof item.id !== "string")
        return false;
      const id = item.id;
      if (seen.has(id)) return true;
      if (!active.has(id)) {
        active.add(id);
        const prompt =
          typeof item.revisedPrompt === "string"
            ? item.revisedPrompt
            : typeof item.prompt === "string"
              ? item.prompt
              : typeof item.originalPrompt === "string"
                ? item.originalPrompt
                : "";
        const title =
          prompt.replace(/\s+/g, " ").trim().slice(0, 40) || "生成图片";
        options.emit(
          formatToolStartedEvent(identity(id), {
            prompt,
            title,
            model: "codex/native-image",
          }),
        );
      }
      if (method === "item/started") return true;
      seen.add(id);
      const work = (async () => {
        try {
          if (options.enabled === false)
            throw new Error("Native image generation is disabled.");
          if (item.failure || item.error || item.status === "failed") {
            const failure = item.failure as { type?: string } | undefined;
            throw new Error(
              failure?.type === "usageLimitExceeded"
                ? "Codex 原生生图额度已用尽。"
                : "Codex 原生生图失败。",
            );
          }
          const threadId = options.threadId();
          if (!threadId || !options.ingest)
            throw new Error("无法保存 Codex 原生图片。");
          const image = await readExternalGeneratedImage(
            options.home,
            threadId,
            {
              savedPath:
                typeof item.savedPath === "string"
                  ? item.savedPath
                  : typeof item.saved_path === "string"
                    ? item.saved_path
                    : undefined,
              result: typeof item.result === "string" ? item.result : undefined,
            },
          );
          options.signal.throwIfAborted();
          const externalId = createHash("sha256")
            .update(`${threadId}\0${id}`)
            .digest("hex");
          const output = await options.ingest(
            externalId,
            image,
            typeof item.revisedPrompt === "string" ? item.revisedPrompt : "",
          );
          options.signal.throwIfAborted();
          finish(id, {
            ...output,
            revisedPrompt: item.revisedPrompt,
            source: "Codex CLI",
          });
          if (output.canvasNodeId || output.assetId || output.imageUrl)
            options.emit({
              type: "canvas.sync",
              runId: options.runId,
              timestamp: new Date().toISOString(),
            });
        } catch (error) {
          const failure = item.failure as
            | { type?: string; limitId?: string; resetsAt?: number | null }
            | undefined;
          finish(id, {
            error: options.signal.aborted
              ? "图片生成已取消。"
              : failure?.type === "usageLimitExceeded"
                ? `Codex 原生生图额度已用尽（${failure.limitId ?? "未知额度"}${failure.resetsAt ? `，重置时间：${new Date(failure.resetsAt * 1000).toISOString()}` : ""}）。`
                : error instanceof Error
                  ? error.message
                  : "Codex 原生生图或保存失败。",
            source: "Codex CLI",
            revisedPrompt: item.revisedPrompt,
          });
        }
      })();
      pending.add(work);
      void work.finally(() => pending.delete(work));
      return true;
    },
    async settle(message: string) {
      await Promise.all([...pending]);
      for (const id of active) finish(id, { error: message });
    },
    cancel() {
      for (const id of active) finish(id, { error: "图片生成已取消。" });
    },
  };
}
