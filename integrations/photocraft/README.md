# PhotoCraft

Zora hosts Atelier Canvas's PhotoCraft v0.20.2 web build on a separate
loopback origin (127.0.0.1:3003 by default). The pin and SHA-256 checksums
are in `version.json`. The bundle includes the 23 upstream files and the
unaltered Atelier MIT license. See the root third-party notices for sources.

Install with `pnpm photocraft:install`, or offline with
`pnpm photocraft:install --file <archive.zip>`. Verify with
`pnpm photocraft:verify`. Pack with
`pnpm photocraft:pack --out-dir <directory> --write-release-json`.
Node 22.15 or later in the Node 22 line supports all required ZIP operations.

The launchers attempt installation in the background when the local bundle
is missing and the release checksum is configured. Set
`ZORA_SKIP_PHOTOCRAFT_AUTO_INSTALL=1` to opt out, or set
`ZORA_PHOTOCRAFT_DIR` to an integration directory with a verified `dist/`
and `version.json`. If installation finishes after the API starts, restart
Zora to activate the bundle. `ZORA_PHOTOCRAFT_PORT=0` selects a free port.

Project saves write the editable .pcraft and its PNG preview together.
Standalone saves download a local .pcraft. PSD export is available in the
editor menu. Generative fill is reserved for a later phase.
