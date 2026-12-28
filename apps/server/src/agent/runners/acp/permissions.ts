// Adapted from stablyai/orca src/main/acp/protocol/acp-permission-requests.ts
// Source revision: d79403de. MIT License, Copyright (c) 2026 Lovecast Inc.
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { z } from "zod";
import { classifyAcpWebTool, sanitizeWebUrl } from "../web-search-events.js";
import { workspaceWritePath } from "./workspace-write-path.js";

const permissionRequest = z.looseObject({
  sessionId: z.string().min(1),
  toolCall: z.looseObject({ toolCallId: z.string().min(1) }),
  options: z.array(
    z.looseObject({ optionId: z.string().min(1), kind: z.string() }),
  ),
});

/** Only select an offered one-shot option. Missing or malformed requests fail closed. */
export function answerPermission(request: unknown, allowed: boolean) {
  const parsed = permissionRequest.safeParse(request);
  if (!parsed.success) return { outcome: { outcome: "cancelled" as const } };
  const options = parsed.data.options;
  const option = allowed
    ? options.find((value) => value.kind === "allow_once")
    : (options.find((value) => value.kind === "reject_once") ??
      options.find((value) => value.kind === "reject_always"));
  return option
    ? { outcome: { outcome: "selected" as const, optionId: option.optionId } }
    : { outcome: { outcome: "cancelled" as const } };
}

/** Resolve both sides on every operation; callers must still guard the actual I/O. */
export async function pathWithinWorkspace(
  workspace: string,
  target: string,
): Promise<boolean> {
  if (!isAbsolute(workspace) || !isAbsolute(target)) return false;
  try {
    const [root, path] = await Promise.all([
      realpath(workspace),
      realpath(target),
    ]);
    const rel = relative(root, path);
    return (
      rel === "" ||
      (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`))
    );
  } catch {
    return false;
  }
}

/** Never infer canvas access from a display title or an unscoped tool name. */
export async function allowAcpPermission(
  request: unknown,
  workspace?: string,
): Promise<boolean> {
  const parsed = z
    .object({
      toolCall: z.looseObject({
        name: z.string().nullable().optional(),
        kind: z.string().nullable().optional(),
        locations: z
          .array(z.object({ path: z.string() }))
          .nullable()
          .optional(),
      }),
    })
    .safeParse(request);
  if (!parsed.success) return false;
  const tool = parsed.data.toolCall;
  if (tool.name && /^mcp__zora_canvas__[a-z][a-z0-9_]*$/.test(tool.name))
    return true;
  const webTool = classifyAcpWebTool(tool.name, tool.kind);
  if (webTool && tool.kind && !["search", "fetch", "other"].includes(tool.kind))
    return false;
  if (webTool && !tool.locations?.length) {
    const seen = new WeakSet<object>();
    const safe = (value: unknown, key = "", depth = 0): boolean => {
      if (depth > 32) return false;
      if (typeof value === "string") {
        const urlKey = /(?:url|uri|href|target|link|endpoint)/i.test(key);
        if (urlKey) return !!sanitizeWebUrl(value);
        if (/\b(?:file|data|javascript|vbscript|blob)\s*:/i.test(value))
          return false;
        const matches = value.match(/[a-z][a-z0-9+.-]*:\/\/[^\s<>"']*/gi) ?? [];
        return matches.every((match) => !!sanitizeWebUrl(match));
      }
      if (!value || typeof value !== "object")
        return (
          !/(?:url|uri|href|target|link|endpoint)/i.test(key) || value == null
        );
      if (seen.has(value)) return false;
      seen.add(value);
      return Object.entries(value).every(([k, v]) =>
        safe(v, Array.isArray(value) ? key : k, depth + 1),
      );
    };
    return safe(tool.rawInput);
  }
  if (!workspace || !tool.locations?.length || tool.kind === "execute")
    return false;
  const checks = await Promise.all(
    tool.locations.map(async ({ path }) => {
      if (tool.kind === "edit") {
        try {
          await workspaceWritePath(workspace, path, false);
          return true;
        } catch {
          return false;
        }
      }
      return pathWithinWorkspace(workspace, path);
    }),
  );
  return checks.every(Boolean);
}
