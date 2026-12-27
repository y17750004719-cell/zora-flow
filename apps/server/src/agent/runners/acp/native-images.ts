// Adapted from stablyai/orca (MIT), acp-tool-images.ts and antigravity-avatar-conversation-containment.ts, commit acd1a24e.
// Copyright (c) 2026 Lovecast Inc.
import { createHash } from "node:crypto";
import { lstat, mkdir, readdir, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { StreamEvent } from "@zora/shared";
import { readGeneratedImage } from "../../external-generated-image-ingestor.js";
import {
  formatToolCompletedEvent,
  formatToolStartedEvent,
} from "../../tool-stream-events.js";
import type { ExternalAgentRunContext } from "../types.js";

async function directory(path: string) {
  await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "EEXIST") throw error;
  });
  const stat = await lstat(path);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (await realpath(path)) !== path
  )
    throw new Error("Invalid Antigravity session directory.");
}

export async function agySessionDirectory(dataRoot: string, sessionId: string) {
  const root = await realpath(resolve(dataRoot));
  const tmp = join(root, "tmp");
  const sessions = join(tmp, "agy-sessions");
  const slot = join(
    sessions,
    createHash("sha256").update(sessionId).digest("hex"),
  );
  for (const path of [tmp, sessions, slot]) await directory(path);
  if (((await lstat(slot)).mode & 0o077) !== 0)
    throw new Error("Antigravity session directory permissions are too broad.");
  return slot;
}

type Entry = { path: string; conversation: string; fingerprint: string };
async function snapshot(brain: string): Promise<Entry[]> {
  let dirs: string[];
  try {
    const stat = await lstat(brain);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      (await realpath(brain)) !== brain
    )
      throw new Error("Invalid Antigravity brain directory.");
    dirs = await readdir(brain);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const entries: Entry[] = [];
  for (const conversation of dirs.slice(0, 1000)) {
    const dir = join(brain, conversation);
    const stat = await lstat(dir);
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      (await realpath(dir)) !== dir
    )
      continue;
    for (const name of (await readdir(dir)).slice(0, 1000)) {
      if (!/\.(?:png|jpe?g|webp)$/i.test(name)) continue;
      const path = join(dir, name);
      const file = await lstat(path);
      if (!file.isFile() || file.isSymbolicLink()) continue;
      entries.push({
        path,
        conversation,
        fingerprint: `${file.dev}:${file.ino}:${file.size}:${file.mtimeMs}:${file.ctimeMs}`,
      });
    }
  }
  return entries;
}

