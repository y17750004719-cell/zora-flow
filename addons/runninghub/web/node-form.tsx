"use client";
import type { CanvasNodeUi } from "@zora/addon-sdk";
import type { ReactElement, ReactNode } from "react";
import {
  type Definition,
  type Field,
  type Values,
  isMedia,
  sourceLabel,
  validateValues,
} from "../workflow.js";
import { FieldControl } from "./field-control.js";

export type WorkflowNodeFormProps = {
  id: string;
  canvasUi: CanvasNodeUi<ReactNode, ReactElement>;
  definitions: Definition[];
  enabled: boolean;
  notice?: string | undefined;
  data: {
    definitionId?: string | undefined;
    revision?: number | undefined;
    workflowFields?: Field[] | undefined;
    inputs?: Values | undefined;
    label: string;
    prompt?: string | undefined;
    status?: string | undefined;
    error?: string | undefined;
    jobId?: string | undefined;
    outputs?: {
      id: string;
      assetId: string;
      mimeType: string;
      imageUrl?: string;
      videoUrl?: string;
    }[];
    currentOutputId?: string | undefined;
    resultNotice?: string | undefined;
  };
  images: { assetId: string; label: string; imageUrl?: string | undefined }[];
  incoming: Record<string, string>;
  connected: Record<string, string>;
  change: (value: Values) => void;
  changePrompt: (value: string) => void;
  choose: (definition: Definition) => void;
  run: () => void;
  cancel: () => void;
};

export function WorkflowNode({
  id,
  canvasUi: { Generation },
  definitions,
  enabled,
  notice,
  data,
  change,
  changePrompt,
  choose,
  run,
  cancel,
  images,
  incoming,
  connected,
}: WorkflowNodeFormProps) {
  const active = data.status === "running" || data.status === "queued";
  const latest = definitions.find(
    (definition) => definition.id === data.definitionId,
  );
  const fields = data.workflowFields ?? [];
  const output = data.outputs?.find((item) => item.id === data.currentOutputId);
  const valueFor = (field: Field) =>
    data.inputs?.[field.slotId] ?? field.defaultValue;
  const set = (field: Field, value: Field["defaultValue"]) => {
    const inputs = { ...data.inputs };
    if (value === undefined) delete inputs[field.slotId];
    else inputs[field.slotId] = value;
    change(inputs);
  };
  const control = (field: Field) => (
    <FieldControl
      key={field.slotId}
      id={`${id}-${field.slotId}`}
      field={field}
      value={valueFor(field)}
      set={(value) => set(field, value)}
      images={images}
      connected={connected[field.slotId]}
    />
  );
  let invalid: string | undefined;
  const missingUpstream = fields.find(
    (field) => connected[field.slotId] && !incoming[field.slotId],
  );
  if (missingUpstream) {
    invalid = `请为${missingUpstream.label}的上游节点选择图片。`;
  } else if (enabled && latest && !latest.archived) {
    try {
      validateValues(fields, { ...data.inputs, ...incoming });
    } catch (error) {
      if (error instanceof Error) invalid = error.message;
      else throw error;
    }
  }
  const status =
    data.error ??
    notice ??
    (!enabled
      ? "供应商已停用"
      : !latest
        ? data.definitionId && "未找到所选 RunningHub 定义"
        : latest.archived
          ? `${sourceLabel(latest.sourceType)}已归档`
          : active
            ? undefined
            : data.resultNotice);
  const textInputs = fields
    .filter((field) => field.kind === "text")
    .map((field) => ({
      id: field.slotId,
      label: field.label,
      value: String(valueFor(field) ?? ""),
      change: (value: string) => set(field, value),
    }));
  return (
    <Generation
      imageInputs={fields.filter(isMedia).map((field) => {
        const assetId = connected[field.slotId]
          ? incoming[field.slotId]
          : valueFor(field);
        return {
          portId: field.slotId,
          label: field.label,
          imageUrl: images.find((image) => image.assetId === assetId)?.imageUrl,
          disabled: active || !enabled,
        };
      })}
      textInputs={
        textInputs.length
          ? textInputs
          : [
              {
                id: "prompt",
                label: "提示词",
                value: "",
                placeholder: data.definitionId
                  ? "当前工作流无需输入提示词"
                  : "请先在下方选择工作流或 AI 应用",
                disabled: true,
                change: changePrompt,
              },
            ]
      }
      selection={{
        label: "选择工作流或 AI 应用",
        value: data.definitionId,
        disabled: active || !enabled,
        items: definitions
          .filter(
            (definition) =>
              !definition.archived || definition.id === data.definitionId,
          )
          .map((definition) => ({
            value: definition.id,
            label: `${sourceLabel(definition.sourceType)} · ${definition.name}${definition.archived ? "（已归档）" : ""}`,
          })),
        change: (value) => {
          const definition = definitions.find((item) => item.id === value);
          if (definition) choose(definition);
        },
      }}
      options={
        <fieldset disabled={active || !enabled} className="space-y-2">
          {invalid && (
            <p className="text-xs text-muted-foreground">{invalid}</p>
          )}
          {latest && latest.revision !== data.revision && (
            <button
              type="button"
              className="rounded-md bg-muted px-2 py-1"
              onClick={() => choose(latest)}
            >
              升级至 v{latest.revision}
            </button>
          )}
          {fields
            .filter((field) => !isMedia(field) && field.kind !== "text")
            .map(control)}
        </fieldset>
      }
      notice={status && <p role={data.error ? "alert" : undefined}>{status}</p>}
      canRun={enabled && !!latest && !latest.archived && !invalid}
      run={run}
      cancel={active && data.jobId ? cancel : undefined}
      imageOutput={!output || output.mimeType.startsWith("image/")}
    />
  );
}
