// Adapted from stablyai/orca (src/main/bots/soul-memory/bot-turn-memory-receipt.ts @ 01a1c30f), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import { botApi } from "@/lib/bot-api";
import type { ToolBlock } from "@zora/shared";
import { useState } from "react";
import { useChatCanvasActions } from "./chat-canvas-actions-context";
import { isToolFailure } from "./utils";

export function NativeChatMemoryPill({
  block,
  accessToken,
}: { block: ToolBlock; accessToken?: string | undefined }) {
  const actions = useChatCanvasActions();
  const [error, setError] = useState("");
  const [soul, setSoul] = useState<string | null>(null);
  const output = block.output ?? {};
  const entryId = typeof output.entryId === "string" ? output.entryId : "";
  const snapshotId =
    typeof output.snapshotId === "string" ? output.snapshotId : "";
  const item = [
    ...(actions?.botMemoryState?.global.items ?? []),
    ...(actions?.botMemoryState?.project?.items ?? []),
  ].find((value) => value.id === entryId);
  const loaded = !!actions?.botMemoryState;
  const undone =
    actions?.botMemoryState?.undoneSnapshotIds.includes(snapshotId);
  async function run(action: () => Promise<unknown>) {
    try {
      await action();
      await actions?.onRefreshBotMemory?.();
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "操作失败");
    }
  }
  const summary =
    typeof output.content === "string"
      ? output.content
      : typeof output.summary === "string"
        ? output.summary
        : typeof output.reason === "string"
          ? output.reason
          : "";
  if (
    block.status !== "completed" ||
    isToolFailure(block) ||
    output.ok === false
  )
    return (
      <div className="text-xs text-muted-foreground">
        {block.status === "running"
          ? block.toolName === "remember_fact"
            ? "正在记住偏好…"
            : block.toolName === "forget_fact"
              ? "正在遗忘记忆…"
              : "正在更新灵魂…"
          : `记忆更新失败${typeof output.error === "string" ? `：${output.error}` : ""}`}
      </div>
    );
  return (
    <div className="rounded-md bg-foreground/5 px-2 py-1 text-xs text-muted-foreground">
      {block.toolName === "remember_fact" ? (
        <>
          {loaded && !item
            ? "已撤回记忆"
            : `已记入${(item?.scope ?? output.scope ?? block.input?.scope) === "project" ? "项目" : "全局"}记忆`}
          ：{item?.content ?? summary}
          {item && accessToken && (
            <>
              <button
                type="button"
                className="ml-2 underline"
                onClick={() =>
                  void run(() =>
                    botApi.deleteMemory(
                      accessToken,
                      item.id,
                      item.scope,
                      item.scope === "project" ? actions?.canvasId : undefined,
                    ),
                  )
                }
              >
                撤回
              </button>
              {actions?.canvasId && (
                <button
                  type="button"
                  className="ml-2 underline"
                  onClick={() =>
                    void run(() =>
                      botApi.moveMemory(
                        accessToken,
                        item.id,
                        item.scope,
                        item.scope === "global" ? "project" : "global",
                        actions.canvasId as string,
                      ),
                    )
                  }
                >
                  迁至{item.scope === "global" ? "项目" : "全局"}
                </button>
              )}
            </>
          )}
        </>
      ) : block.toolName === "update_soul" ? (
        <>
          {undone ? "已撤回灵魂更新" : "已更新灵魂"}：{summary}
          {accessToken && (
            <button
              type="button"
              className="ml-2 underline"
              onClick={() => {
                if (soul !== null) setSoul(null);
                else
                  void run(async () =>
                    setSoul((await botApi.soul(accessToken)).content),
                  );
              }}
            >
              {soul === null ? "查看灵魂" : "收起灵魂"}
            </button>
          )}
          {!undone && snapshotId && accessToken && (
            <button
              type="button"
              className="ml-2 underline"
              onClick={() =>
                void run(async () => {
                  await botApi.restore(accessToken, snapshotId);
                  setSoul(null);
                })
              }
            >
              撤回
            </button>
          )}
        </>
      ) : (
        <>{summary || "已遗忘记忆"}</>
      )}
      {error && <span role="alert"> {error}</span>}
      {soul !== null && <pre className="mt-2 whitespace-pre-wrap">{soul}</pre>}
    </div>
  );
}
