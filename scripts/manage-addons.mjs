import { spawnSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  addonPackagePattern,
  addonSurfaces,
  discoverAddons,
  generateAddons,
  readAddonManifests,
} from "./generate-addons.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));

function installDependencies(...args) {
  const pnpm = process.env.npm_execpath;
  const result = spawnSync(process.execPath, [pnpm, "install", ...args], {
    cwd: root,
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`pnpm install failed (${result.signal ?? result.status}).`);
}

async function manage(action, id) {
  const name = `@zora/addon-${id}`;
  if (
    !["install", "uninstall"].includes(action) ||
    !id ||
    !addonPackagePattern.test(name) ||
    name === "@zora/addon-sdk" ||
    process.argv.length !== 4
  ) {
    throw new Error(
      "Usage: pnpm addons:install <id> or pnpm addons:uninstall <id>",
    );
  }
  // The host still directly imports legacy ZHENZHEN media adapters.
  if (action === "uninstall" && name === "@zora/addon-zhenzhen")
    throw new Error(
      "ZHENZHEN is built in. Use Settings → Plugins to disable it.",
    );
  if (
    !process.env.npm_execpath ||
    !process.env.npm_config_user_agent?.startsWith("pnpm/")
  )
    throw new Error("Run this command with pnpm.");

  const scratch = path.join(root, "tmp");
  const lock = path.join(scratch, "addon-change.lock");
  await mkdir(scratch, { recursive: true });
  await mkdir(lock).catch((error) => {
    if (error.code === "EEXIST")
      throw new Error(
        `Another add-on change is in progress. If it was interrupted, remove ${lock} and retry.`,
      );
    throw error;
  });

  try {
    const apps = await readAddonManifests(root);
    const isInstall = action === "install";
    const registered = apps.some(
      ({ manifest }) => name in manifest.dependencies,
    );
    if (
      (isInstall || !registered) &&
      !(await discoverAddons(path.join(root, "addons"))).includes(name)
    ) {
      throw new Error(`Local add-on package not found: ${name}`);
    }

    const next = apps.filter(({ manifest: { dependencies } }) =>
      isInstall ? dependencies[name] !== "workspace:*" : name in dependencies,
    );
    if (!next.length) {
      await generateAddons(root);
      console.log(
        `${id} is already ${isInstall ? "installed" : "uninstalled"}.`,
      );
      return;
    }

    const paths = [
      "pnpm-lock.yaml",
      ...addonSurfaces.map(([, target]) => target),
    ];
    const snapshots = await Promise.all(
      paths.map(async (file) => {
        const absolute = path.join(root, file);
        const source = await readFile(absolute, "utf8").catch((error) => {
          if (error.code !== "ENOENT") throw error;
          return undefined;
        });
        return { file: absolute, source };
      }),
    );
    let dependenciesAttempted = false;
    try {
      for (const { file, manifest } of next) {
        if (isInstall) manifest.dependencies[name] = "workspace:*";
        else delete manifest.dependencies[name];
        await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`);
      }
      await generateAddons(root);
      dependenciesAttempted = true;
      installDependencies("--no-frozen-lockfile");
    } catch (error) {
      for (const { file, source } of [...next, ...snapshots]) {
        if (source === undefined) await rm(file, { force: true });
        else await writeFile(file, source);
      }
      if (dependenciesAttempted) {
        try {
          installDependencies("--offline", "--frozen-lockfile");
        } catch (rollbackError) {
          console.error(rollbackError.message);
          console.error(
            "Dependency files were restored. Run pnpm install to restore workspace links.",
          );
        }
      }
      throw error;
    }
    console.log(
      `${id} ${isInstall ? "installed" : "uninstalled"}. Restart Zora to apply.`,
    );
  } finally {
    await rm(lock, { recursive: true });
  }
}

try {
  await manage(process.argv[2], process.argv[3]);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
