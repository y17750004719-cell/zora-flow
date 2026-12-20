import {
  LOCAL_USER_EMAIL,
  LOCAL_USER_ID,
  LOCAL_WORKSPACE_ID,
} from "@zora/shared";
import { describe, expect, it } from "vitest";
import { bootstrapViewer } from "../../../apps/server/src/database/operations.js";

describe("Zora local compatibility", () => {
  it("normalizes the legacy local email in place", () => {
    const state = {
      profiles: [
        {
          id: LOCAL_USER_ID,
          email: "local@loomic.app",
          display_name: "Local User",
        },
      ],
      workspaces: [
        {
          id: LOCAL_WORKSPACE_ID,
          name: "My Workspace",
          owner_user_id: LOCAL_USER_ID,
          type: "personal",
        },
      ],
    };
    const viewer = bootstrapViewer(state);
    expect(viewer.profile).toMatchObject({
      id: LOCAL_USER_ID,
      email: LOCAL_USER_EMAIL,
    });
    expect(state.profiles).toHaveLength(1);
    expect(state.profiles[0]?.id).toBe(LOCAL_USER_ID);
  });
});
