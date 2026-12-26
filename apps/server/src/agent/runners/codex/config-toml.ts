import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";

const TOML_TOKEN_REGEX =
  /"""(?:\\[\s\S]|[^\\])*?"""|\x27{3}[\s\S]*?\x27{3}|"(?:\\.|[^"\\])*"|'[^'\n]*'|#[^\n]*|[\w-]+|[^\S\n]+|[^\s]|\n/g;

async function readCodexConfigToml(codexHome: string): Promise<string> {
  return readFile(join(codexHome, "config.toml"), "utf8").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT" || error.code === "ENOTDIR") return "";
      throw error;
    },
  );
}

export async function resolveCodexModelCatalogPath(
  codexHome: string,
): Promise<string | null> {
  const config = await readCodexConfigToml(codexHome);
  const beforeSection = config.split(/^\s*\[.*\]\s*(?:#.*)?$/m, 1)[0] ?? "";
  const match = beforeSection.match(
    /^\s*model_catalog_json\s*=\s*(?:"([^"]+)"|'([^']+)')\s*(?:#.*)?$/m,
  );
  const configuredPath = match?.[1] ?? match?.[2];
  if (!configuredPath) return null;
  const path = isAbsolute(configuredPath)
    ? configuredPath
    : join(codexHome, configuredPath);
  try {
    const resolvedHome = await realpath(codexHome);
    await lstat(path);
    const resolved = await realpath(path);
    const rel = relative(resolvedHome, resolved);
    if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
      return null;
    if (!(await stat(resolved)).isFile()) return null;
    return resolved;
  } catch {
    return null;
  }
}

function decodeTomlBasicString(raw: string): string | null {
  try {
    return JSON.parse(
      raw.replace(/\\(?:U([0-9a-f]{8})|.)/gi, (sequence, hex) =>
        !hex
          ? sequence
          : JSON.stringify(
              String.fromCodePoint(Number.parseInt(hex, 16)),
            ).slice(1, -1),
      ),
    ) as string;
  } catch {
    return null;
  }
}

function decodeTomlKeyToken(token: string): string | null {
  if (token.startsWith('"') && !token.startsWith('"""')) {
    return decodeTomlBasicString(token);
  }
  if (token.startsWith("'") && !token.startsWith("'''")) {
    return token.slice(1, -1);
  }
  if (/^[\w-]+$/.test(token)) {
    return token;
  }
  return null;
}

function decodeTomlStringValue(token: string): string | null {
  if (token.startsWith('"""') && token.endsWith('"""')) {
    const inner = token.slice(3, -3).replace(/^\r?\n/, "");
    if (inner.includes("\n")) return null;
    return decodeTomlBasicString(`"${inner}"`);
  }
  if (token.startsWith("'''") && token.endsWith("'''")) {
    const inner = token.slice(3, -3).replace(/^\r?\n/, "");
    return inner.includes("\n") ? null : inner;
  }
  if (token.startsWith('"')) return decodeTomlBasicString(token);
  if (token.startsWith("'")) return token.slice(1, -1);
  return null;
}

export async function listUserCodexMcpServerNames(codexHome: string) {
  const config = await readCodexConfigToml(codexHome);
  const names = new Set<string>();
  let section: string[] = [];
  const tokens = config.matchAll(TOML_TOKEN_REGEX);
  const path: string[] = [];
  let atLineStart = true;
  let header = false;
  let key = false;
  let inlineRoot = false;
  let depth = 0;
  const add = (name: string | undefined) => {
    if (name) names.add(name);
  };
  for (const [token] of tokens) {
    if (token === "\n") {
      atLineStart = true;
      header = false;
      key = inlineRoot && depth === 1;
      path.length = 0;
      continue;
    }
    if (token.startsWith("#") || !token.trim()) continue;
    if (atLineStart) {
      header = token === "[" && !depth;
      key = header || !depth || (inlineRoot && depth === 1);
      atLineStart = false;
      if (header) continue;
    }
    if (key && (token === "." || (header && token === "["))) continue;
    if (key && (token === "=" || (header && token === "]"))) {
      if (header) {
        section = path.slice();
        if (section[0] === "mcp_servers") add(section[1]);
      } else if (inlineRoot && depth === 1) {
        add(path[0]);
      } else if (section.length === 1 && section[0] === "mcp_servers") {
        add(path[0]);
      } else if (!section.length && path[0] === "mcp_servers") {
        add(path[1]);
        inlineRoot = path.length === 1;
      }
      key = false;
      path.length = 0;
      continue;
    }
    if (key) {
      const decoded = decodeTomlKeyToken(token);
      if (decoded !== null) {
        path.push(decoded);
        continue;
      }
    }
    if (header) continue;
    if (token === "{" || token === "[") {
      depth++;
      if (inlineRoot && depth === 1) key = true;
    } else if ((token === "}" || token === "]") && depth) {
      depth--;
      if (depth === 0) inlineRoot = false;
    } else if (token === "," && inlineRoot && depth === 1) {
      key = true;
      path.length = 0;
    }
  }
  return [...names];
}

type ContainerFrame =
  | { kind: "table"; prefix: string[] | null }
  | { kind: "array"; prefix: null };

/**
 * Read-only lexical scan of `<codexHome>/config.toml` that extracts string
 * values of `env_key` declared directly under `[model_providers.<name>]`
 * (including dotted-key and inline-table forms).
 */
export async function listUserCodexProviderEnvKeys(
  codexHome: string,
): Promise<string[]> {
  const config = await readCodexConfigToml(codexHome);
  if (!config) return [];
  const envKeys = new Set<string>();
  let section: string[] = [];
  const containers: ContainerFrame[] = [];
  const path: string[] = [];
  let atLineStart = true;
  let header = false;
  let readingKey = false;
  let expectValue = false;
  let lastAssignedPath: string[] | null = null;

  const activePrefix = (): string[] | null => {
    const top = containers.at(-1);
    if (!top) return section;
    return top.kind === "table" ? top.prefix : null;
  };

  for (const [token] of config.matchAll(TOML_TOKEN_REGEX)) {
    if (token === "\n") {
      atLineStart = true;
      header = false;
      expectValue = false;
      lastAssignedPath = null;
      readingKey =
        containers.length === 0 || containers.at(-1)?.kind === "table";
      path.length = 0;
      continue;
    }
    if (token.startsWith("#") || !token.trim()) continue;
    if (atLineStart) {
      atLineStart = false;
      if (token === "[" && containers.length === 0) {
        header = true;
        readingKey = true;
        path.length = 0;
        continue;
      }
      readingKey =
        containers.length === 0 || containers.at(-1)?.kind === "table";
    }
    if (header) {
      if (token === "[" || token === ".") continue;
      if (token === "]") {
        section = path.slice();
        header = false;
        readingKey = false;
        path.length = 0;
        continue;
      }
      const decoded = decodeTomlKeyToken(token);
      if (decoded !== null) path.push(decoded);
      continue;
    }
    if (expectValue) {
      expectValue = false;
      if (token === "{") {
        containers.push({ kind: "table", prefix: lastAssignedPath });
        lastAssignedPath = null;
        readingKey = true;
        path.length = 0;
        continue;
      }
      if (token === "[") {
        containers.push({ kind: "array", prefix: null });
        lastAssignedPath = null;
        readingKey = false;
        continue;
      }
      if (
        lastAssignedPath &&
        lastAssignedPath.length === 3 &&
        lastAssignedPath[0] === "model_providers" &&
        lastAssignedPath[1] &&
        lastAssignedPath[2] === "env_key"
      ) {
        const value = decodeTomlStringValue(token);
        if (value) envKeys.add(value);
      }
      lastAssignedPath = null;
      continue;
    }
    if (readingKey) {
      if (token === ".") continue;
      if (token === "=") {
        const prefix = activePrefix();
        lastAssignedPath =
          prefix && path.length > 0 ? [...prefix, ...path] : null;
        readingKey = false;
        expectValue = true;
        path.length = 0;
        continue;
      }
      if (token === "}" && containers.length > 0) {
        containers.pop();
        readingKey = false;
        path.length = 0;
        continue;
      }
      const decoded = decodeTomlKeyToken(token);
      if (decoded !== null) {
        path.push(decoded);
        continue;
      }
      readingKey = false;
      path.length = 0;
    }
    if (token === "{") {
      containers.push({ kind: "table", prefix: null });
      readingKey = true;
      path.length = 0;
    } else if (token === "[") {
      containers.push({ kind: "array", prefix: null });
      readingKey = false;
    } else if ((token === "}" || token === "]") && containers.length > 0) {
      containers.pop();
      readingKey = false;
      path.length = 0;
    } else if (token === "," && containers.at(-1)?.kind === "table") {
      readingKey = true;
      path.length = 0;
    }
  }
  return [...envKeys];
}
