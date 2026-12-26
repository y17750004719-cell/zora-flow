// Brand artwork: Simple Icons (CC0-1.0) and Google Antigravity press assets; see THIRD_PARTY_NOTICES.md.
const icons: Record<string, string> = {
  codex: "openai",
  claude: "claude",
  "claude-acp": "claude",
  antigravity: "antigravity",
  "antigravity-acp": "antigravity",
  deepseek: "deepseek",
  cursor: "cursor",
  copilot: "githubcopilot",
  minimax: "minimax",
  grok: "x",
};
export function providerIconPath(id: string) {
  const icon = icons[id];
  return icon ? `/provider-brands/${icon}.svg` : undefined;
}
export function ProviderIcon({
  id,
  className = "size-5",
  brandColor = false,
}: {
  id: string;
  className?: string;
  brandColor?: boolean;
}) {
  const path = providerIconPath(id);
  if (!path) return null;
  if (brandColor && (id === "antigravity" || id === "antigravity-acp")) {
    return (
      <img
        src={path}
        alt=""
        aria-hidden="true"
        className={`inline-block shrink-0 object-contain ${className}`}
      />
    );
  }
  const tint =
    brandColor && (id === "claude" || id === "claude-acp")
      ? "text-[#D97757]"
      : "";
  return (
    <span
      aria-hidden="true"
      className={`inline-block shrink-0 bg-current ${className} ${tint}`}
      style={{ mask: `url(${path}) center / contain no-repeat` }}
    />
  );
}
