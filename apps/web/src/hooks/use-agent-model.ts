"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import type { ModelListResponse } from "@zora/shared";
import { useAuth } from "../lib/auth-context";
import {
  legacyStorageKey,
  readMigratedStorageItem,
  removeMigratedStorageItem,
  writeMigratedStorageItem,
} from "../lib/legacy-storage";
import { fetchModels } from "../lib/server-api";

const STORAGE_KEY = "zora:agent-model";
const LEGACY_STORAGE_KEY = legacyStorageKey(STORAGE_KEY);

export type AgentModelSelection = {
  providerId?: string;
  connectionId?: string;
  protocol?: string;
  model: string;
};

type AgentModel = string | null; // null = auto (workspace default)

/** Read a model value restored from browser/session storage. */
export function normalizeAgentModelValue(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw) as Partial<AgentModelSelection> | null;
    if (typeof parsed?.model === "string")
      return toModelId(parsed as AgentModelSelection);
  } catch {
    // Other session callers also pass the model ID directly.
  }
  return raw || null;
}

// Listeners for cross-component reactivity
const listeners = new Set<() => void>();
let selectionVersion = 0;
function emitChange() {
  selectionVersion++;
  for (const listener of listeners) listener();
}

// Cache parsed result -- useSyncExternalStore requires stable references
let cachedRaw: string | null | undefined;
let cachedModel: AgentModel = null;

function getSnapshot(): AgentModel {
  try {
    const raw = readMigratedStorageItem(STORAGE_KEY, LEGACY_STORAGE_KEY);
    if (raw !== cachedRaw) {
      cachedRaw = raw;
      if (!raw) {
        cachedModel = null;
      } else {
        cachedModel = normalizeAgentModelValue(raw);
      }
    }
    return cachedModel;
  } catch {
    return null;
  }
}

function getServerSnapshot(): AgentModel {
  return null;
}

function subscribe(callback: () => void): () => void {
  listeners.add(callback);
  return () => listeners.delete(callback);
}

export function useAgentModel() {
  const { session } = useAuth();
  const model = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const setModel = useCallback((next: AgentModel | AgentModelSelection) => {
    if (next) {
      const selection =
        typeof next === "string" ? selectionFromModelId(next) : next;
      writeMigratedStorageItem(
        STORAGE_KEY,
        LEGACY_STORAGE_KEY,
        JSON.stringify(selection),
      );
    } else {
      removeMigratedStorageItem(STORAGE_KEY, LEGACY_STORAGE_KEY);
    }
    emitChange();
  }, []);

  const [models, setModels] = useState<ModelListResponse["models"]>([]);
  const [catalogStatus, setCatalogStatus] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [defaultModel, setDefaultModel] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  useEffect(() => {
    void reloadToken;
    let active = true;
    fetchModels(session?.access_token)
      .then((data) => {
        const { models } = data;
        if (!active || !Array.isArray(models)) return;
        setModels(models);
        setDefaultModel(data.defaultModel ?? null);
        setCatalogStatus("ready");
        // Keep an unavailable preference intact so the user can retry or choose another route.
      })
      .catch(() => {
        if (active) setCatalogStatus("error");
      });
    return () => {
      active = false;
    };
  }, [reloadToken, session?.access_token]);

  const validateModel = useCallback(
    (value: AgentModel) => modelInCatalog(value, models),
    [models],
  );
  const activeModel = validateModel(model);

  return {
    model,
    activeModel,
    models,
    setModel,
    validateModel,
    catalogStatus,
    defaultModel,
    defaultModelUnavailable: catalogStatus === "ready" && !defaultModel,
    retryCatalog: useCallback(() => {
      setCatalogStatus("loading");
      setReloadToken((value) => value + 1);
    }, []),
  };
}

function modelInCatalog(
  value: AgentModel,
  models: ModelListResponse["models"],
) {
  if (!value) return null;
  if (models.some(({ id }) => id === value)) return value;
  if (value.includes(":")) return null;
  const matches = models.filter((entry) => entry.model === value);
  return matches.length === 1 ? (matches[0]?.id ?? null) : null;
}

function selectionFromModelId(model: string): AgentModelSelection {
  const colonIndex = model.indexOf(":");
  if (colonIndex <= 0) return { model };
  const route = model.slice(0, colonIndex);
  const slashIndex = route.indexOf("/");
  if (slashIndex <= 0) return { model };
  const providerId = route.slice(0, slashIndex);
  const connectionId = route.slice(slashIndex + 1);
  const protocol =
    connectionId === "chat-responses"
      ? "responses"
      : connectionId.includes("gemini")
        ? "gemini"
        : connectionId;
  return {
    model: model.slice(colonIndex + 1),
    providerId,
    connectionId,
    protocol,
  };
}

function toModelId(selection: AgentModelSelection): string {
  if (selection.providerId && selection.connectionId) {
    // Keep the server's legacy routes while preserving distinct custom connections.
    const route =
      selection.connectionId === "chat-responses" ||
      selection.connectionId === "chat-gemini"
        ? (selection.protocol ?? selection.connectionId)
        : selection.connectionId;
    return `${selection.providerId}/${route}:${selection.model}`;
  }
  return selection.model;
}
