"use client";

import { subscribeModelDirectoryChanges } from "@/lib/model-directory-sync";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  readMigratedStorageItem,
  writeMigratedStorageItem,
} from "../lib/legacy-storage";

type Preference<
  P,
  Mode extends "auto" | "agent-native" | "manual" =
    | "auto"
    | "agent-native"
    | "manual",
> = {
  mode: Mode;
  models: string[];
  params?: P | undefined;
};

export function createMediaPreferenceStore<
  P,
  Mode extends "auto" | "agent-native" | "manual",
>(
  key: string,
  parse: (raw: string | null) => Preference<P, Mode> | undefined,
  legacyKey?: string,
) {
  const fallback: Preference<P, Mode> = { mode: "auto" as Mode, models: [] };
  const listeners = new Set<() => void>();
  let cachedRaw: string | null = null;
  let cached = fallback;
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const subscribe = (listener: () => void) => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === key || event.key === legacyKey || event.key === null)
        listener();
    };
    listeners.add(listener);
    window.addEventListener("storage", onStorage);
    return () => {
      listeners.delete(listener);
      window.removeEventListener("storage", onStorage);
    };
  };
  return {
    subscribe,
    getSnapshot() {
      try {
        const raw = legacyKey
          ? readMigratedStorageItem(key, legacyKey)
          : localStorage.getItem(key);
        if (raw !== cachedRaw) {
          cachedRaw = raw;
          cached = parse(raw) ?? fallback;
        }
      } catch {
        /* The browser can disable storage. */
      }
      return cached;
    },
    getServerSnapshot: () => fallback,
    save(value: Preference<P, Mode>) {
      const raw = JSON.stringify({ ...value, params: value.params ?? {} });
      try {
        if (legacyKey) writeMigratedStorageItem(key, legacyKey, raw);
        else localStorage.setItem(key, raw);
      } catch {
        /* Keep this page usable in private contexts. */
      }
      cachedRaw = raw;
      cached = parse(raw) ?? fallback;
      notify();
    },
  };
}

export function useMediaPreference<
  P extends object,
  M extends { id: string },
  Mode extends "auto" | "agent-native" | "manual",
>(
  store: ReturnType<typeof createMediaPreferenceStore<P, Mode>>,
  fetchCatalog: () => Promise<{ models: M[] }>,
  sanitize: (params: P, model: M) => P,
  open: boolean,
  loadCatalog: boolean,
) {
  const preference = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getServerSnapshot,
  );
  const shouldLoad =
    loadCatalog &&
    (open ||
      preference.mode === "manual" ||
      preference.mode === "agent-native");
  const [catalog, setCatalog] = useState<{
    models: M[];
    status: "loading" | "ready" | "error";
  }>({ models: [], status: "loading" });
  const [revision, setRevision] = useState(0);
  const retryCatalog = useCallback(() => {
    setCatalog((state) => ({ ...state, status: "loading" }));
    setRevision((value) => value + 1);
  }, []);
  useEffect(() => {
    if (!shouldLoad) return;
    return subscribeModelDirectoryChanges(retryCatalog);
  }, [shouldLoad, retryCatalog]);
  useEffect(() => {
    if (!shouldLoad) return;
    void revision;
    let active = true;
    setCatalog((state) => ({ ...state, status: "loading" }));
    fetchCatalog()
      .then(({ models }) => {
        if (!Array.isArray(models)) throw new Error("Invalid model catalog");
        if (active) setCatalog({ models, status: "ready" });
      })
      .catch(() => {
        if (active) setCatalog((state) => ({ ...state, status: "error" }));
      });
    return () => {
      active = false;
    };
  }, [shouldLoad, fetchCatalog, revision]);
  const selectedModel = catalog.models.find(
    ({ id }) => id === preference.models[0],
  );
  const validatePreference = useCallback(
    (value?: Preference<P, Mode>) => {
      if (value?.mode === "agent-native") return value;
      if (value?.mode !== "manual") return;
      const model = catalog.models.find(({ id }) => id === value.models[0]);
      if (!model) return;
      return value.params
        ? { ...value, params: sanitize(value.params, model) }
        : value;
    },
    [catalog.models, sanitize],
  );
  const unavailable =
    preference.mode === "manual" &&
    catalog.status === "ready" &&
    !selectedModel;
  return {
    preference,
    selectedModel,
    models: catalog.models,
    catalogStatus: shouldLoad ? catalog.status : ("ready" as const),
    retryCatalog,
    unavailable,
    validatePreference,
    activePreference:
      preference.mode === "manual"
        ? (validatePreference(preference) ?? preference)
        : preference.mode === "agent-native"
          ? preference
          : undefined,
    setMode(mode: Mode) {
      const model =
        selectedModel ??
        (!preference.models.length ? catalog.models[0] : undefined);
      if (mode === "manual" && !model && !preference.models.length) return;
      store.save({
        ...preference,
        mode,
        models:
          mode === "manual" && !preference.models.length && model
            ? [model.id]
            : preference.models,
      });
    },
    selectModel(id: string) {
      const next = catalog.models.find((model) => model.id === id);
      if (!next || preference.mode !== "manual") return;
      const current = store.getSnapshot();
      if (current.mode !== "manual") return;
      const saved = current.params ?? ({} as P);
      store.save({
        mode: "manual" as Mode,
        models: [id],
        params: sanitize(saved, next),
      });
    },
    selectModelFromPicker(id: string) {
      const next = catalog.models.find((model) => model.id === id);
      if (!next) return;
      const current = store.getSnapshot();
      store.save({
        mode: "manual" as Mode,
        models: [id],
        params: sanitize(current.params ?? ({} as P), next),
      });
    },
    updateParams(patch: Partial<P>) {
      if (preference.mode !== "manual" || !selectedModel) return;
      const current = store.getSnapshot();
      if (current.mode !== "manual" || current.models[0] !== selectedModel.id)
        return;
      store.save({
        ...current,
        params: sanitize({ ...current.params, ...patch } as P, selectedModel),
      });
    },
    resetParams() {
      const current = store.getSnapshot();
      if (current.mode !== "manual") return;
      store.save({ ...current, params: {} as P });
    },
  };
}
