import { LOCAL_USER_ID } from "@zora/shared";
import { expect, it } from "vitest";
import { loadServerEnv } from "../../../apps/server/src/config/env.js";
import { createLocalRequestAuthenticator } from "../../../apps/server/src/database/user.js";
import { createLocalClientFactory } from "../../../apps/server/src/local-client.js";

it.each([undefined, "Bearer stale-session", "Basic ignored"])(
  "returns the fixed local user with authorization %s",
  async (authorization) => {
    expect(
      await createLocalRequestAuthenticator().authenticate({
        headers: { authorization },
      }),
    ).toMatchObject({ id: LOCAL_USER_ID, accessToken: "local" });
  },
);
it("reuses a file client without credentials", () => {
  const factory = createLocalClientFactory(loadServerEnv({}, {}));
  expect(factory("local")).toBe(factory("stale-session"));
});
