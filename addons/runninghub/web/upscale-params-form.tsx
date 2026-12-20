"use client";

import type {
  ImageActionParams,
  ImageActionParamsFormProps,
} from "@zora/addon-sdk";
import type { ComponentType } from "react";
import type { Field } from "../workflow.js";
import { FieldControl } from "./field-control.js";

export function createUpscaleParamsForm(
  fields: Field[],
): ComponentType<ImageActionParamsFormProps> {
  return function UpscaleParamsForm({ values, disabled, onChange }) {
    return fields.map((field) => (
      <FieldControl
        key={field.slotId}
        id={`upscale-${field.slotId}`}
        field={field}
        value={values[field.slotId]}
        disabled={disabled}
        set={(value) => {
          const next: ImageActionParams = { ...values };
          if (value === undefined) delete next[field.slotId];
          else next[field.slotId] = value;
          onChange(next);
        }}
      />
    ));
  };
}
