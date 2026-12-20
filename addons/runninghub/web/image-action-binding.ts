import type { ImageActionKind } from "@zora/addon-sdk";
import {
  type Definition,
  imageActionSourceSchema,
  isSingleImageAction,
  mappedActionInputs,
} from "../workflow.js";
import { requestWorkflow } from "./api.js";

export function readImageActionCatalog(token: string) {
  return requestWorkflow<{
    definitions: Definition[];
    configured: boolean;
    enabled: boolean;
  }>(token, "definitions");
}

const placeholder = "00000000-0000-4000-8000-000000000001";
export function bindingError(
  action: ImageActionKind,
  source: unknown,
  definitions: Definition[],
) {
  try {
    const binding = imageActionSourceSchema.safeParse(source).data;
    mappedActionInputs(
      action,
      binding,
      definitions.find(({ id }) => id === binding?.definitionId),
      placeholder,
      isSingleImageAction(action) || action === "expand"
        ? undefined
        : placeholder,
      action === "expand" ? "" : "改",
    );
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : "图片工具配置无效。";
  }
}
