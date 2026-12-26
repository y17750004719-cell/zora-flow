// Adapted from stablyai/orca src/main/acp/launch/acp-mcp-server.ts
// Source revision: d79403de. MIT License, Copyright (c) 2026 Lovecast Inc.
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { createRequire } from "node:module";
import { delimiter, isAbsolute, resolve } from "node:path";

type Pair = { name: string; value: string };
export type AcpMcpServer =
  | { type: "http"; name: string; url: string; headers: Pair[] }
  | { name: string; command: string; args: string[]; env: Pair[] };

/** Resolve commands against the environment actually passed to the MCP child. */
export async function withAbsoluteMcpCommands(
  servers: readonly AcpMcpServer[],
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): Promise<AcpMcpServer[]> {
  const result: AcpMcpServer[] = [];
  for (const server of servers) {
    if (!("command" in server)) {
      result.push(server);
      continue;
    }
    const ownPath = server.env.find(({ name }) =>
      process.platform === "win32"
        ? name.toLowerCase() === "path"
        : name === "PATH",
    )?.value;
    const command = server.command;
    const candidates = isAbsolute(command)
      ? [command]
      : /[\\/]/.test(command)
        ? [resolve(cwd, command)]
        : (ownPath ?? env.PATH ?? "")
            .split(delimiter)
            .map((entry) => resolve(cwd, entry || ".", command));
    let found: string | undefined;
    for (const candidate of candidates) {
      try {
        await access(candidate, constants.X_OK);
        found = candidate;
        break;
      } catch {
        /* Try the next PATH entry. */
      }
    }
    if (found) result.push({ ...server, command: found });
    else
      console.warn(
        `[acp] MCP server ${server.name} omitted: executable not found`,
      );
  }
  return result;
}

export function canvasMcpServer(
  canvas: { url: string; token: string },
  http: boolean,
  bridgePath: string,
): AcpMcpServer {
  if (http)
    return {
      type: "http",
      name: "zora_canvas",
      url: canvas.url,
      headers: [{ name: "Authorization", value: `Bearer ${canvas.token}` }],
    };
  return {
    name: "zora_canvas",
    command: process.execPath,
    args: bridgePath.endsWith(".ts")
      ? ["--import", createRequire(import.meta.url).resolve("tsx"), bridgePath]
      : [bridgePath],
    env: [
      { name: "ZORA_MCP_URL", value: canvas.url },
      { name: "ZORA_MCP_TOKEN", value: canvas.token },
    ],
  };
}
