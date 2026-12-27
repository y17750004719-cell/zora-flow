// Adapted from stablyai/orca (src/renderer/src/components/bots/settings-view/BotSettingsView.tsx @ 01a1c30f), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import {
  type BotMemoryState,
  type BotProfileResponse,
  type BotSoul,
  botApi,
} from "@/lib/bot-api";
import { subscribeBotProfileChanges } from "@/lib/bot-profile-sync";
import type { BotHistorySnapshotMeta } from "@zora/shared";
import { useCallback, useEffect, useRef, useState } from "react";

export function useBotWorkspace(token: string, canvasId?: string) {
  const [profile, setProfile] = useState<BotProfileResponse | null>(null);
  const [soul, setSoul] = useState<BotSoul | null>(null);
  const [memory, setMemory] = useState<BotMemoryState | null>(null);
  const [history, setHistory] = useState<BotHistorySnapshotMeta[]>([]);
  const [error, setError] = useState<string | null>(null);
  const reads = useRef(0);
  const currentScope = useRef({ token, canvasId });
  currentScope.current = { token, canvasId };
  const refresh = useCallback(async () => {
    if (
      currentScope.current.token !== token ||
      currentScope.current.canvasId !== canvasId
    )
      return;
    const revision = ++reads.current;
    try {
      const [nextProfile, nextSoul, nextMemory, nextHistory] =
        await Promise.all([
          botApi.profile(token),
          botApi.soul(token),
          botApi.memory(token, canvasId),
          botApi.history(token),
        ]);
      if (
        revision !== reads.current ||
        currentScope.current.token !== token ||
        currentScope.current.canvasId !== canvasId
      )
        return;
      setProfile(nextProfile);
      setSoul(nextSoul);
      setMemory(nextMemory);
      setHistory(nextHistory.snapshots);
      setError(null);
    } catch (err) {
      if (
        revision === reads.current &&
        currentScope.current.token === token &&
        currentScope.current.canvasId === canvasId
      )
        setError(err instanceof Error ? err.message : "读取助手数据失败");
    }
  }, [token, canvasId]);
  useEffect(() => {
    setMemory(null);
    void refresh();
    return () => {
      reads.current++;
    };
  }, [refresh]);
  useEffect(
    () =>
      subscribeBotProfileChanges(() => {
        void refresh();
      }),
    [refresh],
  );
  return { profile, soul, memory, history, error, refresh };
}
