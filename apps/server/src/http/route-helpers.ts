import {
  applicationErrorResponseSchema,
  unauthenticatedErrorResponseSchema,
} from "@zora/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { RequestAuthenticator } from "../database/user.js";

export function sendUnauthorized(reply: FastifyReply) {
  return reply.code(401).send(
    unauthenticatedErrorResponseSchema.parse({
      error: {
        code: "unauthorized",
        message: "Missing or invalid bearer token.",
      },
    }),
  );
}

export async function requireAuth(
  auth: RequestAuthenticator,
  request: FastifyRequest,
  reply: FastifyReply,
  failureBody?: object,
) {
  const user = await auth.authenticate(request);
  if (!user) {
    if (failureBody) reply.code(401).send(failureBody);
    else sendUnauthorized(reply);
  }
  return user;
}

export function isZodError(
  error: unknown,
): error is { issues: unknown[]; name: string } {
  return (
    error instanceof Error &&
    error.name === "ZodError" &&
    "issues" in error &&
    Array.isArray(error.issues)
  );
}

export function sendDomainError(
  reply: FastifyReply,
  status: number,
  error: { code: string; message: string },
) {
  return reply
    .code(status)
    .send(applicationErrorResponseSchema.parse({ error }));
}
