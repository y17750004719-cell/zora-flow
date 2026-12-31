# OpenPencil

Zora serves the prebuilt editor on a separate loopback origin. Bun and Rust are
build dependencies for maintainers. The bundled editor uses Node 22 at runtime.

## Quick Install (Mac / Windows)

Start Zora with `./start.command` on Mac or `start.bat` on Windows. If the
default OpenPencil bundle is missing, the launcher downloads and verifies the
pinned GitHub Release asset. Zora still starts if the download fails. Set
`ZORA_SKIP_OPEN_PENCIL_AUTO_INSTALL=1` in `.env.local` to disable auto-install.

To install manually from the repository root, use one of these commands:

```sh
pnpm open-pencil:install
pnpm open-pencil:install -- --file "<path-to-zip>"
```

Online and offline installation require neither Bun nor Rust. For a private
Release, download the asset with an authenticated `gh release download` and
use `--file` to install it. The installer checks the ZIP against `release.json`
and the extracted bundle against `version.json`.

If you previously used a local Windows build:

1. Stop Zora with `stop.bat`.
2. Remove `ZORA_OPEN_PENCIL_DIR` from `.env.local` and the process environment
   if it is set there.
3. Run `pnpm open-pencil:install` or double-click `start.bat` to auto-install.
4. Open OpenPencil and confirm it works before removing `data/open-pencil-local`.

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

## Pack & Release

From the repository root, pack a verified `dist/` using Node:

```sh
node integrations/open-pencil/scripts/pack-release.mjs --out-dir /tmp/zora-428-release --write-release-json
```

The script re-extracts and verifies the archive and records its byte count and
SHA-256 in `release.json`. Keep the ZIP and its `.sha256` file outside Git.
Upload both to the matching GitHub Release after the index has landed. Verify
the same ZIP on Mac and Windows before publishing the Release. The launchers
use the public GitHub download URL, so a draft can be tested by downloading the
asset with authenticated `gh` and installing it with `--file`.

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
