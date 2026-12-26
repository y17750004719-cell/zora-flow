"use client";

import {
  EMPTY_PROVIDER_ACCOUNTS_SNAPSHOT,
  getProviderAccountsSnapshot,
  loadProviderAccounts,
  refreshProviderAccounts,
  setProviderAccountsOverview,
  subscribeProviderAccounts,
} from "@/lib/provider-accounts-store";
import type { ProviderAccountsOverviewResponse } from "@zora/shared";
import { useCallback, useEffect, useSyncExternalStore } from "react";

export function useProviderAccounts(token: string) {
  const subscribe = useCallback(
    (listener: () => void) => subscribeProviderAccounts(token, listener),
    [token],
  );
  const getSnapshot = useCallback(
    () => getProviderAccountsSnapshot(token),
    [token],
  );
  const snapshot = useSyncExternalStore(
    subscribe,
    getSnapshot,
    () => EMPTY_PROVIDER_ACCOUNTS_SNAPSHOT,
  );

  useEffect(() => {
    if (!token) return;
    void loadProviderAccounts(token);
  }, [token]);

  const setOverview = useCallback(
    (
      next:
        | ProviderAccountsOverviewResponse
        | undefined
        | ((
            previous: ProviderAccountsOverviewResponse | undefined,
          ) => ProviderAccountsOverviewResponse | undefined),
    ) => {
      if (!token) return;
      setProviderAccountsOverview(token, next);
    },
    [token],
  );

  const refresh = useCallback(
    async (force = false, statusRefresh = false) => {
      if (!token) return;
      await refreshProviderAccounts(token, force, statusRefresh);
    },
    [token],
  );

  return {
    overview: snapshot.overview,
    setOverview,
    error: snapshot.error,
    loading: snapshot.loading,
    refresh,
  };
}
