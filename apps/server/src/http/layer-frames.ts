import {
  layerCompositeRequestSchema,
  layerCompositeResponseSchema,
} from "@zora/shared";
import type { FastifyInstance } from "fastify";
import { ZodError } from "zod";
import type { ServerEnv } from "../config/env.js";
import type { LocalClient, RequestAuthenticator } from "../database/user.js";
import type { ViewerService } from "../features/bootstrap/ensure-user-foundation.js";
import {
  type JobService,
  JobServiceError,
} from "../features/jobs/job-service.js";
import { layerFrameAssets } from "../features/jobs/layer-frame-assets.js";
import { compositeLayerFrame } from "../features/jobs/layer-frame-composite.js";
import { requireAuth } from "./route-helpers.js";

export async function registerLayerFrameRoutes(
  app: FastifyInstance,
  options: {
    auth: RequestAuthenticator;
    env: ServerEnv;
    createUserClient: (token: string) => LocalClient;
    viewerService: ViewerService;
  },
) {
  app.post("/api/layer-frames/composite", async (request, reply) => {
    try {
      const user = await requireAuth(options.auth, request, reply, {
        message: "请先登录。",
      });
      if (!user) return reply;
      const input = layerCompositeRequestSchema.parse(request.body);
      const { workspace } = await options.viewerService.ensureViewer(user);
      const assets = layerFrameAssets(
        options.createUserClient(user.accessToken),
        options.env,
        {
          workspaceId: workspace.id,
          userId: user.id,
        },
      );
      return layerCompositeResponseSchema.parse(
        await compositeLayerFrame(assets, input),
      );
    } catch (error) {
      if (error instanceof ZodError)
        return reply.code(400).send({ message: "图层画板参数无效。" });
      if (error instanceof JobServiceError)
        return reply
          .code(error.statusCode)
          .send({ error: { code: error.code, message: error.message } });
      throw error;
    }
  });
}
