"use client";

import type {
  ImageActionParams,
  ImageActionParamsFormProps,
  PreparedImageActionParamsPanel,
} from "@zora/addon-sdk";
import { X } from "lucide-react";
import type { ComponentType, KeyboardEvent, WheelEvent } from "react";
import { useState } from "react";

type ParamsPanel = PreparedImageActionParamsPanel<
  ComponentType<ImageActionParamsFormProps>
>;

export function ImageUpscaleParamsPanel({
  left,
  top,
  label,
  paramsPanel,
  loading,
  settingsOpen,
  sourceError,
  submitting,
  submitError,
  onSettings,
  onClose,
  onSubmit,
}: {
  left: number;
  top: number;
  label: string;
  paramsPanel: ParamsPanel;
  loading: boolean;
  settingsOpen: boolean;
  sourceError?: string;
  submitting: boolean;
  submitError?: string;
  onSettings(trigger: HTMLElement): void;
  onClose(): void;
  onSubmit(values: ImageActionParams): void;
}) {
  const [values, setValues] = useState(paramsPanel.initialValues);
  const validationError = paramsPanel.validate(values);
  const stopKey = (event: KeyboardEvent) => {
    event.stopPropagation();
    if (
      event.key === "Escape" &&
      !settingsOpen &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229 &&
      !submitting
    )
      onClose();
  };
  const stopWheel = (event: WheelEvent) => event.stopPropagation();
  const Form = paramsPanel.Form;
  return (
    <div
      aria-label="高清参数面板"
      className="nodrag nopan nowheel pointer-events-auto absolute z-20 flex w-[340px] flex-col gap-3 rounded-xl border border-border bg-card/95 p-3 text-sm shadow-card backdrop-blur-lg"
      style={{ left, top, transform: "translateX(-50%)" }}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onWheel={stopWheel}
      onKeyDown={stopKey}
    >
      <header className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="font-medium">高清参数</h2>
          <p className="truncate text-xs text-muted-foreground">{label}</p>
        </div>
        <button
          type="button"
          className="rounded p-1 hover:bg-muted"
          onClick={(event) => onSettings(event.currentTarget)}
        >
          切换来源
        </button>
        <button
          type="button"
          aria-label="关闭高清参数"
          className="rounded p-1 hover:bg-muted"
          onClick={onClose}
        >
          <X size={16} />
        </button>
      </header>
      <p className="rounded-md bg-muted px-2 py-1.5 text-xs">
        输入图：已自动绑定当前选中图片
      </p>
      <div className="max-h-[320px] space-y-2.5 overflow-y-auto pr-1">
        {loading ? (
          <p>正在读取参数…</p>
        ) : sourceError ? (
          <p role="alert" className="text-destructive">
            {sourceError}
          </p>
        ) : (
          <Form values={values} disabled={submitting} onChange={setValues} />
        )}
      </div>
      {(validationError || submitError) && (
        <p role="alert" className="text-destructive">
          {submitError || validationError}
        </p>
      )}
      <footer className="grid grid-cols-2 gap-2">
        <button
          type="button"
          className="rounded-md border px-3 py-2"
          disabled={submitting}
          onClick={onClose}
        >
          取消
        </button>
        <button
          type="button"
          className="rounded-md bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50"
          disabled={
            submitting ||
            loading ||
            Boolean(sourceError) ||
            Boolean(validationError)
          }
          onClick={() => onSubmit(values)}
        >
          {submitting ? "正在生成…" : "生成"}
        </button>
      </footer>
    </div>
  );
}
