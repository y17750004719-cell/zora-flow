# OpenPencil

Zora serves the prebuilt editor on a separate loopback origin. Bun and Rust are
build dependencies for maintainers. The bundled editor uses Node 22 at runtime.

The ignored `dist/` must match `version.json`. Run
`node integrations/open-pencil/scripts/verify-bundle.mjs` from the Zora root.

The offline font patch changes 3 files (+26/−4). The embedded first-visit patch
changes `src/views/WorkspaceView.vue` (+6/−3). A validated embedded launcher
starts on a blank document and skips first-run prompts. Standalone launches
retain their original flow.

For the polished bundle, copy the prepared Phase A source tree at
`/tmp/op-probe/cjk-probe/source/` to a temporary workspace, apply the first-visit
patch there, and run `bun x vite build` with the existing compiled packages.
Add the upstream MIT license to the output before generating and verifying the
new manifest.

## Rebuild

1. Clone [OpenPencil v0.19.0](https://github.com/open-pencil/open-pencil/tree/v0.19.0)
   and check that HEAD is `67542b8ea4c1311acab0dc5c2ff3a8d8a0c34294`.
2. Apply `patches/noto-sans-sc-offline.patch` and
   `patches/disable-welcome-dialog.patch` with `git apply` in the upstream checkout.
3. Place the [Noto Sans SC 2.004 variable font](https://raw.githubusercontent.com/notofonts/noto-cjk/Sans2.004/Sans/Variable/TTF/Subset/NotoSansSC-VF.ttf)
   in upstream `public/NotoSansSC-VF.ttf`. Copy its [OFL license](https://raw.githubusercontent.com/notofonts/noto-cjk/Sans2.004/LICENSE)
   to `public/NotoSansSC-OFL.txt`. Compare both hashes with `version.json`.
4. Using Node 24.24.0, Bun 1.5.0 and Rust 1.98.1, run `bun install --frozen-lockfile`,
   `bun run build:packages` and `bun x vite build` from the upstream root.
5. Copy the resulting `dist/` to this directory and add the upstream MIT
   `LICENSE`. Verify it with the command above. A deliberate bundle update
   requires reviewing and updating the manifest for the new output.

`ZORA_OPEN_PENCIL_DIR` points to the integration directory containing
`version.json` and `dist/`. `ZORA_OPEN_PENCIL_PORT` defaults to 3002. Set
`ZORA_OPEN_PENCIL_COI=1` to enable cross-origin isolation headers.
