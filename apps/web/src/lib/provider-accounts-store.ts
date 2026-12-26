"use client";

import type { ProviderAccountsOverviewResponse } from "@zora/shared";
import {
  notifyModelDirectoryChanged,
  subscribeModelDirectoryChanges,
} from "./model-directory-sync";
import { fetchProviderAccounts } from "./provider-accounts-api";

export type ProviderAccountsSnapshot = {
  overview: ProviderAccountsOverviewResponse | undefined;
  error: string;
  loading: boolean;
};

type LoadOptions = {
  force?: boolean | undefined;
  statusRefresh?: boolean | undefined;
  notifyDirectory?: boolean | undefined;
};

type TokenEntry = {
  snapshot: ProviderAccountsSnapshot;
  fetchedAt: number;
  revision: number;
  inFlight: Promise<ProviderAccountsOverviewResponse | undefined> | null;
  inFlightForce: boolean;
  inFlightStatusRefresh: boolean;
  listeners: Set<() => void>;
};

const FRESH_TTL_MS = 10_000;
const FOCUS_DEBOUNCE_MS = 3_000;

export const EMPTY_PROVIDER_ACCOUNTS_SNAPSHOT: ProviderAccountsSnapshot =
  Object.freeze({
    overview: undefined,
    error: "",
    loading: false,
  });

const entries = new Map<string, TokenEntry>();
let totalSubscribers = 0;
let lastFocusRefreshAt = 0;
let suppressDirectoryEvent = false;
let detachGlobalListeners: (() => void) | null = null;

function getOrCreateEntry(token: string): TokenEntry {
  let entry = entries.get(token);
  if (!entry) {
    entry = {
      snapshot: EMPTY_PROVIDER_ACCOUNTS_SNAPSHOT,
      fetchedAt: 0,
      revision: 0,
      inFlight: null,
      inFlightForce: false,
      inFlightStatusRefresh: false,
      listeners: new Set(),
    };
    entries.set(token, entry);
  }
  return entry;
}

function emit(entry: TokenEntry) {
  for (const listener of entry.listeners) {
    listener();
  }
}

function broadcastModelDirectoryChanged() {
  suppressDirectoryEvent = true;
  try {
    notifyModelDirectoryChanged();
  } finally {
    suppressDirectoryEvent = false;
  }
}

function attachGlobalListenersIfNeeded() {
  if (typeof window === "undefined" || detachGlobalListeners) return;

  const onWindowActive = () => {
    if (
      typeof document !== "undefined" &&
      document.visibilityState !== "visible"
    ) {
      return;
    }
    const now = Date.now();
    if (now - lastFocusRefreshAt < FOCUS_DEBOUNCE_MS) return;
    lastFocusRefreshAt = now;
    for (const [token, entry] of entries) {
      if (entry.listeners.size > 0) {
        void loadProviderAccounts(token, { statusRefresh: true });
      }
    }
  };

  const unsubscribeDirectory = subscribeModelDirectoryChanges(() => {
    if (suppressDirectoryEvent) return;
    for (const [token, entry] of entries) {
      entry.fetchedAt = 0;
      if (entry.listeners.size > 0) {
        void loadProviderAccounts(token, {
          force: false,
          statusRefresh: false,
        });
      }
    }
  });

  window.addEventListener("focus", onWindowActive);
  document.addEventListener("visibilitychange", onWindowActive);

  detachGlobalListeners = () => {
    window.removeEventListener("focus", onWindowActive);
    document.removeEventListener("visibilitychange", onWindowActive);
    unsubscribeDirectory();
    detachGlobalListeners = null;
  };
}

export function getProviderAccountsSnapshot(
  token: string | undefined,
): ProviderAccountsSnapshot {
  if (!token) return EMPTY_PROVIDER_ACCOUNTS_SNAPSHOT;
  return entries.get(token)?.snapshot ?? EMPTY_PROVIDER_ACCOUNTS_SNAPSHOT;
}

