type Token = {
  text: string;
  kind?: "comment" | "string" | "keyword" | "number" | "key";
};
const languages = new Set([
  "js",
  "javascript",
  "ts",
  "typescript",
  "jsx",
  "tsx",
  "json",
  "css",
  "html",
  "py",
  "python",
  "bash",
  "sh",
  "yaml",
  "yml",
  "md",
]);
const pattern =
  /(\/\*[\s\S]*?\*\/|\/\/[^\n]*|<!--[\s\S]*?-->|#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b(?:const|let|var|function|return|class|if|else|for|while|import|export|from|async|await|new|true|false|null|undefined|def|in|and|or|not|self|with|as|this|throw|try|catch)\b|\b\d+(?:\.\d+)?\b|[\w-]+(?=\s*:))/g;
export function highlightCode(code: string, language?: string): Token[] {
  if (!language || !languages.has(language.toLowerCase()))
    return [{ text: code }];
  const tokens: Token[] = [];
  let position = 0;
  const lexer =
    language &&
    [
      "css",
      "js",
      "javascript",
      "ts",
      "typescript",
      "jsx",
      "tsx",
      "json",
      "html",
    ].includes(language.toLowerCase())
      ? new RegExp(pattern.source.replace("|#[^\\n]*", ""), "g")
      : pattern;
  for (const match of code.matchAll(lexer)) {
    const text = match[0];
    const index = match.index;
    if (index > position) tokens.push({ text: code.slice(position, index) });
    const kind = /^(?:\/\/|\/\*|<!--|#)/.test(text)
      ? "comment"
      : /^["'`]/.test(text)
        ? /^\s*:/.test(code.slice(index + text.length))
          ? "key"
          : "string"
        : /^\d/.test(text)
          ? "number"
          : /^\s*:/.test(code.slice(index + text.length))
            ? "key"
            : "keyword";
    tokens.push({ text, kind });
    position = index + text.length;
  }
  if (position < code.length) tokens.push({ text: code.slice(position) });
  return tokens;
}
