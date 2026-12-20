"use client";

import { useComposerBoundary } from "@/components/canvas/composer-boundary";
import {
  ImageGeneratorDropdownLabel,
  imageGeneratorDropdownClass,
} from "@/components/canvas/image-generator-controls";
import { Input } from "@/components/ui/input";
import { RatioPicker } from "@/components/ui/motif/ratio-picker";
import { SegmentedPlatePicker } from "@/components/ui/motif/resolution-picker";
import { Menu } from "@base-ui/react/menu";
import { Popover } from "@base-ui/react/popover";
import {
  type MjParams,
  midjourneyVersionOptions,
  mjParamsSchema,
  mjVersion,
} from "@zora/shared";
import { ArrowLeft, ChevronRight, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { applyMidjourneyVersionPatch } from "./midjourney-param-helpers";

import type { ImageReference } from "../types";
import { MidjourneyAdvanced } from "./midjourney-advanced";
import {
  countActiveMidjourneyAdvancedParams,
  resetMidjourneyAdvancedParams,
} from "./midjourney-param-helpers";

const ratios = [
  "1:1",
  "16:9",
  "9:16",
  "4:3",
  "3:4",
  "3:2",
  "2:3",
  "21:9",
  "4:5",
  "5:4",
];

export function MidjourneyImageSettingsPopover({
  params,
  change,
  prompt,
  incomingReferences,
}: {
  params: MjParams;
  change(patch: Partial<MjParams>): void;
  prompt: string;
  incomingReferences: readonly ImageReference[];
}) {
  const boundary = useComposerBoundary();
  const version = mjVersion(params.version, params.customVersion ?? "7");
  const [advanced, setAdvanced] = useState(false);
  const nextPage = useRef<HTMLButtonElement>(null);
  const previousPage = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useEffect(() => {
    if (advanced) previousPage.current?.focus();
    else if (restoreFocus.current) {
      nextPage.current?.focus();
      restoreFocus.current = false;
    }
  }, [advanced]);
  const activeCount = countActiveMidjourneyAdvancedParams(params);
  const [ratioDraft, setRatioDraft] = useState(params.aspectRatio);
  useEffect(() => setRatioDraft(params.aspectRatio), [params.aspectRatio]);
  const [customVersionDraft, setCustomVersionDraft] = useState(
    params.customVersion ?? "",
  );
  useEffect(
    () => setCustomVersionDraft(params.customVersion ?? ""),
    [params.customVersion],
  );
  const qualityOptions = [
    { value: "default", label: "默认" },
    ...version.quality.map((value) => ({ value, label: value })),
  ];
  const versionOptions = midjourneyVersionOptions();
  const versionLabel =
    params.version === "custom"
      ? params.customVersion
        ? `自定义 ${params.customVersion}`
        : "自定义版本"
      : (versionOptions.find((item) => item.version === params.version)
          ?.label ?? version.label);
  function commitRatio() {
    const ratio = mjParamsSchema.shape.aspectRatio.safeParse(ratioDraft.trim());
    if (ratio.success) change({ aspectRatio: ratio.data });
    else setRatioDraft(params.aspectRatio);
  }
  function commitCustomVersion() {
    const value = customVersionDraft.trim();
    const parsed = mjParamsSchema.shape.customVersion.safeParse(value);
    if (value && parsed.success) {
      change({ customVersion: parsed.data });
      setCustomVersionDraft(value);
    } else setCustomVersionDraft(params.customVersion ?? "");
  }
  return (
    <Popover.Root
      onOpenChange={(open) => {
        if (!open) {
          restoreFocus.current = false;
          setAdvanced(false);
        }
      }}
    >
      <Popover.Trigger
        aria-label="Midjourney 图像设置"
        className={`${imageGeneratorDropdownClass} gap-1`}
      >
        <ImageGeneratorDropdownLabel>
          <span translate="no" className="notranslate tabular-nums">
            {[
              versionLabel,
              params.aspectRatio,
              { default: "默认", fast: "Fast", relax: "Relax", turbo: "Turbo" }[
                params.speedMode
              ],
              params.quality ? `${params.quality}x` : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        </ImageGeneratorDropdownLabel>
        {activeCount > 0 && (
          <span
            data-mj-settings-active
            aria-label="已启用高级参数"
            className="size-1.5 rounded-full bg-foreground"
          />
        )}
      </Popover.Trigger>
      <Popover.Portal container={boundary}>
        <Popover.Positioner
          collisionBoundary={boundary}
          side="top"
          align="start"
          sideOffset={10}
          className="z-[110]"
        >
          <Popover.Popup
            className="nodrag nopan nowheel nokey pointer-events-auto max-h-[min(600px,var(--available-height))] w-[320px] max-w-[min(calc(100vw-24px),var(--available-width))] overflow-y-auto rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-card outline-none"
            onPointerDown={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
          >
            <div className="mb-3 flex items-center gap-2">
              {advanced && (
                <button
                  ref={previousPage}
                  type="button"
                  aria-label="返回图片设置"
                  className="rounded p-1 text-muted-foreground hover:bg-muted focus-visible:outline-ring"
                  onClick={() => {
                    restoreFocus.current = true;
                    setAdvanced(false);
                  }}
                >
                  <ArrowLeft aria-hidden="true" size={15} />
                </button>
              )}
              <Popover.Title className="mr-auto text-sm font-semibold">
                {advanced ? "高级设置" : "图片设置"}
              </Popover.Title>
              {advanced && activeCount > 0 && (
                <button
                  type="button"
                  className="rounded px-1 text-xs text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                  onClick={() => change(resetMidjourneyAdvancedParams(params))}
                >
                  重置
                </button>
              )}
              <Popover.Close
                aria-label="关闭图像设置"
                className="rounded p-1 text-muted-foreground hover:bg-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
              >
                <X aria-hidden="true" className="h-3.5 w-3.5" />
              </Popover.Close>
            </div>
            {advanced ? (
              <MidjourneyAdvanced
                params={params}
                prompt={prompt}
                incomingReferences={incomingReferences}
                change={change}
              />
            ) : (
              <div className="space-y-4">
                <div className="space-y-2">
                  <p className="text-xs">模型版本</p>
                  <Menu.Root>
                    <Menu.Trigger
                      aria-label="模型版本"
                      className="flex h-9 w-full items-center justify-between rounded-lg border border-border bg-background px-3 text-left text-xs focus-visible:outline focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      {versionLabel}
                      <ChevronRight
                        aria-hidden="true"
                        className="rotate-90"
                        size={14}
                      />
                    </Menu.Trigger>
                    <Menu.Portal container={boundary}>
                      <Menu.Positioner
                        collisionBoundary={boundary}
                        side="bottom"
                        align="start"
                        sideOffset={4}
                        className="z-[130] pointer-events-auto outline-none"
                      >
                        <Menu.Popup className="w-64 max-h-[min(360px,var(--available-height))] overflow-y-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-card">
                          {versionOptions.map((option) => (
                            <Menu.Item
                              key={option.id}
                              className="flex min-h-8 cursor-default items-center rounded px-2 text-xs outline-none hover:bg-muted focus:bg-muted"
                              onClick={() =>
                                change(
                                  applyMidjourneyVersionPatch(
                                    params,
                                    option.version,
                                    option.version === "custom"
                                      ? (params.customVersion ?? "8.2")
                                      : params.customVersion,
                                  ),
                                )
                              }
                            >
                              {option.label}
                            </Menu.Item>
                          ))}
                        </Menu.Popup>
                      </Menu.Positioner>
                    </Menu.Portal>
                  </Menu.Root>
                  {params.version === "custom" && (
                    <Input
                      aria-label="customVersion"
                      placeholder="8.2 或 niji 7"
                      value={customVersionDraft}
                      onChange={(event) =>
                        setCustomVersionDraft(event.target.value)
                      }
                      onBlur={commitCustomVersion}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          event.currentTarget.blur();
                        }
                        if (event.key === "Escape") {
                          event.preventDefault();
                          event.stopPropagation();
                          setCustomVersionDraft(params.customVersion ?? "");
                        }
                      }}
                    />
                  )}
                </div>
                <fieldset>
                  <legend className="mb-2 text-xs">宽高比 --ar</legend>
                  <RatioPicker
                    aria-label="MJ 宽高比"
                    className="grid-cols-5"
                    columns={5}
                    size="sm"
                    options={ratios}
                    value={params.aspectRatio}
                    onChange={(aspectRatio) => change({ aspectRatio })}
                  />
                </fieldset>
                <details
                  className="text-xs text-muted-foreground"
                  open={!ratios.includes(params.aspectRatio) || undefined}
                >
                  <summary className="w-fit cursor-pointer rounded py-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
                    自定义比例
                  </summary>
                  <Input
                    aria-label="MJ 自定义比例"
                    className="mt-2 h-8 text-xs"
                    placeholder="16:9"
                    translate="no"
                    value={ratioDraft}
                    onChange={(event) => setRatioDraft(event.target.value)}
                    onBlur={commitRatio}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        event.currentTarget.blur();
                      }
                    }}
                  />
                </details>
                <div className="space-y-2">
                  <p className="text-xs">速度</p>
                  <SegmentedPlatePicker
                    aria-label="MJ 速度"
                    value={params.speedMode}
                    options={[
                      { value: "default", label: "默认" },
                      { value: "fast", label: "Fast" },
                      { value: "relax", label: "Relax" },
                      { value: "turbo", label: "Turbo" },
                    ]}
                    onChange={(speedMode) => change({ speedMode })}
                  />
                </div>
                <div className="space-y-2">
                  <p className="text-xs">画质 --q</p>
                  <SegmentedPlatePicker
                    aria-label="MJ 画质"
                    value={params.quality ?? "default"}
                    options={qualityOptions}
                    maxSegments={5}
                    size={qualityOptions.length >= 5 ? "sm" : "md"}
                    onChange={(value) =>
                      change({
                        quality:
                          value === "default"
                            ? undefined
                            : (value as MjParams["quality"]),
                      })
                    }
                  />
                </div>
                <button
                  ref={nextPage}
                  type="button"
                  className="flex w-full items-center gap-2 rounded border-t border-border pt-3 text-left text-xs font-medium hover:text-muted-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
                  onClick={() => setAdvanced(true)}
                >
                  <span className="mr-auto">高级设置</span>
                  {activeCount > 0 && (
                    <span className="tabular-nums text-muted-foreground">
                      {activeCount}
                    </span>
                  )}
                  <ChevronRight aria-hidden="true" size={14} />
                </button>
              </div>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
