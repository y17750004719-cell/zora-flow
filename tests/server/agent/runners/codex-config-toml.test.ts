import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { expect, it } from "vitest";
import { resolveCodexModelCatalogPath } from "../../../../apps/server/src/agent/runners/codex/config-toml.js";

it("resolves model_catalog_json safely", async () => {
  const home = await mkdtemp(join(tmpdir(), "codex-config-"));
  try {
    await writeFile(
      join(home, "config.toml"),
      'model_catalog_json = "catalog.json"\n',
    );
    await writeFile(join(home, "catalog.json"), "{}");
    expect(await resolveCodexModelCatalogPath(home)).toBe(
      await realpath(join(home, "catalog.json")),
    );
    await writeFile(
      join(home, "config.toml"),
      'model_catalog_json = "../catalog.json"\n',
    );
    expect(await resolveCodexModelCatalogPath(home)).toBeNull();
  } finally {
    await rm(join(home, `../${basename(home)}-outside.json`), { force: true });
    await rm(home, { recursive: true, force: true });
  }
});

it("only accepts a top-level catalog file before sections and comments", async () => {
  const home = await mkdtemp(join(tmpdir(), "codex-config-boundary-"));
  try {
    await writeFile(join(home, "catalog.json"), "{}");
    await writeFile(
      join(home, "config.toml"),
      `model_catalog_json = 'catalog.json' # relay catalog\n[model_catalog]\nmodel_catalog_json = 'ignored.json'\n`,
    );
    expect(await resolveCodexModelCatalogPath(home)).toBe(
      await realpath(join(home, "catalog.json")),
    );
    await writeFile(
      join(home, "config.toml"),
      "[model_catalog]\nmodel_catalog_json = 'catalog.json'\n",
    );
    expect(await resolveCodexModelCatalogPath(home)).toBeNull();
    const outsideCatalog = join(home, `../${basename(home)}-outside.json`);
    await writeFile(outsideCatalog, "{}");
    await symlink(outsideCatalog, join(home, "outside-link.json"));
    await writeFile(
      join(home, "config.toml"),
      "model_catalog_json = 'outside-link.json'\n",
    );
    expect(await resolveCodexModelCatalogPath(home)).toBeNull();
    await writeFile(join(home, "config.toml"), "model_catalog_json = '.'\n");
    expect(await resolveCodexModelCatalogPath(home)).toBeNull();
  } finally {
    await rm(join(home, `../${basename(home)}-outside.json`), { force: true });
    await rm(home, { recursive: true, force: true });
  }
});
