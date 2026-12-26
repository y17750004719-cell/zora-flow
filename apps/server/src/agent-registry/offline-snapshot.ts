import type { AgentCatalogItem } from "@zora/shared";

// The fallback is deliberately small and pinned. It is not a substitute for
// verifying a distribution before installation.
export const OFFLINE_AGENTS: readonly AgentCatalogItem[] = [
  {
    id: "codex",
    name: "Codex",
    version: "native",
    description: "Zora native Codex driver",
    distribution: {},
  },
  {
    id: "claude-acp",
    name: "Claude Agent",
    version: "0.119.2",
    distribution: {
      npx: { package: "@agentclientprotocol/claude-agent-acp@0.119.2" },
    },
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    version: "0.74.1",
    distribution: {
      npx: { package: "@google/gemini-cli@0.74.1", args: ["--acp"] },
    },
  },
  {
    id: "antigravity-acp",
    name: "Antigravity",
    version: "offline",
    distribution: {},
  },
  { id: "opencode", name: "OpenCode", version: "offline", distribution: {} },
];
