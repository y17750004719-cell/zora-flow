import {
  legacyStorageKey,
  readMigratedStorageItem,
  writeMigratedStorageItem,
} from "@/lib/legacy-storage";
import {
  type ImageUpscaleResolution,
  upscaleResolutionSchema,
} from "@zora/shared";
import { useCallback, useEffect, useState } from "react";

const storageKey = "zora:image-upscale-resolution:v1";
const eventName = "zora:image-upscale-resolution";
const legacyKey = legacyStorageKey(storageKey);

function readResolution(): ImageUpscaleResolution | undefined {
  try {
    const value = readMigratedStorageItem(storageKey, legacyKey);
    return upscaleResolutionSchema.safeParse(value).data;
  } catch {
    return undefined;
  }
}

export function useLastUpscaleResolution() {
  const [lastResolution, setLastResolution] = useState(readResolution);
  useEffect(() => {
    const sync = (event: Event) => {
      if (event instanceof StorageEvent) {
        if (event.key !== storageKey) return;
        setLastResolution(
          upscaleResolutionSchema.safeParse(event.newValue).data,
        );
      } else {
        const value = (event as CustomEvent<unknown>).detail;
        setLastResolution(upscaleResolutionSchema.safeParse(value).data);
      }
    };
    window.addEventListener("storage", sync);
    window.addEventListener(eventName, sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener(eventName, sync);
    };
  }, []);
  const saveLastResolution = useCallback(
    (resolution: ImageUpscaleResolution) => {
      setLastResolution(resolution);
      try {
        writeMigratedStorageItem(storageKey, legacyKey, resolution);
      } catch {
        // Storage can be unavailable in private browsing contexts.
      }
      window.dispatchEvent(new CustomEvent(eventName, { detail: resolution }));
    },
    [],
  );
  return { lastResolution, saveLastResolution };
}
