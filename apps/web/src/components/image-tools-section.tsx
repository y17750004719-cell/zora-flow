"use client";

import { SettingsCard } from "@/components/settings/settings-primitives";
import { Button } from "@/components/ui/button";
import { ImageActionSettings } from "@/components/workflow/nodes/image-action-settings";
import { actionLabels } from "@/components/workflow/utils/image-action";
import { sanitizeErrorMessage } from "@/lib/error-message";
import { subscribeModelDirectoryChanges } from "@/lib/model-directory-sync";
import { saveGlobalImageAction } from "@/lib/save-image-action";
import {
  type ImageModelInfo,
  fetchImageModels,
  fetchWorkspaceSettings,
  imageActionsChannel,
} from "@/lib/server-api";
import { Tabs } from "@base-ui/react/tabs";
import type { WorkflowActionSource, WorkflowActions } from "@zora/shared";
import { useEffect, useRef, useState } from "react";

const actions = [
  "cutout",
  "erase",
  "repaint",
  "expand",
  "upscale",
  "decompose",
] as const;
type Action = (typeof actions)[number];

export function ImageToolsSection({
  token,
  action,
}: { token: string; action: string | null }) {
  const [saved, setSaved] = useState<WorkflowActions>();
  const [models, setModels] = useState<ImageModelInfo[]>();
  const [settingsError, setSettingsError] = useState("");
  const [modelsError, setModelsError] = useState("");
  const [loadVersion, setLoadVersion] = useState(0);
  const error = settingsError || modelsError;
  const settingsSequence = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: loadVersion retries both reads.
  useEffect(() => {
    let modelsSequence = 0;
    const refreshModels = () => {
      const request = ++modelsSequence;
      void fetchImageModels(true)
        .then(({ models }) => {
          if (modelsSequence !== request) return;
          setModels(models);
          setModelsError("");
        })
        .catch((error) => {
          if (modelsSequence === request)
            setModelsError(
              sanitizeErrorMessage(error, "无法加载工具来源，请重试。"),
            );
        });
    };
    const refreshSettings = () => {
      const request = ++settingsSequence.current;
      void fetchWorkspaceSettings(token)
        .then(({ settings }) => {
          if (settingsSequence.current !== request) return;
          setSaved(settings.imageActions ?? {});
          setSettingsError("");
        })
        .catch((error) => {
          if (settingsSequence.current === request)
            setSettingsError(
              sanitizeErrorMessage(error, "无法加载工具来源，请重试。"),
            );
        });
    };
    const refreshAll = () => {
      refreshSettings();
      refreshModels();
    };
    refreshAll();
    const channel =
      typeof BroadcastChannel === "undefined"
        ? undefined
        : new BroadcastChannel(imageActionsChannel);
    channel?.addEventListener("message", refreshAll);
    const unsubscribe = subscribeModelDirectoryChanges(refreshModels);
    window.addEventListener("focus", refreshAll);
    return () => {
      modelsSequence++;
      settingsSequence.current++;
      unsubscribe();
      channel?.close();
      window.removeEventListener("focus", refreshAll);
    };
  }, [token, loadVersion]);

  async function save(
    action: Action,
    source: WorkflowActionSource | undefined,
  ) {
    const updated = await saveGlobalImageAction(token, action, source);
    settingsSequence.current++;
    setSaved(updated);
    setSettingsError("");
  }

  const initialAction = actions.find((value) => value === action) ?? "cutout";
  return (
    <section className="grid min-w-0 gap-4">
      {error && (
        <div className="flex items-center gap-2 text-sm">
          <p role="alert" className="text-muted-foreground">
            {error}
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => setLoadVersion((value) => value + 1)}
          >
            重试
          </Button>
        </div>
      )}
      {!error && (!saved || !models) && <output>正在加载…</output>}
      {saved && models && (
        <Tabs.Root
          key={initialAction}
          defaultValue={initialAction}
          className="grid min-w-0 gap-4"
        >
          <Tabs.List
            aria-label="选择要配置的工具"
            className="flex gap-1 overflow-x-auto no-scrollbar rounded-lg border border-border/70 bg-sidebar p-1"
          >
            {actions.map((action) => (
              <Tabs.Tab
                value={action}
                key={action}
                className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-3 py-1.5 font-medium text-muted-foreground data-active:bg-background data-active:text-foreground data-active:shadow-sm focus-visible:outline-2 focus-visible:outline-ring"
              >
                {actionLabels[action]}
                {saved[action] && (
                  <span
                    aria-label="已配置"
                    className="size-1.5 rounded-full bg-emerald-500"
                  />
                )}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          {actions.map((action) => (
            <Tabs.Panel key={action} value={action} keepMounted>
              <SettingsCard className="p-5">
                <ImageActionSettings
                  action={action}
                  token={token}
                  saved={saved[action]}
                  imageModels={models}
                  onSave={(source) => save(action, source)}
                />
              </SettingsCard>
            </Tabs.Panel>
          ))}
        </Tabs.Root>
      )}
    </section>
  );
}
