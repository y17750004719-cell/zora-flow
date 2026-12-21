/**
 * Centralized provider registration.
 *
 * Both the HTTP server (app.ts) and the background worker (worker.ts) need the
 * same set of image/video generation providers. This module is the single
 * source of truth so that adding a new provider only requires a change here.
 */
import { classifyConnectionModel } from "@zora/shared";
import { bridgeAddon, getProviderAddon } from "../../addons/registry.js";
import type { ServerEnv } from "../../config/env.js";
import { resolveConnectionFetch } from "../../net/outbound-proxy.js";
import { GoogleImageProvider } from "./google-image.js";
import { OpenAIImageProvider } from "./openai-image.js";
import { registerImageProvider, registerVideoProvider } from "./registry.js";

/**
 * Register all available generation providers based on the provided env config.
 *
 * Both processes use the same enabled connections with credentials.
 */
export function registerAllProviders(env: ServerEnv): void {
  // Chat models use the agent model factory; categorize media models individually.
  for (const connection of env.providerConnections) {
    if (
      !connection.enabled ||
      !connection.apiKey ||
      connection.protocol === "midjourney-proxy" ||
      connection.protocol === "image-search"
    )
      continue;
    const providerName = `${connection.providerId}/${connection.connectionId}`;
    const addon = getProviderAddon(connection);
    if (addon) {
      if (!("createImageProvider" in addon)) continue;
      const { proxy: _proxy, ...addonBase } = connection;
      const addonConnection = {
        ...addonBase,
        ...(connection.proxy ? { proxy: connection.proxy } : {}),
        fetchImpl: resolveConnectionFetch(connection.proxy),
        capabilities: connection.capabilities.filter(
          (cap): cap is Exclude<typeof cap, "search"> => cap !== "search",
        ),
      };
      const image = addon.createImageProvider(addonConnection);
      const video = addon.createVideoProvider(addonConnection);
      if (image) registerImageProvider(bridgeAddon(image));
      if (video) registerVideoProvider(bridgeAddon(video));
      continue;
    }
    const imageModels = [...new Set(connection.models)].filter(
      (model) =>
        classifyConnectionModel(model, connection.modelRules) === "image",
    );
    if (imageModels.length === 0) continue;
    const modelMap = Object.fromEntries(
      imageModels.map((model) => [`${providerName}:${model}`, model]),
    );
    const models = imageModels.map((model) => ({
      id: `${providerName}:${model}`,
      model,
      displayName: model,
      description: `${connection.providerId} ${connection.connectionId} image model`,
      ...(connection.modelRules?.[model]?.baseModel
        ? { capabilityModel: connection.modelRules[model].baseModel }
        : {}),
      providerId: connection.providerId,
      connectionId: connection.connectionId,
      protocol: connection.protocol,
    }));
    // Keep the route prefix in the public model ID so identical model names
    // from different image connections cannot resolve to the wrong key.

    if (
      connection.protocol === "openai-image" ||
      connection.protocol === "responses" ||
      connection.protocol === "chat-completions"
    ) {
      registerImageProvider(
        new OpenAIImageProvider(connection.apiKey, connection.baseUrl, {
          name: providerName,
          models,
          modelMap,
          fetch: resolveConnectionFetch(connection.proxy),
        }),
      );
    } else if (connection.protocol === "gemini") {
      registerImageProvider(
        new GoogleImageProvider(connection.apiKey, {
          name: providerName,
          baseUrl: connection.baseUrl,
          proxy: connection.proxy,
          models,
          modelMap,
        }),
      );
    }
  }
}
