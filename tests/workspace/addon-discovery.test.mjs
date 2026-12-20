import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  addonSurfaces,
  discoverAddons,
  generateAddons,
} from "../../scripts/generate-addons.mjs";

test("discovers added workspace add-ons and rejects missing surface exports", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "zora-addons-"));
  const manifest = {
    name: "@zora/addon-example",
    loomicAddon: true,
    exports: {
      "./server": "./server/index.ts",
      "./web": "./web/index.ts",
      "./manifest": "./addon.ts",
    },
  };
  try {
    await mkdir(path.join(root, "example"));
    await writeFile(
      path.join(root, "example/package.json"),
      JSON.stringify(manifest),
    );
    await writeFile(
      path.join(root, "example/addon.ts"),
      "export const manifest = {};",
    );
    assert.deepEqual(await discoverAddons(root), [manifest.name]);
    manifest.exports["./web"] = undefined;
    await writeFile(
      path.join(root, "example/package.json"),
      JSON.stringify(manifest),
    );
    await assert.rejects(() => discoverAddons(root), /Missing add-on exports/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("only registers add-ons installed in both host apps", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "zora-addon-registries-"));
  const name = "@zora/addon-example";
  const appFiles = addonSurfaces.map(([surface]) =>
    path.join(root, "apps", surface, "package.json"),
  );
  const targets = addonSurfaces.map(([, target]) => path.join(root, target));
  const addonDir = path.join(root, "addons/example");
  const setInstalled = (file, installed) =>
    writeFile(
      file,
      JSON.stringify({
        dependencies: installed ? { [name]: "workspace:*" } : {},
      }),
    );
  try {
    await Promise.all(
      [...targets.map((file) => path.dirname(file)), addonDir].map((dir) =>
        mkdir(dir, { recursive: true }),
      ),
    );
    await writeFile(
      path.join(addonDir, "package.json"),
      JSON.stringify({
        name,
        zoraAddon: true,
        exports: {
          "./server": "./server.ts",
          "./web": "./web.ts",
          "./manifest": "./addon.ts",
          "./node": "./node.ts",
        },
      }),
    );
    await writeFile(path.join(addonDir, "addon.ts"), "export {};");

    await Promise.all(appFiles.map((file) => setInstalled(file, false)));
    await generateAddons(root);
    for (const file of targets)
      assert.ok(!(await readFile(file, "utf8")).includes(name));

    await setInstalled(appFiles[0], true);
    await assert.rejects(generateAddons(root), /dependencies must match/);
    await setInstalled(appFiles[1], true);
    await generateAddons(root);
    assert.ok((await readFile(targets[0], "utf8")).includes(`${name}/server`));
    const web = await readFile(targets[1], "utf8");
    assert.ok(web.includes(`${name}/web`));
    assert.ok(web.includes(`${name}/node`));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
