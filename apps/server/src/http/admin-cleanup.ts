import { timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { requireAuth } from "./route-helpers.js";

import type { LocalClient } from "../database/admin.js";
import type { RequestAuthenticator } from "../database/user.js";
import { cleanupOrphanedCanvasFiles } from "../features/canvas/canvas-file-cleanup.js";
import { structuredLogger } from "../utils/structured-logger.js";

export function registerAdminCleanupRoutes(
  app: FastifyInstance,
  options: {
    auth: RequestAuthenticator;
    getAdminClient: () => LocalClient;
    adminToken?: string;
    localStorageRoot?: string;
  },
) {
  app.post("/api/admin/cleanup-storage", async (request, reply) => {
    if (!options.adminToken) {
      return reply
        .code(503)
        .send({ success: false, message: "Manual cleanup is disabled." });
    }
    const user = await requireAuth(options.auth, request, reply, {
      success: false,
      message: "Authentication required.",
    });
    if (!user) return reply;
    // Local authentication alone grants no administrative access.
    const token =
      request.headers["x-zora-admin-token"] ??
      request.headers["x-loomic-admin-token"];
    const expected = Buffer.from(options.adminToken);
    const supplied = Buffer.from(typeof token === "string" ? token : "");
    if (
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    ) {
      return reply
        .code(403)
        .send({ success: false, message: "Admin token required." });
    }

    structuredLogger.info("admin_cleanup_triggered", { userId: user.id });
    const startedAt = Date.now();
    try {
      const result = await cleanupOrphanedCanvasFiles(
        options.getAdminClient(),
        options.localStorageRoot,
      );
      const response = {
        success: true,
        ...result,
        pending: result.markedForDeletion - result.deleted,
        failed: 0,
        duration: Date.now() - startedAt,
      };
      structuredLogger.info("admin_cleanup_completed", {
        userId: user.id,
        ...response,
      });
      return reply.send(response);
    } catch (error) {
      structuredLogger.error("admin_cleanup_failed", {
        userId: user.id,
        error,
      });
      return reply
        .code(500)
        .send({ success: false, message: "Storage cleanup failed." });
    }
  });
}
