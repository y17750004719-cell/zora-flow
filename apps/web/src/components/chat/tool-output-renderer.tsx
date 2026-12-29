// Adapted from stablyai/orca, commit 4182feee1eec6adb631e6157673b8d93bd1b4c80 (MIT), Copyright (c) 2026 Lovecast Inc.
import { imageSearchOutputSchema, linkPreviewOutputSchema } from "@zora/shared";
import { localMediaUrl } from "../../lib/local-media-url";
import { MarkdownRenderer } from "./markdown-renderer";
import { sanitizeToolText } from "./tool-sanitize";
import {
  formatParamName,
  getToolConfig,
  resolveWebToolAction,
  safeHttpUrl,
} from "./utils";

type BrandKitData = {
  kit_name?: string;
  design_guidance?: string;
  colors?: { name?: string; hex?: string; role?: string | null }[];
  fonts?: {
    name?: string;
    family?: string;
    weight?: string;
    role?: string | null;
  }[];
  logos?: { name?: string; url?: string; role?: string | null }[];
  images?: { name?: string; url?: string; role?: string | null }[];
};

type WebSearchResult = {
  title: string;
  url: string;
  snippet: string;
  summary: string;
  rerank_score: number;
  authority: number;
  site_name: string;
  site_icon?: string;
  date?: string;
};

type WebSearchData = {
  result_count: number;
  results: WebSearchResult[];
  summary: string;
};

type WebFetchData = {
  title: string;
  url: string;
  content: string;
  content_length: number;
};

function sanitizeToolValue(
  value: unknown,
  seen = new WeakSet<object>(),
): unknown {
  if (typeof value === "string") return sanitizeToolText(value);
  if (!value || typeof value !== "object") return value;
  if (seen.has(value)) return "[已隐藏]";
  seen.add(value);
  if (Array.isArray(value))
    return value.map((item) => sanitizeToolValue(item, seen));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      /^(?:api[_-]?key|(?:access[_-]?)?token|authorization|secret|password)$/i.test(
        key,
      )
        ? "[已隐藏]"
        : sanitizeToolValue(item, seen),
    ]),
  );
}

type ToolOutputProps = {
  output: Record<string, unknown>;
  toolName: string;
  input?: Record<string, unknown> | undefined;
  outputSummary?: string | undefined;
  failed?: boolean | undefined;
};
export function ToolOutputRenderer(props: ToolOutputProps) {
  const output = sanitizeToolValue(props.output) as Record<string, unknown>;
  const input = props.input
    ? (sanitizeToolValue(props.input) as Record<string, unknown>)
    : undefined;
  const outputSummary = props.outputSummary
    ? String(sanitizeToolValue(props.outputSummary))
    : undefined;
  return (
    <SafeToolOutputRenderer
      {...props}
      output={output}
      input={input}
      outputSummary={outputSummary}
    />
  );
}

