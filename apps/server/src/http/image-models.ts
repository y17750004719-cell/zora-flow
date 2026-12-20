import type { ImageModelInfo } from "@zora/shared";
import type { FastifyInstance } from "fastify";
import { getAvailableImageModels } from "../generation/providers/registry.js";

export async function registerImageModelRoutes(app: FastifyInstance) {
  app.get("/api/image-models", async (request, reply) => {
    const models = getAvailableImageModels(
      (request.query as { imageTools?: string }).imageTools === "true",
    );

    const annotated = models.map((m): ImageModelInfo => {
      return {
        id: m.id,
        displayName: m.displayName,
        description: m.description,
        ...(m.iconUrl !== undefined ? { iconUrl: m.iconUrl } : {}),
        provider: m.provider,
        ...(m.providerId ? { providerId: m.providerId } : {}),
        ...(m.connectionId ? { connectionId: m.connectionId } : {}),
        ...(m.protocol ? { protocol: m.protocol } : {}),
        ...(m.model ? { model: m.model } : {}),
        ...(m.capabilityModel ? { capabilityModel: m.capabilityModel } : {}),
        ...(m.imageCapabilities
          ? { imageCapabilities: m.imageCapabilities }
          : {}),
      };
    });

    return reply.code(200).send({ models: annotated });
  });
}
