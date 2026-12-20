"use client";

import { useComposerBoundary } from "@/components/canvas/composer-boundary";
import { GenerateButton } from "@/components/canvas/generator-composer";
import { imageGeneratorDropdownClass } from "@/components/canvas/image-generator-controls";
import { ModelSelect } from "@/components/ui/motif/model-select";
import type { MjParams } from "@zora/shared";
import { MIDJOURNEY_MODEL_ID, isMidjourneyModelId } from "@zora/shared";
import { Sparkles } from "lucide-react";
import type { ImageReference } from "../types";
import { MidjourneyImageSettingsPopover } from "./midjourney-image-settings-popover";

export function MidjourneyGeneratorControls({
  model,
  groups,
  params,
  connections,
  prompt,
  incomingReferences,
  loading,
  disabled,
  changeModel,
  changeParams,
  onGenerate,
  onEdit,
  onSettings,
}: {
  model: string;
  groups: Parameters<typeof ModelSelect>[0]["groups"];
  params: MjParams;
  connections: { connectionId: string; displayName: string }[];
  prompt: string;
  incomingReferences: readonly ImageReference[];
  loading: boolean;
  disabled: boolean;
  changeModel(model: string): void;
  changeParams(patch: Partial<MjParams>): void;
  onGenerate(): void;
  onEdit?: () => void;
  onSettings?(): void;
}) {
  const boundary = useComposerBoundary();
  const modelOptions = [
    {
      id: MIDJOURNEY_MODEL_ID,
      name: "Midjourney",
      icon: <Sparkles aria-hidden="true" size={14} className="shrink-0" />,
      keywords: ["midjourney", "mj", "niji", "v8.2", "v8.1", "v8", "v7"],
    },
  ];
  const mjGroups = [
    { id: "midjourney", label: "Midjourney", models: modelOptions },
  ];
  const imageGroups = groups
    .map((group) => ({
      ...group,
      models: group.models.filter((option) => !isMidjourneyModelId(option.id)),
    }))
    .filter((group) => group.models.length > 0);
  return (
    <>
      <MidjourneyImageSettingsPopover
        params={params}
        change={changeParams}
        prompt={prompt}
        incomingReferences={incomingReferences}
      />
      <div className="flex min-w-0 items-center gap-1">
        <ModelSelect
          ariaLabel="选择图像模型"
          groups={[...imageGroups, ...(connections.length ? mjGroups : [])]}
          value={model}
          onValueChange={changeModel}
          placeholder={"Midjourney"}
          triggerClassName={`${imageGeneratorDropdownClass} max-w-48 gap-1.5`}
          collisionBoundary={boundary}
          portalContainer={boundary}
          side="top"
          align="end"
          footer={
            connections.length > 0 &&
            (isMidjourneyModelId(model) || connections.length > 1) && (
              <div className="border-t border-border px-3 py-2 text-xs">
                <div className="mb-1 text-muted-foreground">
                  Midjourney 连接
                </div>
                {connections.length === 1 &&
                (!params.connectionId ||
                  params.connectionId === connections[0]?.connectionId) ? (
                  <div className="flex items-center justify-between">
                    <span>{connections[0]?.displayName} · 自动选择</span>
                    {onSettings && (
                      <button
                        type="button"
                        className="underline"
                        onClick={onSettings}
                      >
                        前往设置
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1">
                    {connections.map((connection) => (
                      <button
                        key={connection.connectionId}
                        type="button"
                        aria-pressed={
                          params.connectionId === connection.connectionId
                        }
                        className={`rounded-full px-2 py-1 ${params.connectionId === connection.connectionId ? "bg-foreground text-background" : "bg-muted"}`}
                        onClick={() =>
                          changeParams({
                            connectionId: connection.connectionId,
                          })
                        }
                      >
                        {connection.displayName}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )
          }
        />
        {onEdit && (
          <button
            type="button"
            className="shrink-0 rounded-lg px-2 text-xs"
            onClick={onEdit}
          >
            返回动作
          </button>
        )}
        <GenerateButton
          label="生成图片"
          run={onGenerate}
          loading={loading}
          disabled={disabled}
        />
      </div>
    </>
  );
}
