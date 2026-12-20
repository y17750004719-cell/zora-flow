import { type ViewerResponse, viewerResponseSchema } from "@zora/shared";

import type { LocalClient } from "../../database/admin.js";
import type { AuthenticatedUser } from "../../database/user.js";
import { structuredLogger } from "../../utils/structured-logger.js";
import { seedSystemSkills } from "./seed-system-skills.js";

export type ViewerService = {
  ensureViewer(user: AuthenticatedUser): Promise<ViewerResponse>;
};

export class BootstrapError extends Error {
  readonly code = "bootstrap_failed";
  readonly statusCode = 500;

  constructor(cause?: unknown) {
    super(
      "Unable to prepare local workspace. Check the local data directory and permissions.",
      { cause },
    );
  }
}

export function createViewerService(options: {
  getAdminClient: () => LocalClient;
  skillsRoot?: string | undefined;
}): ViewerService {
  let seeding: Promise<void> | undefined;
  return {
    async ensureViewer() {
      const { data, error } = await options
        .getAdminClient()
        .operation("bootstrap_local_viewer");
      if (error) {
        structuredLogger.error("viewer_bootstrap_failed", { error });
        throw new BootstrapError(error);
      }
      if (options.skillsRoot) {
        seeding ??= seedSystemSkills(
          options.getAdminClient().database,
          options.skillsRoot,
        ).catch((error) => {
          seeding = undefined;
          throw error;
        });
        await seeding;
      }
      return viewerResponseSchema.parse(data);
    },
  };
}
