"use client";

import { parseStoredImagePreference } from "@zora/shared";
import { useCallback, useMemo } from "react";
import { legacyStorageKey } from "../lib/legacy-storage";
import { sanitizeImagePreferenceForModel } from "../lib/media-preference-sanitize";
import { fetchImageModels } from "../lib/server-api";
import {
  createMediaPreferenceStore,
  useMediaPreference,
} from "./use-media-preference";

const store = createMediaPreferenceStore(
  "zora:image-model-preference",
  parseStoredImagePreference,
  legacyStorageKey("zora:image-model-preference"),
);
export function useImageModelPreference(
  open = false,
  loadCatalog = true,
  nativeAvailable = true,
) {
  const state = useMediaPreference(
    store,
    fetchImageModels,
    sanitizeImagePreferenceForModel,
    open,
    loadCatalog,
  );
  const resolve = useCallback(
    (value: typeof state.preference) => {
      if (value.mode !== "agent-native" || nativeAvailable) return value;
      const first = state.models[0];
      return first
        ? { mode: "manual" as const, models: [first.id] }
        : { mode: "auto" as const, models: [] };
    },
    [nativeAvailable, state.models],
  );
  const preference = useMemo(
    () => resolve(state.preference),
    [resolve, state.preference],
  );
  const validatePreference = useCallback(
    (value?: typeof state.preference) => {
      if (!value) return undefined;
      const resolved = resolve(value);
      return resolved.mode === "auto"
        ? undefined
        : state.validatePreference(resolved);
    },
    [resolve, state.validatePreference],
  );
  return {
    ...state,
    rawPreference: state.preference,
    preference,
    selectedModel: state.models.find(
      (model) => model.id === preference.models[0],
    ),
    validatePreference,
    updateParams(patch: Parameters<typeof state.updateParams>[0]) {
      if (
        state.preference.mode === "agent-native" &&
        preference.mode === "manual"
      ) {
        const model = state.models.find(
          (entry) => entry.id === preference.models[0],
        );
        if (model)
          store.save({
            ...preference,
            params: sanitizeImagePreferenceForModel(patch, model),
          });
      } else state.updateParams(patch);
    },
    activeImageGenerationPreference:
      preference.mode === "auto"
        ? undefined
        : (validatePreference(preference) ?? preference),
  };
}