function SafeToolOutputRenderer({
  output,
  toolName,
  input,
  outputSummary,
  failed,
}: ToolOutputProps) {
  const web = resolveWebToolAction(toolName, input, output);
  if (
    web &&
    (input?.actionType ||
      output.actionType ||
      failed ||
      output.error ||
      (input && !Object.keys(output).length))
  ) {
    const data = { ...input, ...output };
    const results = Array.isArray(data.results) ? data.results : [];
    const url =
      typeof data.url === "string" ? safeHttpUrl(data.url) : undefined;
    const queries = Array.isArray(data.queries)
      ? data.queries.filter(
          (q): q is string => typeof q === "string" && q !== data.query,
        )
      : [];
    return (
      <div className="space-y-2.5 rounded-lg border border-border/60 bg-muted/30 p-2.5 text-foreground">
        <div className="flex gap-2">
          <span>{web.label}</span>
          {web.source && (
            <span className="rounded bg-muted px-1.5 py-0.5 text-[10px]">
              {web.source}
            </span>
          )}
          {results.length > 0 && <span>{results.length} 条结果</span>}
        </div>
        {web.query && <div>查询词：{web.query}</div>}
        {queries.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {queries.map((query) => (
              <span key={query} className="mr-1 rounded bg-muted px-1.5 py-0.5">
                {query}
              </span>
            ))}
          </div>
        )}
        {web.url && (
          <div>
            目标网页：
            {url ? (
              <a
                href={url}
                target="_blank"
                rel="noopener noreferrer"
                className="break-all underline"
              >
                {url}
              </a>
            ) : (
              web.url
            )}
          </div>
        )}
        {web.pattern && <div>查找词：{web.pattern}</div>}
        {(failed || typeof data.error === "string") && (
          <div className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2">
            {typeof data.error === "string"
              ? data.error
              : (outputSummary ?? "联网搜索失败，请稍后重试。")}
          </div>
        )}
        {results.map((item, index) => {
          if (!item || typeof item !== "object") return null;
          const result = item as Record<string, unknown>;
          const href =
            typeof result.url === "string"
              ? safeHttpUrl(result.url)
              : undefined;
          return (
            <div key={href ?? index}>
              {href ? (
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="break-all underline"
                >
                  {String(result.title ?? new URL(href).hostname)}
                </a>
              ) : (
                <span>{String(result.title ?? "")}</span>
              )}
              {href && (
                <p className="break-all text-muted-foreground">
                  {new URL(href).hostname}
                </p>
              )}
              {typeof result.summary === "string" ? (
                <p>{result.summary}</p>
              ) : typeof result.snippet === "string" ? (
                <p>{result.snippet}</p>
              ) : null}
              {typeof result.siteName === "string" && (
                <span>{result.siteName} </span>
              )}
              {typeof result.date === "string" && <span>{result.date}</span>}
            </div>
          );
        })}
        {typeof data.content === "string" && (
          <div>
            {data.content.slice(0, 300)}
            {data.content.length > 300 && (
              <details>
                <summary className="cursor-pointer text-xs font-medium underline-offset-2 hover:underline">
                  展开全文
                </summary>
                {data.content}
              </details>
            )}
            <p>{data.content.length} 字符</p>
          </div>
        )}
        {typeof data.summary === "string" &&
          !results.length &&
          !data.content && <p>{data.summary}</p>}
      </div>
    );
  }
  if (toolName === "image_search" || toolName === "link_preview") {
    const parsed = (
      toolName === "image_search"
        ? imageSearchOutputSchema
        : linkPreviewOutputSchema
    ).safeParse(output);
    if (parsed.success) {
      const data = parsed.data;
      const links = data.images.map((image) => ({
        id: image.id,
        title: image.title,
        url: image.sourceUrl,
      }));
      if ("url" in data)
        links.unshift({
          id: "original-page",
          title: data.title,
          url: data.finalUrl ?? data.url,
        });
      return (
        <div className="space-y-2">
          <p>{data.summary}</p>
          <p>
            {"provider" in data && data.provider}{" "}
            {"cached" in data && data.cached ? "缓存结果" : ""}{" "}
            {data.degraded ? "已降级" : ""}
          </p>
          <ul>
            {links.map((link) => {
              const href = link.url && safeHttpUrl(link.url);
              return href ? (
                <li key={link.id}>
                  <a
                    href={href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="break-words underline underline-offset-2"
                  >
                    {link.title || new URL(href).hostname}
                  </a>
                </li>
              ) : null;
            })}
          </ul>
        </div>
      );
    }
  }
  if (toolName === "get_brand_kit" && isBrandKitOutput(output)) {
    return <BrandKitOutput data={output} />;
  }
  if (toolName === "web_search" && isWebSearchOutput(output)) {
    return <WebSearchOutput data={output} />;
  }
  if (toolName === "web_fetch" && isWebFetchOutput(output)) {
    return <WebFetchOutput data={output} />;
  }

  const entries = Object.entries(output);
  if (
    entries.length > 0 &&
    entries.every(
      ([, value]) =>
        value == null || ["string", "number", "boolean"].includes(typeof value),
    )
  ) {
    return (
      <div>
        <div className="mb-2 text-xs font-medium text-muted-foreground">
          输出
        </div>
        <div className="space-y-2">
          {entries.map(([key, value]) => (
            <div key={key} className="rounded-lg bg-muted px-3 py-2">
              <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                {formatParamName(key)}
              </div>
              <div className="mt-0.5 whitespace-pre-wrap break-words text-sm text-foreground">
                {value == null ? "—" : String(value)}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-2 text-xs font-medium text-muted-foreground">输出</div>
      <div className="max-h-[360px] overflow-auto rounded-xl bg-muted px-4 py-3">
        <pre className="whitespace-pre-wrap break-all font-mono text-[12px] leading-5 text-muted-foreground">
          {JSON.stringify(output, null, 2)}
        </pre>
      </div>
    </div>
  );
}

function isWebSearchOutput(
  output: Record<string, unknown>,
): output is WebSearchData {
  return (
    typeof output.result_count === "number" &&
    typeof output.summary === "string" &&
    Array.isArray(output.results) &&
    output.results.every(
      (result) =>
        isRecord(result) &&
        typeof result.title === "string" &&
        typeof result.url === "string" &&
        typeof result.snippet === "string" &&
        typeof result.summary === "string" &&
        typeof result.rerank_score === "number" &&
        typeof result.authority === "number" &&
        typeof result.site_name === "string" &&
        (result.site_icon === undefined ||
          typeof result.site_icon === "string"),
    )
  );
}

function isWebFetchOutput(
  output: Record<string, unknown>,
): output is WebFetchData {
  return (
    typeof output.title === "string" &&
    typeof output.url === "string" &&
    typeof output.content === "string" &&
    typeof output.content_length === "number"
  );
}

function WebSearchOutput({ data }: { data: WebSearchData }) {
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted-foreground">{data.summary}</p>
      <ol className="divide-y divide-border">
        {data.results.map((result, index) => {
          const href = safeHttpUrl(result.url);
          return (
            <li
              key={`${result.url}-${index}`}
              className="min-w-0 py-3 first:pt-0 last:pb-0"
            >
              <div className="flex min-w-0 items-start gap-2">
                {result.site_icon && safeHttpUrl(result.site_icon) && (
                  <img
                    src={safeHttpUrl(result.site_icon)}
                    alt=""
                    width={16}
                    height={16}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                    className="mt-0.5 size-4 shrink-0 object-contain"
                  />
                )}
                <div className="min-w-0 flex-1">
                  {href ? (
                    <a
                      href={href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="break-words text-sm font-medium text-foreground underline-offset-2 hover:underline"
                    >
                      {result.title || result.site_name || href}
                    </a>
                  ) : (
                    <span className="break-words text-sm font-medium text-foreground">
                      {result.title || result.site_name || result.url}
                    </span>
                  )}
                  <p className="mt-0.5 break-all text-[11px] text-muted-foreground">
                    {result.url}
                  </p>
                </div>
                {result.authority >= 3 && (
                  <span className="shrink-0 rounded-sm bg-emerald-100 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                    权威
                  </span>
                )}
              </div>
              {(result.summary || result.snippet) && (
                <p className="mt-2 whitespace-pre-wrap text-xs leading-5 text-muted-foreground">
                  {result.summary || result.snippet}
                </p>
              )}
              <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[10px] text-muted-foreground">
                {result.site_name && <span>{result.site_name}</span>}
                {result.date && <span>{result.date}</span>}
                <span>质量评分: {result.rerank_score.toFixed(1)}</span>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function WebFetchOutput({ data }: { data: WebFetchData }) {
  const href = safeHttpUrl(data.url);
  const preview = data.content.slice(0, 300);
  const canExpand = data.content.length > 300;

  return (
    <div className="min-w-0 space-y-3">
      <div className="min-w-0">
        <div className="break-words text-sm font-medium text-foreground">
          {data.title || "网页内容"}
        </div>
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-0.5 block break-all text-xs text-muted-foreground underline-offset-2 hover:underline"
          >
            {data.url}
          </a>
        ) : (
          <div className="mt-0.5 break-all text-xs text-muted-foreground">
            {data.url}
          </div>
        )}
      </div>
      <div className="min-w-0 space-y-3 border-t border-border pt-3">
        <p className="whitespace-pre-wrap text-xs leading-5 text-muted-foreground [overflow-wrap:anywhere]">
          {preview}
          {canExpand ? "..." : ""}
        </p>
        {canExpand && (
          <details>
            <summary className="cursor-pointer text-xs font-medium text-foreground underline-offset-2 hover:underline">
              展开全文
            </summary>
            <div className="mt-3 max-h-80 overflow-auto border-t border-border pt-3">
              <MarkdownRenderer text={data.content} />
            </div>
          </details>
        )}
        <p className="text-[10px] text-muted-foreground">
          {data.content_length.toLocaleString()} 字符
        </p>
      </div>
    </div>
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isBrandKitOutput(
  output: Record<string, unknown>,
): output is BrandKitData {
  return (
    "colors" in output ||
    "fonts" in output ||
    "logos" in output ||
    "kit_name" in output
  );
}

function BrandKitOutput({ data }: { data: BrandKitData }) {
  const colors = data.colors?.filter((color) => color.hex) ?? [];
  const fonts = data.fonts?.filter((font) => font.name) ?? [];
  const media = [...(data.logos ?? []), ...(data.images ?? [])].filter(
    (item) => item.url,
  );
  return (
    <div className="space-y-4">
      {data.kit_name && (
        <div>
          <div className="text-base font-semibold text-foreground">
            {data.kit_name}
          </div>
          {data.design_guidance && (
            <div className="mt-0.5 text-xs text-muted-foreground">
              {data.design_guidance}
            </div>
          )}
        </div>
      )}
      {colors.length > 0 && (
        <div>
          <div className="mb-2 text-xs font-medium text-muted-foreground">
            Color
          </div>
          <div className="flex flex-wrap gap-3">
            {colors.map((color) => (
              <div
                key={color.hex}
                className="flex flex-col items-center gap-1.5"
              >
                <div
                  className="h-16 w-16 rounded-xl border border-border shadow-sm"
                  style={{ backgroundColor: color.hex }}
                />
                <span className="text-[10px] font-medium text-muted-foreground">
                  {color.hex}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      {fonts.length > 0 && (
        <div>
          <div className="mb-2 text-xs font-medium text-muted-foreground">
            Fonts
          </div>
          <div className="grid grid-cols-2 gap-2">
            {fonts.map((font) => (
              <div key={font.name} className="rounded-xl bg-muted px-3 py-3">
                <div className="mb-1 text-[10px] text-muted-foreground">
                  {font.name}
                </div>
                <div
                  className="text-sm text-foreground"
                  style={{ fontFamily: font.family }}
                >
                  ABCDEFGHIJKLM
                </div>
                <div
                  className="mt-0.5 text-xs text-foreground"
                  style={{ fontFamily: font.family }}
                >
                  abcdefghijklmnopqrstuvwxyz
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      {media.length > 0 && (
        <div>
          <div className="mb-2 text-xs font-medium text-muted-foreground">
            Photography
          </div>
          <div className="grid grid-cols-2 gap-2">
            {media.map((item, index) => (
              <div
                key={`${item.name ?? index}-${item.url}`}
                className="overflow-hidden rounded-xl border border-border"
              >
                <img
                  src={localMediaUrl(item.url ?? "")}
                  alt={item.name ?? "Brand asset"}
                  className="h-auto w-full object-cover"
                  loading="lazy"
                />
                {item.name && (
                  <div className="truncate px-2 py-1.5 text-[10px] text-muted-foreground">
                    {item.name}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