export function subscribeProviderAccounts(
  token: string | undefined,
  listener: () => void,
): () => void {
  if (!token) return () => {};
  const entry = getOrCreateEntry(token);
  entry.listeners.add(listener);
  totalSubscribers++;
  attachGlobalListenersIfNeeded();

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    entry.listeners.delete(listener);
    totalSubscribers = Math.max(0, totalSubscribers - 1);
    if (totalSubscribers === 0) {
      detachGlobalListeners?.();
    }
  };
}

export function setProviderAccountsOverview(
  token: string,
  next:
    | ProviderAccountsOverviewResponse
    | undefined
    | ((
        previous: ProviderAccountsOverviewResponse | undefined,
      ) => ProviderAccountsOverviewResponse | undefined),
  options?: { notify?: boolean | undefined },
) {
  const entry = getOrCreateEntry(token);
  const resolved =
    typeof next === "function" ? next(entry.snapshot.overview) : next;
  entry.revision++;
  entry.fetchedAt = resolved ? Date.now() : 0;
  entry.snapshot = {
    overview: resolved,
    error: "",
    loading: false,
  };
  emit(entry);
  if (options?.notify) {
    broadcastModelDirectoryChanged();
  }
}

export function invalidateProviderAccounts(token?: string) {
  if (token !== undefined) {
    const entry = entries.get(token);
    if (entry) entry.fetchedAt = 0;
    return;
  }
  for (const entry of entries.values()) {
    entry.fetchedAt = 0;
  }
}

export function loadProviderAccounts(
  token: string,
  options: LoadOptions = {},
): Promise<ProviderAccountsOverviewResponse | undefined> {
  const force = Boolean(options.force);
  const statusRefresh = Boolean(options.statusRefresh);
  const entry = getOrCreateEntry(token);

  if (!force && !statusRefresh) {
    if (entry.inFlight) return entry.inFlight;
    if (
      entry.snapshot.overview !== undefined &&
      Date.now() - entry.fetchedAt < FRESH_TTL_MS
    ) {
      return Promise.resolve(entry.snapshot.overview);
    }
  } else if (statusRefresh && !force) {
    if (
      entry.inFlight &&
      (entry.inFlightStatusRefresh || entry.inFlightForce)
    ) {
      return entry.inFlight;
    }
  } else if (force) {
    if (entry.inFlight && entry.inFlightForce) {
      return entry.inFlight;
    }
  }

  const requestRevision = ++entry.revision;
  entry.snapshot = { ...entry.snapshot, loading: true };
  emit(entry);

  const requestPromise = fetchProviderAccounts(token, force, statusRefresh)
    .then((result) => {
      if (requestRevision === entry.revision) {
        entry.fetchedAt = Date.now();
        entry.snapshot = {
          overview: result,
          error: "",
          loading: false,
        };
        emit(entry);
        if (options.notifyDirectory) {
          broadcastModelDirectoryChanged();
        }
      }
      return entry.snapshot.overview;
    })
    .catch((cause) => {
      if (requestRevision === entry.revision) {
        entry.snapshot = {
          ...entry.snapshot,
          error: cause instanceof Error ? cause.message : "无法加载账户。",
          loading: false,
        };
        emit(entry);
      }
      return undefined;
    })
    .finally(() => {
      if (entry.inFlight === requestPromise) {
        entry.inFlight = null;
        entry.inFlightForce = false;
        entry.inFlightStatusRefresh = false;
      }
    });

  entry.inFlight = requestPromise;
  entry.inFlightForce = force;
  entry.inFlightStatusRefresh = statusRefresh;
  return requestPromise;
}

export async function refreshProviderAccounts(
  token: string,
  force = false,
  statusRefresh = false,
) {
  if (!force && !statusRefresh) {
    await entries.get(token)?.inFlight;
    invalidateProviderAccounts(token);
  }
  return loadProviderAccounts(token, {
    force,
    statusRefresh,
    notifyDirectory: true,
  });
}

export function resetProviderAccountsStore() {
  detachGlobalListeners?.();
  entries.clear();
  totalSubscribers = 0;
  lastFocusRefreshAt = 0;
  suppressDirectoryEvent = false;
}
