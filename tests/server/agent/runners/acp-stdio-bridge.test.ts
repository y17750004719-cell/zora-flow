import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  canvasMcpServer,
  withAbsoluteMcpCommands,
} from "../../../../apps/server/src/agent/runners/acp/mcp-attach.js";

describe("canvas MCP stdio bridge", () => {
  it("forwards requests and notifications with the run token", async () => {
    const seen: { authorization: string | undefined; body: string }[] = [];
    const server = createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      seen.push({ authorization: req.headers.authorization, body });
      const message = JSON.parse(body);
      if (message.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          result: { ok: true },
        }),
      );
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("missing test port");
    const bridge = canvasMcpServer(
      {
        url: `http://127.0.0.1:${address.port}/api/mcp/canvas`,
        token: "synthetic-token",
      },
      false,
      fileURLToPath(
        new URL(
          "../../../../apps/server/src/mcp/stdio-bridge.ts",
          import.meta.url,
        ),
      ),
    );
    if (!("command" in bridge)) throw new Error("missing stdio command");
    const child = spawn(bridge.command, bridge.args, {
      env: {
        ...process.env,
        ...Object.fromEntries(
          bridge.env.map(({ name, value }) => [name, value]),
        ),
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let output = "";
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stdin.end(
      '{"jsonrpc":"2.0","method":"notifications/initialized"}\n{"jsonrpc":"2.0","id":7,"method":"tools/list"}\n',
    );
    try {
      const [code] = await once(child, "close");
      expect(code, stderr.replaceAll("synthetic-token", "[redacted]")).toBe(0);
      expect(seen).toHaveLength(2);
      expect(
        seen.every((entry) => entry.authorization === "Bearer synthetic-token"),
      ).toBe(true);
      expect(JSON.parse(output)).toEqual({
        jsonrpc: "2.0",
        id: 7,
        result: { ok: true },
      });
      expect(output).not.toContain("synthetic-token");
    } finally {
      server.close();
    }
  });
});

it("constructs HTTP or absolute stdio MCP configuration", async () => {
  const canvas = {
    url: "http://127.0.0.1:3001/api/mcp/canvas",
    token: "synthetic",
  };
  expect(canvasMcpServer(canvas, true, "/tmp/bridge.ts")).toMatchObject({
    type: "http",
    name: "zora_canvas",
  });
  const stdio = canvasMcpServer(canvas, false, "/tmp/bridge.ts");
  expect(canvasMcpServer(canvas, false, "/tmp/bridge.js")).toMatchObject({
    args: ["/tmp/bridge.js"],
  });
  expect(await withAbsoluteMcpCommands([stdio], {}, process.cwd())).toEqual([
    stdio,
  ]);
  const resolved = await withAbsoluteMcpCommands(
    [{ name: "test", command: "node", args: [], env: [] }],
    { PATH: process.execPath.slice(0, process.execPath.lastIndexOf("/")) },
    process.cwd(),
  );
  expect(resolved).toHaveLength(1);
  expect(resolved[0]).toMatchObject({ command: process.execPath });
});

it("forwards delayed SSE notifications and the final response", async () => {
  const server = createServer(async (req, res) => {
    for await (const _chunk of req) {
      /* consume request */
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(
      ': keep-alive\n\nevent: message\ndata: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":1}}\n\n',
    );
    setTimeout(
      () =>
        res.end(
          'event: message\ndata: {"jsonrpc":"2.0","id":7,"result":{"ok":true}}\n\n',
        ),
      1100,
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("missing test port");
  const bridge = canvasMcpServer(
    {
      url: `http://127.0.0.1:${address.port}/api/mcp/canvas`,
      token: "synthetic",
    },
    false,
    fileURLToPath(
      new URL(
        "../../../../apps/server/src/mcp/stdio-bridge.ts",
        import.meta.url,
      ),
    ),
  );
  if (!("command" in bridge)) throw new Error("missing stdio command");
  const child = spawn(bridge.command, bridge.args, {
    env: {
      ...process.env,
      ...Object.fromEntries(bridge.env.map(({ name, value }) => [name, value])),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stdin.end('{"jsonrpc":"2.0","id":7,"method":"tools/call"}\n');
  try {
    expect((await once(child, "close"))[0]).toBe(0);
    const messages = output
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(messages).toEqual([
      {
        jsonrpc: "2.0",
        method: "notifications/progress",
        params: { progress: 1 },
      },
      { jsonrpc: "2.0", id: 7, result: { ok: true } },
    ]);
  } finally {
    server.close();
  }
});
