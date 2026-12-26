"use client";

import {
  type AgentCenterOverview,
  fetchAgentCenter,
} from "@/lib/agent-center-api";
import { useCallback, useEffect, useRef, useState } from "react";

export function useAgentCenter(token: string) {
  const [overview, setOverview] = useState<AgentCenterOverview>();
  const [error, setError] = useState("");
  const revision = useRef(0);
  const refresh = useCallback(
    async (force = false) => {
      const current = ++revision.current;
      try {
        const result = await fetchAgentCenter(token, force);
        if (current === revision.current) {
          setOverview(result);
          setError("");
        }
      } catch (cause) {
        if (current === revision.current)
          setError(cause instanceof Error ? cause.message : "无法加载智能体。");
      }
    },
    [token],
  );
  useEffect(() => {
    setOverview(undefined);
    setError("");
    void refresh();
    let lastRefresh = 0;
    const onFocus = () => {
      if (
        document.visibilityState !== "visible" ||
        Date.now() - lastRefresh < 3000
      )
        return;
      lastRefresh = Date.now();
      void refresh(true);
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      revision.current++;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [refresh]);
  return { overview, setOverview, error, refresh };
}
