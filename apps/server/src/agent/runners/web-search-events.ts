// Adapted from stablyai/orca (MIT), commit 4182feee1eec6adb631e6157673b8d93bd1b4c80.
// Copyright (c) 2026 Lovecast Inc.
import { isLocalOrPrivateHost } from "../../providers/deepseek/deepseek-web-client.js";
export function sanitizeWebUrl(raw: unknown) {
  if (typeof raw !== "string" || raw.length > 2048) return undefined;
  try {
    const parsed = new URL(raw);
    if (
      !["http:", "https:"].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      isLocalOrPrivateHost(parsed.hostname)
    )
      return undefined;
    return { url: parsed.href, domain: parsed.hostname };
  } catch {
    return undefined;
  }
}

export function normalizeExternalBrandSource(id: string) {
  if (/antigravity/i.test(id)) return "Antigravity";
  if (/claude/i.test(id)) return "Claude";
  if (/codex/i.test(id)) return "Codex";
  if (/gemini/i.test(id)) return "Gemini";
  if (/opencode/i.test(id)) return "OpenCode";
  if (/copilot/i.test(id)) return "Copilot";
  return id
    .replace(/[^a-z0-9-]/gi, "")
    .slice(0, 40)
    .replace(/^./, (c) => c.toUpperCase());
}

export function classifyAcpWebTool(name?: string | null, kind?: string | null) {
  const normalized = name?.toLowerCase();
  if (
    [
      "web_search",
      "websearch",
      "search_web",
      "google_web_search",
      "web search",
    ].includes(normalized ?? "")
  )
    return { toolName: "web_search", actionType: "search" } as const;
  if (
    ["web_fetch", "webfetch", "read_url_content", "fetch_url"].includes(
      normalized ?? "",
    ) ||
    (!name && kind === "fetch")
  )
    return { toolName: "web_fetch", actionType: "open_page" } as const;
  return undefined;
}

export function extractBoundedWebResults(
  raw: unknown,
  redact: (s: string) => string,
) {
  let data = raw;
  if (typeof data === "string") {
    try {
      data = JSON.parse(data);
    } catch {
      return [];
    }
  }
  if (data && !Array.isArray(data) && typeof data === "object") {
    const obj = data as Record<string, unknown>;
    data = obj.results ?? obj.items ?? obj.links;
  }
  if (!Array.isArray(data)) return [];
  const seen = new Set<string>();
  return data
    .slice(0, 100)
    .flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const value = item as Record<string, unknown>;
      const link = sanitizeWebUrl(value.url);
      if (!link || seen.has(link.url)) return [];
      seen.add(link.url);
      const text = (key: string, limit: number) =>
        typeof value[key] === "string"
          ? redact(value[key] as string).slice(0, limit)
          : undefined;
      return [
        {
          url: link.url,
          title: text("title", 200) || link.domain,
          ...(text("snippet", 500) ? { snippet: text("snippet", 500) } : {}),
          ...(text("summary", 500) ? { summary: text("summary", 500) } : {}),
          ...(text("siteName", 200) ? { siteName: text("siteName", 200) } : {}),
          ...(text("date", 100) ? { date: text("date", 100) } : {}),
        },
      ];
    })
    .slice(0, 10);
}

export function extractAcpWebInput(
  raw: unknown,
  actionType: string,
  agentId: string,
  redact: (s: string) => string,
) {
  const obj =
    raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const read = (name: string) =>
    obj[name] ?? obj[name.charAt(0).toUpperCase() + name.slice(1)];
  const text = (name: string) =>
    typeof read(name) === "string"
      ? redact(read(name) as string).slice(0, 500)
      : undefined;
  const query = text("query");
  const pattern = text("pattern");
  const queryList = read("queries");
  const queries = Array.isArray(queryList)
    ? [
        ...new Set(
          queryList
            .filter((v): v is string => typeof v === "string")
            .map((v) => redact(v).slice(0, 500)),
        ),
      ].slice(0, 10)
    : [];
  return {
    actionType,
    source: normalizeExternalBrandSource(agentId),
    ...(query ? { query } : {}),
    ...(queries.length ? { queries } : {}),
    ...(pattern ? { pattern } : {}),
    ...sanitizeWebUrl(read("url")),
  };
}

export function normalizeCodexWebSearchItem(
  item: Record<string, unknown>,
  redact: (s: string) => string,
) {
  const action =
    item.action && typeof item.action === "object"
      ? (item.action as Record<string, unknown>)
      : {};
  const type = action.type;
  const actionType =
    type === "openPage" || type === "open_page"
      ? "open_page"
      : type === "findInPage" || type === "find_in_page"
        ? "find_in_page"
        : type === "other"
          ? "other"
          : "search";
  const input = extractAcpWebInput(
    { ...action, query: item.query || action.query },
    actionType,
    "codex",
    redact,
  );
  const results = extractBoundedWebResults(item.results, redact);
  return {
    input,
    output: {
      ...input,
      ...(results.length ? { results, resultCount: results.length } : {}),
    },
  };
}

export function isCodexWebSearchUnsupportedError(error?: {
  codexErrorInfo?: unknown;
  message?: unknown;
  additionalDetails?: unknown;
}) {
  const info = error?.codexErrorInfo;
  if (typeof info === "string" && !["badRequest", "other"].includes(info))
    return false;
  if (info && typeof info === "object") {
    const status = (
      info as { httpConnectionFailed?: { httpStatusCode?: number } }
    ).httpConnectionFailed?.httpStatusCode;
    if (![400, 422, 501].includes(status ?? 0)) return false;
  }
  const text = `${error?.message ?? ""} ${error?.additionalDetails ?? ""}`;
  return /(?:web_search|external_web_access|web search).{0,120}(?:not supported|unsupported|unknown|invalid|disabled|unavailable|disallowed)|(?:unsupported|unknown)\s+(?:tool(?:\s+type)?|variant).{0,80}web_search/i.test(
    text,
  );
}
