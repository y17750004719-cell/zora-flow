import type { AddonConnection } from "@zora/addon-sdk";
import { zhenzhenPlugin } from "../addon.js";
import { ZHENZHEN_CONFIG } from "../config.js";
import { isZhenzhenImageModel } from "../image-options.js";
import type { ImageGenerateParams } from "../image-types.js";
import { createZhenzhenChatModel } from "./chat-adapter.js";
import { ZhenzhenImageProvider } from "./image-adapter.js";
import {
  getZhenzhenImageDimensions,
  zhenzhenImageRequestSchema,
} from "./image-schema.js";
import {
  initializeZhenzhenConnections,
  isValidSettingsPatch,
  keySource,
  synchronizeZhenzhenKeys,
} from "./settings.js";
import { ZhenzhenVideoProvider } from "./video-adapter.js";
import { getZhenzhenVideoModel } from "./video-models.js";
export const zhenzhenServerPlugin = {
  ...zhenzhenPlugin,
  initializeConnections: initializeZhenzhenConnections,
  synchronizeKeys: synchronizeZhenzhenKeys,
  isValidSettingsPatch,
  keySource,
  builtin: {
    providerId: "ZHENZHEN",
    displayName: "ZHENZHEN",
    description: "ZHENZHEN chat, asynchronous image and video generation",
  },
  createImageProvider(connection: AddonConnection) {
    if (
      connection.connectionId !== ZHENZHEN_CONFIG.connectionId ||
      connection.protocol !== ZHENZHEN_CONFIG.protocol
    )
      return;
    const name = `${connection.providerId}/${connection.connectionId}`;
    return new ZhenzhenImageProvider(connection.apiKey ?? "", {
      name,
      models: [...new Set(connection.models)]
        .filter((model) => zhenzhenPlugin.classifyModel(model) === "image")
        .map((model) => ({
          id: `${name}:${model}`,
          model,
          displayName: model,
          description: "ZHENZHEN asynchronous image generation",
          providerId: connection.providerId,
          connectionId: connection.connectionId,
          protocol: connection.protocol,
        })),
      ...(connection.fetchImpl ? { fetch: connection.fetchImpl } : {}),
    });
  },
  createVideoProvider(connection: AddonConnection) {
    if (connection.connectionId !== "z-video") return;
    const name = `${connection.providerId}/${connection.connectionId}`;
    return new ZhenzhenVideoProvider(connection.apiKey ?? "", {
      name,
      models: [...new Set(connection.models)].flatMap((model) => {
        const info = getZhenzhenVideoModel(model);
        return info
          ? [
              {
                ...info,
                id: `${name}:${model}`,
                providerId: connection.providerId,
                connectionId: connection.connectionId,
                protocol: connection.protocol,
              },
            ]
          : [];
      }),
      ...(connection.fetchImpl ? { fetch: connection.fetchImpl } : {}),
    });
  },
  async testConnection(connection: AddonConnection, signal: AbortSignal) {
    const path = "/models";
    const response = await (connection.fetchImpl ?? fetch)(
      `${connection.baseUrl.replace(/\/+$/, "")}${path}`,
      {
        headers: { Authorization: `Bearer ${connection.apiKey}` },
        redirect: "error",
        signal,
      },
    );
    await response.body?.cancel();
    if (!response.ok)
      throw Object.assign(new Error("ZHENZHEN probe failed"), {
        status: response.status,
      });
  },
  createChatModel: createZhenzhenChatModel,
  ownsImage: isZhenzhenImageModel,
  ownsVideo(model: unknown) {
    if (typeof model !== "string") return false;
    const connection = /^([^/:]+)\/z-video:(.+)$/.exec(model);
    return (
      model.startsWith("ZHENZHEN/z-video:") ||
      Boolean(connection?.[2] && getZhenzhenVideoModel(connection[2]))
    );
  },
  parseImageOptions(input: unknown) {
    return zhenzhenImageRequestSchema.parse(input);
  },
  imageDimensions(input: unknown) {
    return getZhenzhenImageDimensions(input as ImageGenerateParams);
  },
};

export { zhenzhenServerPlugin as providerPlugin };
