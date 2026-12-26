"use client";
import type { ModelKind } from "@/components/settings/generation-model-groups";
import { subscribeModelDirectoryChanges } from "@/lib/model-directory-sync";
import { useCallback, useEffect, useRef, useState } from "react";

export type LoadStatus = "idle" | "loading" | "error" | "success";

export type DirectoryState<T> = {
  models: T[];
  status: LoadStatus;
  error?: string;
};

const emptyDirectory = <T>(): DirectoryState<T> => ({
  models: [],
  status: "idle",
});

export function useModelDirectory<T extends { id: string }>(
  fetchModels: () => Promise<{ models: T[] }>,
  kind: ModelKind,
) {
  const [directory, setDirectory] = useState<DirectoryState<T>>(emptyDirectory);
  const sequence = useRef(0);
  const load = useCallback(async () => {
    const request = ++sequence.current;
    setDirectory((current) => ({ models: current.models, status: "loading" }));
    try {
      const { models } = await fetchModels();
      if (sequence.current !== request) return;
      setDirectory({ models, status: "success" });
    } catch (error) {
      if (sequence.current !== request) return;
      setDirectory((current) => ({
        ...current,
        status: "error",
        error:
          error instanceof Error
            ? error.message
            : `Failed to load ${kind} models.`,
      }));
    }
  }, [fetchModels, kind]);
  useEffect(() => {
    const unsubscribe = subscribeModelDirectoryChanges(() => {
      if (sequence.current > 0) void load();
    });
    return () => {
      if (sequence.current > 0) sequence.current++;
      unsubscribe();
    };
  }, [load]);
  return { directory, load };
}
