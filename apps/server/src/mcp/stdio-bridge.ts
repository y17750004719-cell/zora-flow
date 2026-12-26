import { request as httpRequest } from "node:http";
import { createInterface } from "node:readline";

// MCP stdio uses one JSON-RPC message per line. Keep stdout protocol-only.
const endpoint = new URL(process.env.ZORA_MCP_URL ?? "");
if (
  endpoint.protocol !== "http:" ||
  endpoint.hostname !== "127.0.0.1" ||
  endpoint.pathname !== "/api/mcp/canvas" ||
  endpoint.username ||
  endpoint.password ||
  endpoint.search ||
  endpoint.hash ||
  !process.env.ZORA_MCP_TOKEN
) {
  throw new Error("Invalid canvas MCP bridge configuration");
}
const token = process.env.ZORA_MCP_TOKEN;
const lines = createInterface({
  input: process.stdin,
  crlfDelay: Number.POSITIVE_INFINITY,
});
for await (const line of lines) {
  let id: string | number | null | undefined;
  try {
    const message: unknown = JSON.parse(line);
    if (!message || typeof message !== "object" || Array.isArray(message))
      throw new Error("Invalid JSON-RPC message");
    const request = message as { id?: unknown };
    if (
      typeof request.id === "string" ||
      typeof request.id === "number" ||
      request.id === null
    )
      id = request.id;
    await new Promise<void>((resolve, reject) => {
      const req = httpRequest(
        endpoint,
        {
          method: "POST",
          timeout: 0,
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${token}`,
          },
        },
        (response) => {
          if (
            !response.statusCode ||
            response.statusCode < 200 ||
            response.statusCode >= 300
          ) {
            response.resume();
            reject(new Error("MCP HTTP error"));
            return;
          }
          response.setEncoding("utf8");
          let buffer = "";
          const sse =
            response.headers["content-type"]?.includes("text/event-stream");
          response.on("data", (chunk: string) => {
            buffer += chunk;
            if (sse) {
              const lines = buffer.split("\n");
              buffer = lines.pop() ?? "";
              for (const item of lines)
                if (item.startsWith("data:"))
                  process.stdout.write(`${item.slice(5).trimStart()}\n`);
            }
          });
          response.on("end", () => {
            if (!sse && buffer) process.stdout.write(`${buffer}\n`);
            resolve();
          });
          response.on("error", reject);
        },
      );
      req.on("error", reject);
      req.end(line);
    });
  } catch {
    if (id !== undefined)
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32603, message: "Canvas MCP bridge request failed" } })}\n`,
      );
    else process.stderr.write("Canvas MCP bridge request failed\n");
  }
}
