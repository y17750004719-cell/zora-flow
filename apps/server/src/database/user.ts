import { LOCAL_USER_EMAIL, LOCAL_USER_ID, LOCAL_USER_NAME } from "@zora/shared";
import type { FastifyRequest } from "fastify";
export type { LocalClient } from "./repositories.js";

export type AuthenticatedUser = {
  accessToken: string;
  email: string;
  id: string;
  userMetadata: Record<string, unknown>;
};
export type RequestAuthenticator = {
  authenticate(
    request: Pick<FastifyRequest, "headers">,
  ): Promise<AuthenticatedUser | null>;
};

export function createLocalRequestAuthenticator(): RequestAuthenticator {
  return {
    async authenticate() {
      return {
        id: LOCAL_USER_ID,
        email: LOCAL_USER_EMAIL,
        accessToken: "local",
        userMetadata: { display_name: LOCAL_USER_NAME, local: true },
      };
    },
  };
}
