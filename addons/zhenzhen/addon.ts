import { defineProviderPlugin } from "@zora/addon-sdk";
import { ZHENZHEN_CONNECTIONS, isZhenzhenConnection } from "./config.js";
import { classifyZhenzhenModel } from "./models.js";

export const zhenzhenAddonManifest = {
  id: "zhenzhen",
  displayName: "ZHENZHEN",
  apiVersion: 1,
  version: "0.0.0",
  extensions: ["provider"],
} as const;

export const zhenzhenPlugin = defineProviderPlugin({
  manifest: zhenzhenAddonManifest,
  connections: ZHENZHEN_CONNECTIONS,
  ownsConnection: isZhenzhenConnection,
  classifyModel: classifyZhenzhenModel,
});
