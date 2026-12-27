"use client";

import type { RefObject } from "react";
import type { ImageModelInfo, VideoModelInfo } from "../../lib/server-api";
import { ProviderIcon } from "../settings/provider-accounts/provider-icon";
import { ModelSelect } from "../ui/motif/model-select";
import { mediaModelGroups } from "./media-model-groups";

export function MediaModelSelect({
  models,
  model,
  onChange,
  status,
  retry,
  unavailable,
  onReset,
  children,
  disabled = false,
  portalContainer,
  imageSelection,
}: {
  models: (ImageModelInfo | VideoModelInfo)[];
  model: string | undefined;
  onChange: (id: string) => void;
  status: "loading" | "ready" | "error";
  retry: () => void;
  unavailable: boolean;
  onReset: () => void;
  children: React.ReactNode;
  disabled?: boolean;
  portalContainer?: RefObject<HTMLDialogElement | null> | undefined;
  imageSelection?: {
    mode: "auto" | "agent-native" | "manual";
    nativeAvailable: boolean;
    nativeEngine?: "codex" | "antigravity-acp";
    setMode: (mode: "auto" | "agent-native") => void;
  };
}) {
  return (
    <>
      {status === "error" && (
        <p role="alert" className="mb-3 text-xs text-muted-foreground">
          模型目录加载失败，已保留偏好。{" "}
          <button type="button" onClick={retry} className="underline">
            重试
          </button>
        </p>
      )}
      {unavailable && (
        <p role="alert" className="mb-3 break-all text-xs text-destructive">
          当前偏好模型 {model} 已不可用，请重新选择。
        </p>
      )}
      {imageSelection?.mode === "agent-native" &&
        !imageSelection.nativeAvailable && (
          <p className="mb-3 text-xs text-muted-foreground">
            自动（已回退）：本轮使用项目模型；切回支持原生生图的对话引擎后恢复。
          </p>
        )}
      {disabled && model && status === "ready" && !children && (
        <p className="mb-3 break-all text-xs text-muted-foreground">
          已保存的模型 {model} 已不可用，切回手动后可重新选择。
        </p>
      )}
      <fieldset
        disabled={disabled}
        aria-disabled={disabled || undefined}
        className={
          disabled
            ? "opacity-50 select-none [&_:disabled]:cursor-not-allowed"
            : undefined
        }
      >
        <span className="block text-xs font-medium">模型</span>
        <ModelSelect
          ariaLabel="模型"
          disabled={disabled}
          groups={[
            ...(imageSelection?.nativeAvailable
              ? [
                  {
                    id: "smart",
                    label: "智能选择",
                    models: [
                      {
                        id: "__native",
                        name:
                          imageSelection.nativeEngine === "antigravity-acp"
                            ? "Antigravity 原生生图"
                            : "Codex 原生生图",
                        icon: (
                          <ProviderIcon
                            id={imageSelection.nativeEngine ?? "codex"}
                            className="size-4"
                          />
                        ),
                        description: "使用本地 CLI 订阅额度，成图自动上画布",
                        disabled: !imageSelection.nativeAvailable,
                      },
                    ],
                  },
                ]
              : []),
            ...mediaModelGroups(models),
          ]}
          value={
            imageSelection?.mode === "auto"
              ? null
              : imageSelection?.mode === "agent-native"
                ? "__native"
                : (model ?? null)
          }
          selectedLabelOverride={
            imageSelection?.mode === "auto"
              ? "自动"
              : imageSelection?.mode === "agent-native" &&
                  !imageSelection.nativeAvailable
                ? "自动（已回退）"
                : undefined
          }
          onValueChange={(id) =>
            id === "__native"
              ? imageSelection?.setMode("agent-native")
              : onChange(id)
          }
          triggerClassName="mt-2 h-9 w-full border border-border bg-card px-2 hover:bg-muted disabled:hover:bg-card"
          portalContainer={portalContainer}
          positionMethod="fixed"
          placeholder={
            status === "loading"
              ? "正在加载模型…"
              : disabled
                ? "自动按任务选择模型"
                : models.length
                  ? "选择模型"
                  : "暂无可用模型"
          }
          emptyLabel={models.length ? "没有匹配的模型" : "暂无可用模型"}
        />
        {children && <div className="mt-4">{children}</div>}
        {children && (
          <button
            type="button"
            className="mt-4 text-xs text-muted-foreground underline"
            onClick={onReset}
            disabled={disabled}
          >
            恢复该模型默认
          </button>
        )}
      </fieldset>
    </>
  );
}
