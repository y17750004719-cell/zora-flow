"use client";

import { parseStoredImagePreference } from "@zora/shared";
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
export function useImageModelPreference(open = false, loadCatalog = true) {
  const state = useMediaPreference(
    store,
    fetchImageModels,
    sanitizeImagePreferenceForModel,
    open,
    loadCatalog,
  );
  return { ...state, activeImageGenerationPreference: state.activePreference };
}
