import {
  type OpenPencilStatusResponse,
  openPencilStatusResponseSchema,
} from "@zora/shared";
import type { FastifyInstance } from "fastify";

export function registerOpenPencilRoutes(
  app: FastifyInstance,
  status: OpenPencilStatusResponse,
) {
  app.get("/api/editors/open-pencil/status", async (_request, reply) => {
    return reply
      .header("Cache-Control", "no-store")
      .send(openPencilStatusResponseSchema.parse(status));
  });
}
