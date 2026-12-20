import { sanitizeErrorMessage } from "@/lib/error-message";
import { imageActionAdapters } from "@/providers/addons";
import type { ImageActionKind } from "@zora/addon-sdk";
import type { WorkflowActions } from "@zora/shared";
import { useEffect, useState } from "react";
import type { PreparedImageAction, WorkflowCanvasContextValue } from "../types";

type Source = WorkflowActions[keyof WorkflowActions];
type Preparation = {
  key: string;
  result?: PreparedImageAction;
  error?: string;
};

export function usePreparedImageActionSource(
  key: string,
  accessToken: string,
  operation: ImageActionKind | undefined,
  source: Source,
  errorMessage: string,
) {
  const [preparation, setPreparation] = useState<Preparation>();
  const adapter = imageActionAdapters.find(
    ({ sourceType }) => sourceType === source?.type,
  );
  const current = preparation?.key === key ? preparation : undefined;
  useEffect(() => {
    if (!source || !adapter || !operation) {
      if (preparation !== undefined) setPreparation(undefined);
      return;
    }
    if (current) return;
    let active = true;
    void adapter.prepare(accessToken, operation, source).then(
      (result) => {
        if (active) setPreparation({ key, result });
      },
      (error) => {
        if (active)
          setPreparation({
            key,
            error: sanitizeErrorMessage(error, errorMessage),
          });
      },
    );
    return () => {
      active = false;
    };
  }, [
    accessToken,
    adapter,
    current,
    errorMessage,
    key,
    operation,
    preparation,
    source,
  ]);
  return {
    adapter,
    current,
    sourceLoading: Boolean(adapter && !current),
    setPreparation,
  };
}

export function findBoundImageToolModel(
  models: WorkflowCanvasContextValue["imageModels"],
  source: Source,
) {
  if (source?.type === "model")
    return models.find(
      ({ id }) => id === `${source.connectionId}:${source.modelId}`,
    );
}
