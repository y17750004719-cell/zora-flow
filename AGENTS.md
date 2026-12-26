# Zora Flow Agent Guidelines

Zora Flow is a local-first AI creative canvas workspace (Next.js 15 static export + Fastify + SQLite + LangGraph/DeepAgents + local CLI agents via Codex/ACP & Zora Canvas MCP).

## 1. Exact Verification Commands

All tests live in the root `tests/` directory (mirrored by package) — **never place test files under `apps/`, `packages/`, or `addons/`**.

- **Web unit tests**: `pnpm --filter @zora/web exec vitest run ../../tests/web/<file>.test.tsx`
- **Server unit tests**: `pnpm --filter @zora/server exec vitest run ../../tests/server/<file>.test.ts`
- **Shared tests / build**: `pnpm --filter @zora/shared build` (mandatory before restarting `:3001` whenever `packages/shared` changes)
- **Lint & format (Biome)**: `./node_modules/.bin/biome check .` (invoke local Biome directly; do not rely on `eslint`)
- **Diff hygiene**: `git diff --check`
- **Typecheck (5 cold-cache checks)**:
  - `pnpm --filter @zora/shared exec tsc -p tsconfig.json --noEmit`
  - `pnpm --filter @zora/server exec tsc -p tsconfig.json --noEmit`
  - `pnpm --filter @zora/server exec tsc -p tsconfig.test.json --noEmit`
  - `pnpm --filter @zora/web exec tsc -p tsconfig.json --noEmit`
  - `pnpm --filter @zora/web exec tsc -p tsconfig.test.json --noEmit`

### Command Footguns (Never Do These)
- **Never run bare `vitest` at repo root** for `.ts`/`.tsx` tests — root Vitest only matches `tests/**/*.test.mjs`. Always use `pnpm --filter @zora/<pkg> exec vitest run ../../tests/<pkg>/...`.
- **Never run `next typegen` or `next build` inside `/Volumes/ZO/zora-flow`** while local dev server (`:3000`/`:3001`) is running — it overwrites live `.next` dev artifacts. Copy to an isolated `/tmp` workspace (excluding `.git`, `.env*`, `data/`, `data-backups/`, `.next`, `.turbo`, `packages/shared/dist`), run `NEXT_TELEMETRY_DISABLED=1 pnpm --filter @zora/web exec next typegen && next build`, then delete the temp copy.
- **Local dev restart**: use `./start.command` (not raw `pnpm dev`), and verify SQLite has zero active `background_jobs` / `agent_runs` / `queue_messages` first.

## 2. Architecture Map

```text
apps/web/           Next.js 15 App Router (output: "export") + React + Tailwind v4
apps/server/        Fastify + SQLite + LangGraph/DeepAgents + Zora Canvas MCP + Codex/ACP runners
packages/shared/    Shared Zod contracts, events, thinking efforts, image-catalog profiles
packages/addon-sdk/ Addon SDK interfaces (read-only boundary unless explicitly requested)
addons/             Built-in & vendor addons (read-only boundary unless explicitly requested)
tests/              Unified test root (shared/, server/, web/, workspace)
```

- **Dependency direction**: `apps/web` and `apps/server` import `@zora/shared`; `packages/shared` never imports `apps/*`; `apps/web` never imports `apps/server`.
- **LangChain / LangGraph / DeepAgents docs**: consult `https://docs.langchain.com/llms.txt` before guessing APIs.
- **ZHENZHEN vendor API docs**: consult `https://api.seedance.nz/docs/llms.txt` directly; never guess fields.

## 3. Hard Boundaries & Security Invariants

- **Zero-intrusion paths**: unless explicitly requested, **never modify** `addons/`, `packages/addon-sdk/`, `scripts/generate-addons.mjs`, or `apps/web/src/components/settings/plugins-section.tsx`.
- **Host credential isolation**:
  - `system` default CLI accounts (`~/.codex`, `~/.claude`) are **zero-copy live read-through** using pure `stat` metadata fingerprints (`mtimeMs/ctimeMs/size/ino`) — **never read/hash `auth.json` or `.credentials.json` token bytes**, and never write to `~/.codex` or `~/.claude`.
  - Managed multi-accounts use `0700` isolated directories (`CODEX_HOME` / `CLAUDE_CONFIG_DIR`) and `0600` secret files; never bypass OS Keychain or decrypt external app databases.
- **Image model catalog & agent overrides**:
  - Model capabilities live in `packages/shared/src/models/image-catalog/` (single profile shared across OpenAI & Gemini thin protocol adapters).
  - Non-auto image generation strictly **locks the selected model & connection** while allowing single-turn overrides of parameters supported by that model's capability profile (never silently switch models on unsupported params; return a clear error).
- **No silent fallbacks**: never swallow errors with empty `try/catch`; surface actionable errors and fix root causes rather than workarounds.
- **Git hygiene**: never run `git add`, `git commit`, or `git push` unless explicitly instructed. When committing, exclude `plan-*.md`, review reports, `.env*`, and `data/`.

## 4. UI, Canvas & Browser Verification Rules

- **Neutral-gray highlight rule**: Zora's `--accent` / `--primary` CSS tokens are olive-yellow-green (`oklch(0.9 0.17 115)`). In the **chat sidebar, bottom quota status bar, unified agent/model picker, and their portals**, **never use** `bg-accent`, `text-accent`, `text-accent-foreground`, `bg-primary`, or `text-primary` for row hover/focus/active states — always use pure neutral grays (`bg-foreground/*`, `bg-muted`, `--chat-*`, `text-foreground`).
- **Valid CSS only**: never write `//` comments in `.css` files (always use `/* ... */`) and confirm `next build` emits zero `Invalid empty selector` warnings.
- **Overlay z-index & anchoring**:
  - Canvas attached overlays (`GeneratorComposer`, `SelectionToolbar`, `ExpandControlPanel`, `LayerFramePanel`) are rigidly anchored inside `composerBoundaryRef` (`z-[25]`, `overflow-hidden`) — never viewport-clamped and never scaled with canvas zoom.
  - Persistent UI layers: `CanvasToolbar` & `ChatSidebarLayout` (`z-30`) < picker/quote portals (`z-[9990]` / `z-[9999]`), leaving bottom clearance above the persistent 28px `WorkspaceQuotaStatusBar`.
- **Controls**: never use browser `alert()` / `confirm()` or unstyled native `<select>`.
- **Browser verification**: run native headless Chrome (`--headless=new --window-size=1920,1080`) against an isolated temp server/port without `sandbox-exec` and without stealing desktop focus; verify both dark and light themes.

## 5. Reference Projects & Licensing

Check proven implementations before reinventing complex subsystems:
- `stablyai/orca` (`https://github.com/stablyai/orca`, **MIT**): agent center, ACP discovery/install, multi-account isolation, usage fetchers, bottom quota bar, unified model picker, native chat UI.
- `ComfyArt` (`https://github.com/jtydhr88/ComfyArt`, **MIT**): canvas toolbars and image editing interactions.
- `Libraries.dev` (`https://github.com/Jakubantalik/Libraries.dev`, **MIT**): motion and Agent UI primitives.
- `NOVAI-Infinite-Canvas` (`https://github.com/invaders-2/NOVAI-Infinite-Canvas`, **PolyForm Noncommercial**): product/UX inspiration only — **never copy code**.

Any code ported or adapted from MIT projects must carry a top-of-file attribution comment (`// Adapted from stablyai/orca (...)` in TS/TSX, `/* Adapted from stablyai/orca (...) */` in CSS) and be listed in `THIRD_PARTY_NOTICES.md`.
