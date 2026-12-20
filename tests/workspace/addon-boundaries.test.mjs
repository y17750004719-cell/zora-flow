import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  addonPackagePattern,
  discoverAddons,
  readAddonManifests,
} from "../../scripts/generate-addons.mjs";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const sourceExtensions = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs"]);

async function sourceFiles(directory) {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) result.push(...(await sourceFiles(file)));
    else if (sourceExtensions.has(path.extname(entry.name))) result.push(file);
  }
  return result;
}

async function sourceText(directory, include = () => true) {
  const files = (await sourceFiles(path.join(root, directory))).filter(include);
  return Promise.all(files.map((file) => readFile(file, "utf8"))).then(
    (items) => items.join("\n"),
  );
}

test("host and shared source do not know the RunningHub provider", async () => {
  const host = await Promise.all([
    sourceText(
      "apps/server/src",
      (file) => !file.endsWith("/generated.ts") && !file.includes(".test."),
    ),
    sourceText(
      "apps/web/src",
      (file) =>
        !file.endsWith("/generated-addons.ts") && !file.includes(".test."),
    ),
    sourceText("packages/shared/src", (file) => !file.includes(".test.")),
    sourceText("packages/addon-sdk/src", (file) => !file.includes(".test.")),
  ]).then((parts) => parts.join("\n"));
  assert.doesNotMatch(
    host,
    /\brunninghub\b|runninghub-workflow|rh_definitions|workflow_pending/i,
  );
  assert.doesNotMatch(host, /workflowFields|resultNotice|runKey/);
});

test("add-on source does not import host internals or shared", async () => {
  const source = await sourceText("addons", (file) => !file.includes(".test."));
  assert.doesNotMatch(
    source,
    /from ["'][^"']*(?:apps\/|@\/|@(?:zora|loomic)\/shared)/,
  );
});

test("provider add-ons do not import one another", async () => {
  const [runningHub, zhenzhen] = await Promise.all([
    sourceText("addons/runninghub", (file) => !file.includes(".test.")),
    sourceText("addons/zhenzhen", (file) => !file.includes(".test.")),
  ]);
  assert.doesNotMatch(runningHub, /@(?:zora|loomic)\/addon-zhenzhen/);
  assert.doesNotMatch(zhenzhen, /@(?:zora|loomic)\/addon-runninghub/);
});

test("ZHENZHEN sources contain no RunningHub implementation", async () => {
  const source = await sourceText(
    "addons/zhenzhen",
    (file) => !file.includes(".test."),
  );
  assert.doesNotMatch(source, /runninghub|workflow_run/i);
});

test("provider packages stay explicit build-time dependencies", async () => {
  const addons = await discoverAddons(path.join(root, "addons"));
  const [server, web] = await readAddonManifests(root);
  const providerDependencies = ({ manifest }) =>
    Object.keys(manifest.dependencies)
      .filter(
        (name) => name !== "@zora/addon-sdk" && addonPackagePattern.test(name),
      )
      .sort();
  const installed = providerDependencies(server);
  assert.deepEqual(installed, providerDependencies(web));
  for (const name of installed) {
    assert.ok(addons.includes(name));
    assert.equal(server.manifest.dependencies[name], "workspace:*");
    assert.equal(web.manifest.dependencies[name], "workspace:*");
  }
});
