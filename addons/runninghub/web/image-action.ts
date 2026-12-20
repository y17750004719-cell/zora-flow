import type {
  ImageActionAdapter,
  ImageActionParamsFormProps,
} from "@zora/addon-sdk";
import type { ComponentType } from "react";
import { imageActionDescriptor } from "../addon.js";
import {
  adjustableUpscaleFields,
  imageActionSourceSchema,
  initialUpscaleParams,
  mappedActionInputs,
  validateUpscaleParams,
} from "../workflow.js";
import { requestWorkflow } from "./api.js";
import { paintMask } from "./brush-mask.js";
import { ImageActionSettings } from "./image-action-settings.js";
import { createUpscaleParamsForm } from "./upscale-params-form.js";

import {
  bindingError,
  readImageActionCatalog,
} from "./image-action-binding.js";

export const imageActions: ImageActionAdapter<
  typeof ImageActionSettings,
  HTMLCanvasElement,
  ComponentType<ImageActionParamsFormProps>
> = {
  ...imageActionDescriptor,
  variants: [
    { value: "workflow", label: "RunningHub 工作流" },
    { value: "app", label: "RunningHub 人工智能应用" },
  ],
  Settings: ImageActionSettings,
  async prepare(token, kind, source) {
    const binding = imageActionSourceSchema.safeParse(source).data;
    const { definitions, configured, enabled } =
      await readImageActionCatalog(token);
    if (!enabled || !configured)
      throw new Error("请启用 RunningHub 并保存 API Key。");
    const error = bindingError(kind, binding, definitions);
    if (error || !binding) throw new Error(error || "请先绑定图片工具来源。");
    const definition = definitions.find(
      ({ id }) => id === binding.definitionId,
    );
    const maskFormat =
      kind === "repaint" ? "binary-white-brush" : binding.map.maskFormat;
    return {
      label: definition?.name ?? "RunningHub",
      ...(kind === "upscale" &&
      definition &&
      adjustableUpscaleFields(definition, binding).length
        ? {
            paramsPanel: {
              initialValues: initialUpscaleParams(definition, binding),
              Form: createUpscaleParamsForm(
                adjustableUpscaleFields(definition, binding),
              ),
              validate: (values) =>
                validateUpscaleParams(definition, binding, values),
            },
          }
        : {}),
      ...((kind === "erase" || kind === "repaint") && maskFormat
        ? {
            createMask(selection: HTMLCanvasElement) {
              const canvas = document.createElement("canvas");
              canvas.width = selection.width;
              canvas.height = selection.height;
              const context = canvas.getContext("2d");
              if (!context) throw new Error("无法创建蒙版。");
              paintMask(context, selection, maskFormat);
              return canvas;
            },
          }
        : {}),
      async submit(input) {
        const inputs = mappedActionInputs(
          kind,
          binding,
          definition,
          input.imageAssetId,
          input.maskAssetId,
          input.note,
          kind === "upscale" ? input.params : undefined,
        );
        const { job } = await requestWorkflow<{ job: { id: string } }>(
          token,
          "run",
          {
            project_id: input.projectId,
            canvas_id: input.canvasId,
            node_id: input.nodeId,
            definitionId: binding.definitionId,
            revision: binding.revision,
            image_action: kind,
            inputs,
            ...(kind === "expand" ? { expand: input.expand } : {}),
            idempotency_key: input.idempotencyKey,
          },
        );
        return job.id;
      },
    };
  },
  result(job) {
    const outputs = job.result?.outputs;
    if (job.status !== "succeeded" || !Array.isArray(outputs)) return;
    const image = outputs.find(
      (item) =>
        typeof item?.mime_type === "string" &&
        item.mime_type.startsWith("image/"),
    );
    if (
      typeof image?.asset_id === "string" &&
      typeof image.width === "number" &&
      typeof image.height === "number"
    )
      return {
        assetId: image.asset_id,
        width: image.width,
        height: image.height,
      };
  },
};