export async function createAgyNativeImages(options: {
  slot: string;
  runId: string;
  signal: AbortSignal;
  allowed: boolean;
  ingest: NonNullable<
    ExternalAgentRunContext["canvasMcp"]
  >["ingestNativeImage"];
  emit: (event: StreamEvent) => void;
}) {
  const slotIdentity = await lstat(options.slot);
  const verifySlot = async () => {
    const current = await lstat(options.slot);
    if (
      !current.isDirectory() ||
      current.isSymbolicLink() ||
      current.dev !== slotIdentity.dev ||
      current.ino !== slotIdentity.ino ||
      (await realpath(options.slot)) !== options.slot
    )
      throw new Error("Antigravity session directory changed.");
  };
  const brain = join(options.slot, "brain");
  const before = new Map(
    (await snapshot(brain)).map((entry) => [entry.path, entry.fingerprint]),
  );
  const seenPaths = new Set<string>();
  const seenHashes = new Set<string>();
  const pending = new Set<Promise<void>>();
  const calls = new Set<string>();
  const claimedCalls = new Set<string>();
  const callTitles = new Map<string, string>();
  const ignoredCalls = new Set<string>();
  const failedCalls = new Set<string>();
  const completedCalls = new Set<string>();
  const ownedConversations = new Set<string>();
  let detected = false;
  let imageBytes = 0;
  let imageCount = 0;
  let observedText = "";
  let counter = 0;
  const identity = (id: string) => ({
    runId: options.runId,
    toolCallId: id,
    toolName: "generate_image",
    timestamp: new Date().toISOString(),
  });
  const promptFor = (value: unknown) => {
    if (typeof value === "string") return value.trim();
    if (!value || typeof value !== "object") return "";
    const record = value as Record<string, unknown>;
    const prompt = [
      record.revisedPrompt,
      record.prompt,
      record.originalPrompt,
      record.Prompt,
    ].find((candidate) => typeof candidate === "string" && candidate.trim());
    return typeof prompt === "string" ? prompt.trim() : "";
  };
  const schedule = (source: {
    path?: string;
    conversation?: string;
    data?: string;
    title?: string;
  }) => {
    const work = (async () => {
      let id: string | undefined;
      try {
        if (!options.allowed)
          throw new Error(
            "已锁定其他图片模型，Antigravity 原生图片未入库。请使用所选模型重新生成。",
          );
        if (!options.ingest) throw new Error("无法保存 Antigravity 原生图片。");
        if (source.path && seenPaths.has(source.path)) return;
        await verifySlot();
        const image = await readGeneratedImage(
          brain,
          source.conversation ?? "",
          source.path ? { savedPath: source.path } : { result: source.data },
        );
        await verifySlot();
        const hash = createHash("sha256").update(image.buffer).digest("hex");
        if (seenHashes.has(hash)) return;
        if (source.path) seenPaths.add(source.path);
        seenHashes.add(hash);
        const callId = [...calls].find((call) => !claimedCalls.has(call));
        id = callId ? `agy-call-${callId}` : `agy-image-${++counter}`;
        if (callId) claimedCalls.add(callId);
        if (!callId)
          options.emit(
            formatToolStartedEvent(identity(id), {
              model: "antigravity/native-image",
              title: source.title || "生成图片",
            }),
          );
        options.signal.throwIfAborted();
        const output = await options.ingest(
          createHash("sha256")
            .update(`${options.runId}\0${hash}`)
            .digest("hex"),
          image,
          source.title ?? "",
          "antigravity-acp",
        );
        options.signal.throwIfAborted();
        options.emit(
          formatToolCompletedEvent(identity(id), {
            ...output,
            source: "Antigravity CLI",
          }),
        );
        if (output.canvasNodeId)
          options.emit({
            type: "canvas.sync",
            runId: options.runId,
            timestamp: new Date().toISOString(),
          });
        completedCalls.add(id);
      } catch (error) {
        if (!id) {
          const callId = [...calls].find((call) => !claimedCalls.has(call));
          id = callId ? `agy-call-${callId}` : `agy-image-${++counter}`;
          if (callId) claimedCalls.add(callId);
          else
            options.emit(
              formatToolStartedEvent(identity(id), {
                model: "antigravity/native-image",
                title: source.title || "生成图片",
              }),
            );
        }
        options.emit(
          formatToolCompletedEvent(identity(id), {
            error: options.signal.aborted
              ? "图片生成已取消。"
              : error instanceof Error
                ? error.message
                : "Antigravity 图片保存失败。",
          }),
        );
        completedCalls.add(id);
        failedCalls.add(id);
      }
    })();
    pending.add(work);
    void work.finally(() => pending.delete(work));
  };
  return {
    handle(update: unknown) {
      if (!update || typeof update !== "object") return false;
      const u = update as Record<string, unknown>;
      let owns = false;
      const text = [u.rawOutput, u.content]
        .flatMap((value) => {
          if (typeof value === "string") return [value.slice(0, 100000)];
          if (value && typeof value === "object" && !Array.isArray(value)) {
            const candidate = (value as Record<string, unknown>).text;
            return [
              (typeof candidate === "string"
                ? candidate
                : JSON.stringify(value)
              ).slice(0, 100000),
            ];
          }
          if (!Array.isArray(value)) return [];
          return value.slice(0, 32).flatMap((part) => {
            if (!part || typeof part !== "object") return [];
            const nested = (part as Record<string, unknown>).content;
            const candidate =
              nested && typeof nested === "object"
                ? (nested as Record<string, unknown>).text
                : undefined;
            return typeof candidate === "string"
              ? [candidate.slice(0, 100000)]
              : [];
          });
        })
        .join("\n");
      observedText = (observedText + text).slice(-200000);
      for (const match of observedText.matchAll(
        /brain\/([A-Za-z0-9_-]{1,128})\//g,
      ))
        if (match[1]) ownedConversations.add(match[1]);
      if (
        u.sessionUpdate !== "tool_call" &&
        u.sessionUpdate !== "tool_call_update"
      )
        return owns;
      const id = typeof u.toolCallId === "string" ? u.toolCallId : "";
      if (
        typeof u.name === "string" &&
        /^(?:mcp__zora_canvas__|zora_canvas[/:.])/.test(u.name)
      )
        ignoredCalls.add(id);
      if (ignoredCalls.has(id)) return false;
      const descriptor = JSON.stringify([u.name, u.title, u.rawInput]).slice(
        0,
        10000,
      );
      if (calls.has(id) || /image[-_ ]generator/i.test(descriptor)) {
        owns = true;
        if (id && !calls.has(id) && /image[-_ ]generator/i.test(descriptor)) {
          detected = true;
          calls.add(id);
          const title = promptFor(u.rawInput);
          callTitles.set(id, title);
          options.emit(
            formatToolStartedEvent(identity(`agy-call-${id}`), {
              model: "antigravity/native-image",
              title,
            }),
          );
        }
      }
      if (calls.has(id) && u.status === "failed") failedCalls.add(id);
      if (Array.isArray(u.content))
        for (const part of u.content.slice(0, 8)) {
          if (!part || typeof part !== "object") continue;
          const content = (part as Record<string, unknown>).content;
          if (!content || typeof content !== "object") continue;
          const image = content as Record<string, unknown>;
          if (image.type !== "image") continue;
          imageCount++;
          if (typeof image.data === "string")
            imageBytes += Math.ceil((image.data.length * 3) / 4);
          if (
            typeof image.data === "string" &&
            typeof image.mimeType === "string" &&
            /^image\/(png|jpeg|webp)$/.test(image.mimeType) &&
            imageCount <= 8 &&
            imageBytes <= 25 * 1024 * 1024
          ) {
            schedule({
              data: `data:${image.mimeType};base64,${image.data}`,
              title: promptFor(u.rawInput),
            });
          } else {
            const rejectedId = `agy-image-${++counter}`;
            options.emit(
              formatToolStartedEvent(identity(rejectedId), {
                model: "antigravity/native-image",
                title: promptFor(u.rawInput),
              }),
            );
            options.emit(
              formatToolCompletedEvent(identity(rejectedId), {
                error: "图片格式不受支持或超过大小及数量限制。",
              }),
            );
          }
        }
      return owns;
    },
    async settle() {
      try {
        await verifySlot();
        if (detected)
          for (const entry of await snapshot(brain)) {
            if (
              before.get(entry.path) !== entry.fingerprint &&
              ownedConversations.has(entry.conversation)
            )
              schedule({
                path: entry.path,
                conversation: entry.conversation,
                title: callTitles.values().next().value ?? "",
              });
          }
      } finally {
        await Promise.all([...pending]);
        for (const id of calls)
          if (!claimedCalls.has(id) && !completedCalls.has(`agy-call-${id}`))
            options.emit(
              formatToolCompletedEvent(identity(`agy-call-${id}`), {
                ...(options.signal.aborted
                  ? { error: "图片生成已取消。" }
                  : failedCalls.has(id)
                    ? { error: "Antigravity 原生生图失败。" }
                    : { summary: "图片生成结束。" }),
              }),
            );
        calls.clear();
        callTitles.clear();
      }
    },
  };
}
