@AGENTS.md

## Claude Code Quick Reminders

- Root tests live in `tests/` (not `apps/`). Always run package-scoped Vitest:
  - Web: `pnpm --filter @zora/web exec vitest run ../../tests/web/<file>.test.tsx`
  - Server: `pnpm --filter @zora/server exec vitest run ../../tests/server/<file>.test.ts`
- Run Biome directly via `./node_modules/.bin/biome check .` (do not run `eslint`).
- Never run `next typegen` or `next build` in the main workspace while `:3000`/`:3001` is running — always use an isolated `/tmp` copy and delete it afterward.
