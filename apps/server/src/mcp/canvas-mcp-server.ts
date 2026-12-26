import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { McpRunBridgeRegistry } from "./mcp-run-bridge.js";

const loopback = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const rpc = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});
const call = z.object({
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).default({}),
});
const protocolVersions = ["2025-11-25", "2025-06-18", "2025-03-26"];

export function registerCanvasMcpServer(
  app: FastifyInstance,
  bridge: McpRunBridgeRegistry,
) {
  app.route({
    method: ["GET", "POST", "DELETE"],
    url: "/api/mcp/canvas",
    onRequest(request, reply, done) {
      if (
        !loopback.has(request.raw.socket.remoteAddress ?? "") ||
        request.headers.origin !== undefined
      ) {
        void reply.code(403).send();
        return;
      }
      if (!bridge.authenticate(request.headers.authorization)) {
        void reply.header("WWW-Authenticate", "Bearer").code(401).send();
        return;
      }
      done();
    },
    async handler(request, reply) {
      const run = bridge.authenticate(request.headers.authorization);
      if (!run) return reply.code(401).send();
      if (request.method === "GET" || request.method === "HEAD") {
        return reply.header("Allow", "POST, DELETE").code(405).send();
      }
      if (request.method === "DELETE") return reply.code(204).send();
      const parsed = rpc.safeParse(request.body);
      const id = parsed.data?.id ?? null;
      const fail = (code: number, message: string) =>
        reply.send({ jsonrpc: "2.0", id, error: { code, message } });
      if (!parsed.success) return fail(-32600, "Invalid Request");
      const { method, params } = parsed.data;
      if (id === null) return reply.code(202).send();
      const respond = (result: unknown) =>
        reply.send({ jsonrpc: "2.0", id, result });
      switch (method) {
        case "initialize":
          return respond({
            protocolVersion:
              protocolVersions.find(
                (version) => version === params?.protocolVersion,
              ) ?? protocolVersions[0],
            capabilities: { tools: {} },
            serverInfo: { name: "zora_canvas", version: "1.0.0" },
          });
        case "ping":
          return respond({});
        case "tools/list":
          return respond({ tools: run.tools.list });
        case "tools/call": {
          const input = call.safeParse(params);
          if (
            !input.success ||
            !run.tools.list.some((tool) => tool.name === input.data.name)
          ) {
            return fail(-32602, "Invalid tool or arguments");
          }
          request.raw.setTimeout?.(0);
          const meta = params?._meta as
            | { progressToken?: string | number }
            | undefined;
          const progressToken = meta?.progressToken;
          if (
            request.headers.accept?.includes("text/event-stream") &&
            (input.data.name === "ask_user" || progressToken !== undefined)
          ) {
            reply.hijack();
            reply.raw.writeHead(200, {
              "content-type": "text/event-stream",
              "cache-control": "no-cache",
              connection: "keep-alive",
            });
            reply.raw.write(": connected\n\n");
            let progress = 0;
            const timer = setInterval(() => {
              reply.raw.write(": keep-alive\n\n");
              if (progressToken !== undefined)
                reply.raw.write(
                  `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken, progress: ++progress } })}\n\n`,
                );
            }, 15_000);
            timer.unref();
            try {
              const result = await run.tools.call(
                input.data.name,
                input.data.arguments,
              );
              reply.raw.write(
                `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, result })}\n\n`,
              );
            } catch {
              reply.raw.write(
                `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32603, message: "Tool call failed" } })}\n\n`,
              );
            } finally {
              clearInterval(timer);
              reply.raw.end();
            }
            return reply;
          }
          return respond(
            await run.tools.call(input.data.name, input.data.arguments),
          );
        }
        default:
          return fail(-32601, "Method not found");
      }
    },
  });
}
