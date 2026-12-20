import type { FastifyInstance, FastifyReply } from "fastify";
import { requireAuth, sendDomainError } from "./route-helpers.js";

import {
  marketplaceInstallRequestSchema,
  skillDetailResponseSchema,
} from "@zora/shared";

import {
  MarketplaceError,
  getMarketplaceDetail,
  searchMarketplace,
} from "../features/skills/marketplace-service.js";

import type { RequestAuthenticator } from "../database/user.js";
import {
  type SkillService,
  SkillServiceError,
} from "../features/skills/skill-service.js";

export async function registerMarketplaceRoutes(
  app: FastifyInstance,
  options: {
    auth: RequestAuthenticator;
    skillService: SkillService;
  },
) {
  // GET /api/skills/marketplace/search — search skills.sh via npm registry
  app.get("/api/skills/marketplace/search", async (request, reply) => {
    try {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;

      const {
        q = "",
        page = "1",
        limit = "20",
      } = request.query as Record<string, string>;
      const result = await searchMarketplace(
        q,
        Number.parseInt(page, 10),
        Number.parseInt(limit, 10),
      );
      return reply.code(200).send(result);
    } catch (error) {
      if (error instanceof MarketplaceError) {
        return sendError(
          reply,
          "marketplace_search_failed",
          error.message,
          502,
        );
      }
      request.log.error({ err: error }, "marketplace search error");
      return sendError(
        reply,
        "marketplace_search_failed",
        "Marketplace search failed.",
      );
    }
  });

  // GET /api/skills/marketplace/detail — get package detail from npm registry
  app.get("/api/skills/marketplace/detail", async (request, reply) => {
    try {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;

      const { name } = request.query as { name?: string };
      if (!name) {
        return sendDomainError(reply, 400, {
          code: "marketplace_detail_failed",
          message: "Package name is required (use ?name=package-name)",
        });
      }
      const detail = await getMarketplaceDetail(name);
      return reply.code(200).send(detail);
    } catch (error) {
      if (error instanceof MarketplaceError) {
        const status = error.code === "package_not_found" ? 404 : 502;
        return sendError(
          reply,
          "marketplace_detail_failed",
          error.message,
          status,
        );
      }
      request.log.error({ err: error }, "marketplace detail error");
      return sendError(
        reply,
        "marketplace_detail_failed",
        "Failed to fetch package detail.",
      );
    }
  });

  // POST /api/skills/marketplace/install — install a skill from skills.sh
  app.post("/api/skills/marketplace/install", async (request, reply) => {
    try {
      const user = await requireAuth(options.auth, request, reply);
      if (!user) return reply;

      const { packageName } = marketplaceInstallRequestSchema.parse(
        request.body,
      );
      const skill = await options.skillService.importMarketplace(
        user,
        packageName,
      );
      return reply.code(201).send(skillDetailResponseSchema.parse({ skill }));
    } catch (error) {
      if (error instanceof SkillServiceError)
        return sendError(
          reply,
          "marketplace_install_failed",
          error.message,
          error.statusCode,
        );
      if (
        error instanceof Error &&
        error.name === "ZodError" &&
        "issues" in error
      )
        return reply
          .code(400)
          .send({ issues: error.issues, message: "Invalid request body" });
      if (error instanceof MarketplaceError) {
        return sendError(
          reply,
          "marketplace_install_failed",
          error.message,
          502,
        );
      }
      request.log.error({ err: error }, "marketplace install error");
      return sendError(
        reply,
        "marketplace_install_failed",
        "Failed to install marketplace skill.",
      );
    }
  });
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function sendError(
  reply: FastifyReply,
  code: string,
  message: string,
  statusCode = 500,
) {
  return sendDomainError(reply, statusCode, { code, message });
}
