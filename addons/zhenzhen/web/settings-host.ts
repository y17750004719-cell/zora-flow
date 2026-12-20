import type { AddonConnection } from "@zora/addon-sdk";
import type {
  ButtonHTMLAttributes,
  ComponentType,
  InputHTMLAttributes,
} from "react";
export type SettingsConnection = Omit<
  AddonConnection,
  "capabilities" | "models"
> & {
  capabilities: Array<"chat" | "image" | "video">;
  models: string[];
  hasKey: boolean;
  keyPreview: string;
};
export type SettingsPatch = Pick<
  SettingsConnection,
  "connectionId" | "baseUrl"
> &
  Partial<
    Pick<
      SettingsConnection,
      "providerId" | "protocol" | "capabilities" | "models" | "enabled"
    >
  > & {
    apiKey?: string;
    clearApiKey?: boolean;
    proxy?:
      | {
          mode: "inherit" | "direct" | "custom";
          url?: string | undefined;
          hasAuth?: boolean | undefined;
          displayUrl?: string | undefined;
          clearAuth?: boolean | undefined;
        }
      | undefined;
  };
export interface FetchModelsResponse {
  total: number;
  models: Record<"chat" | "image" | "video", string[]>;
  raw: string[];
  failures: Array<{ connectionId: string; message: string }>;
}
export interface SettingsHost {
  Switch: ComponentType<{
    id?: string;
    checked: boolean;
    disabled?: boolean;
    "aria-label": string;
    onCheckedChange(checked: boolean): void;
  }>;
  ProviderProxyFields?: ComponentType<{
    connection: SettingsConnection & { apiKey?: string | undefined };
    onChange(proxy: {
      mode: "inherit" | "direct" | "custom";
      url?: string | undefined;
      hasAuth?: boolean | undefined;
      displayUrl?: string | undefined;
      clearAuth?: boolean | undefined;
    }): void;
  }>;
  Button: ComponentType<
    ButtonHTMLAttributes<HTMLButtonElement> & {
      variant?: "secondary" | "ghost" | "outline";
      size?: "icon-sm" | "sm";
    }
  >;
  ProviderModelsField: ComponentType<
    Pick<
      InputHTMLAttributes<HTMLInputElement>,
      "aria-label" | "value" | "onChange"
    >
  >;
  ProviderApiKeyField: ComponentType<{
    id: string;
    value: string;
    keyPreview?: string | undefined;
    clearPending: boolean;
    onChange(value: string): void;
    onClear(): void;
    help: string;
  }>;
  parseModelListText(text: string): string[];
  ModelsList: ComponentType<{
    models: string[];
    classify?: (model: string) => "chat" | "image" | "video";
  }>;
  ModelPicker: ComponentType<{
    models: FetchModelsResponse["models"];
    failures: FetchModelsResponse["failures"];
    existingModels: string[];
    connectionId?: string;
    saveToForm?: boolean;
    initialCategory?: "chat" | "image" | "video";
    onClose: () => void;
    onSave: (models: string[]) => Promise<void>;
  }>;
  fetchAvailableModels(
    token: string,
    options: { connectionId: string },
  ): Promise<FetchModelsResponse>;
  fetchModelsFromTemporaryConnection(
    token: string,
    params: {
      providerId: string;
      protocol: AddonConnection["protocol"];
      baseUrl: string;
      apiKey: string;
    },
  ): Promise<FetchModelsResponse>;
}
