"use client";

import type { ContextStatus } from "@zora/shared";
import { useEffect, useMemo, useState } from "react";
import { useAuth } from "../lib/auth-context";
import { fetchModels } from "../lib/server-api";
import type { Message } from "./use-chat-sessions";

export function latestContextStatus(
  messages: Message[],
  route: string | null,
): ContextStatus | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const blocks = messages[i]?.contentBlocks ?? [];
    for (let j = blocks.length - 1; j >= 0; j--) {
      const block = blocks[j];
      if (block?.type === "context_status") {
        // A selected model switch invalidates the old route's measurement and denominator together.
        return route && block.status.route !== route ? undefined : block.status;
      }
    }
  }
  return undefined;
}

export function useContextStatus(messages: Message[], route: string | null) {
  const { session } = useAuth();
  const [defaultModel, setDefaultModel] = useState<string>();
  useEffect(() => {
    if (route) return;
    let active = true;
    void fetchModels(session?.access_token)
      .then((data) => {
        if (active) setDefaultModel(data.defaultModel);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [route, session?.access_token]);
  const effectiveRoute = route ?? defaultModel;
  return useMemo(
    () =>
      effectiveRoute
        ? latestContextStatus(messages, effectiveRoute)
        : undefined,
    [messages, effectiveRoute],
  );
}
