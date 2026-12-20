"use client";

import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { sanitizeErrorMessage } from "@/lib/error-message";
import type { ImageModelInfo } from "@/lib/server-api";
import { imageActionAdapters } from "@/providers/addons";
import {
  type WorkflowActionSource,
  imageToolModelBindingFor,
  workflowModelActionSourceSchema,
} from "@zora/shared";
import { useEffect, useRef, useState } from "react";
import { type ImageAction, actionLabels } from "../utils/image-action";

import { stableKey } from "../utils/sync";

const inputClass =
  "w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm";

export function ImageActionSettings({
  action,
  token,
  saved,
  imageModels,
  onSave,
}: {
  action: ImageAction;
  token: string;
  saved: WorkflowActionSource | undefined;
  imageModels: ImageModelInfo[];
  onSave: (source: WorkflowActionSource | undefined) => Promise<void>;
}) {
  const activeSource = saved;
  const activeKey = stableKey(activeSource);
  const syncedKey = useRef(activeKey);
  const compatibleModels = imageModels.flatMap((model) => {
    const binding = imageToolModelBindingFor(model, action);
    return binding
      ? [{ ...binding, id: model.id, label: model.displayName }]
      : [];
  });
  const [choice, setChoice] = useState<
    { type: string; variant?: string } | undefined
  >(() =>
    activeSource
      ? {
          type: activeSource.type,
          ...("variant" in activeSource &&
          typeof activeSource.variant === "string"
            ? { variant: activeSource.variant }
            : {}),
        }
      : undefined,
  );
  const [addonBinding, setAddonBinding] = useState(activeSource);
  const [formVersion, setFormVersion] = useState(0);
  const [status, setStatus] = useState("");
  const [modelBinding, setModelBinding] = useState(
    () => workflowModelActionSourceSchema.safeParse(activeSource).data,
  );
  const selectedModel = compatibleModels.find(
    (model) =>
      model.connectionId === modelBinding?.connectionId &&
      model.modelId === modelBinding?.modelId,
  );
  const adapters = action === "decompose" ? [] : imageActionAdapters;
  const allVariants = adapters.flatMap(({ sourceType, variants }) =>
    variants.map((variant) => ({ sourceType, ...variant })),
  );
  const adapter = adapters.find(
    ({ sourceType }) => sourceType === choice?.type,
  );
  const Form = adapter?.Settings;
  const lock = useRef(false);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (syncedKey.current === activeKey) return;
    syncedKey.current = activeKey;
    const next = activeSource;
    setChoice(
      next
        ? {
            type: next.type,
            ...("variant" in next && typeof next.variant === "string"
              ? { variant: next.variant }
              : {}),
          }
        : undefined,
    );
    setAddonBinding(next);
    setModelBinding(workflowModelActionSourceSchema.safeParse(next).data);
    setFormVersion((version) => version + 1);
  }, [activeKey, activeSource]);
  const save = (source: WorkflowActionSource | undefined) => {
    if (lock.current) return;
    lock.current = true;
    setSaving(true);
    void onSave(source)
      .then(() => {
        const next = source;
        syncedKey.current = stableKey(next);
        setChoice(
          next
            ? {
                type: next.type,
                ...("variant" in next && typeof next.variant === "string"
                  ? { variant: next.variant }
                  : {}),
              }
            : undefined,
        );
        setAddonBinding(next);
        setModelBinding(workflowModelActionSourceSchema.safeParse(next).data);
        setStatus(source ? "已保存绑定" : "已清除绑定");
      })
      .catch((error) => {
        setStatus(sanitizeErrorMessage(error, "无法保存工具来源，请重试。"));
      })
      .finally(() => {
        lock.current = false;
        setSaving(false);
      });
  };
  const renderSave = (props?: { disabled: boolean; onClick(): void }) => (
    <div className="flex items-center justify-end gap-2">
      <output className="mr-auto text-muted-foreground">{status}</output>
      {saved ? (
        <Button
          variant="ghost"
          disabled={saving}
          onClick={() => save(undefined)}
        >
          清除配置
        </Button>
      ) : null}
      {props && (
        <Button disabled={saving || props.disabled} onClick={props.onClick}>
          保存绑定
        </Button>
      )}
    </div>
  );
  const selected =
    choice?.type === "model"
      ? "model"
      : choice?.type
        ? `${choice.type}:${choice.variant ?? "workflow"}`
        : "";
  return (
    <fieldset
      disabled={saving}
      className="grid gap-4"
      onChangeCapture={() => setStatus("")}
    >
      <label htmlFor={`${action}-source`} className="grid gap-1">
        来源
        <Select
          id={`${action}-source`}
          className={inputClass}
          value={selected}
          onChange={(event) => {
            const [type, variant] = event.currentTarget.value.split(":");
            setChoice(
              type ? { type, ...(variant ? { variant } : {}) } : undefined,
            );
            setAddonBinding(undefined);
            setFormVersion((version) => version + 1);
          }}
        >
          <option value="">请选择</option>
          {allVariants.map(({ sourceType, value, label }) => (
            <option
              key={`${sourceType}:${value}`}
              value={`${sourceType}:${value}`}
            >
              {label}
            </option>
          ))}
          <option value="model">已接入的模型</option>
          {choice?.type && choice.type !== "model" && !adapter && (
            <option value={choice.type} disabled>
              来源不可用，请重新配置
            </option>
          )}
        </Select>
      </label>

      {choice?.type === "model" && (
        <>
          <label htmlFor={`${action}-model`} className="grid gap-1">
            模型连接
            <Select
              id={`${action}-model`}
              className={inputClass}
              value={selectedModel?.id ?? ""}
              onChange={(event) => {
                const model = compatibleModels.find(
                  ({ id }) => id === event.currentTarget.value,
                );
                setModelBinding(
                  model
                    ? {
                        type: "model",
                        connectionId: model.connectionId,
                        modelId: model.modelId,
                      }
                    : undefined,
                );
              }}
            >
              <option value="">
                {compatibleModels.length
                  ? "请选择"
                  : `暂无支持${actionLabels[action]}的已接入模型`}
              </option>
              {compatibleModels.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label} · {model.connectionId}
                </option>
              ))}
            </Select>
          </label>
          {action === "decompose" && !compatibleModels.length && (
            <p className="text-xs text-muted-foreground">
              请在「供应商连接」中启用支持拆图层的图像模型。使用中转别名时，可在连接规则中指定对应的基础模型。
            </p>
          )}
          {renderSave({
            disabled: !selectedModel,
            onClick: () => modelBinding && save(modelBinding),
          })}
        </>
      )}
      {adapter && Form && (
        <Form
          key={`${adapter.sourceType}:${formVersion}`}
          action={action}
          token={token}
          variant={choice?.variant}
          saved={
            addonBinding?.type === adapter.sourceType ? addonBinding : undefined
          }
          setVariant={(variant) =>
            setChoice({ type: adapter.sourceType, variant })
          }
          onSave={save}
          Save={renderSave}
        />
      )}
      {!adapter && choice?.type !== "model" && renderSave()}
    </fieldset>
  );
}
