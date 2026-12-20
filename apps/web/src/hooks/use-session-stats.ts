"use client";

import type { SessionStats, StreamEvent } from "@zora/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchSessionStats } from "../lib/server-api";

export function useSessionStats(
  sessionId: string | null,
  accessToken: string,
  connected = true,
) {
  const [stats, setStats] = useState<SessionStats>();
  const version = useRef(0);
  const previous = useRef<{
    sessionId: string | null;
    accessToken: string;
    connected: boolean;
  }>(undefined);

  useEffect(() => {
    const disconnected =
      previous.current?.connected &&
      !connected &&
      previous.current.sessionId === sessionId &&
      previous.current.accessToken === accessToken;
    previous.current = { sessionId, accessToken, connected };
    if (!sessionId || disconnected) return;
    const requestVersion = ++version.current;
    let active = true;
    void fetchSessionStats(accessToken, sessionId)
      .then((result) => {
        if (
          active &&
          requestVersion === version.current &&
          result.usage.sessionId === sessionId &&
          result.performance.sessionId === sessionId
        )
          setStats(result);
      })
      // Keep the last snapshot if a reconnect refresh fails.
      .catch(() => undefined);
    return () => {
      active = false;
      version.current++;
    };
  }, [accessToken, sessionId, connected]);

  const applyEvent = useCallback(
    (event: StreamEvent, targetSessionId: string) => {
      if (
        targetSessionId === sessionId &&
        event.type === "run.completed" &&
        event.sessionStats
      ) {
        const incoming = event.sessionStats;
        if (
          incoming.usage.sessionId !== sessionId ||
          incoming.performance.sessionId !== sessionId
        )
          return;
        version.current++;
        setStats((previous) =>
          previous &&
          previous.usage.sessionId === incoming.usage.sessionId &&
          Date.parse(previous.usage.updatedAt) >
            Date.parse(incoming.usage.updatedAt)
            ? previous
            : incoming,
        );
      }
    },
    [sessionId],
  );

  return {
    stats: stats?.usage.sessionId === sessionId ? stats : undefined,
    applyEvent,
  };
}
