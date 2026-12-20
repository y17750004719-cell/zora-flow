import { readFile, readdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineProviderPlugins } from "@zora/addon-sdk";
import { describe, expect, it } from "vitest";
import { zhenzhenPlugin } from "../../../addons/zhenzhen/addon.js";

const root = fileURLToPath(
  new URL("../../../addons/zhenzhen/", import.meta.url),
);
async function files(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  return (
    await Promise.all(
      entries
        .filter((entry) => entry.name !== "node_modules")
        .map((entry) =>
          entry.isDirectory()
            ? files(join(dir, entry.name))
            : [join(dir, entry.name)],
        ),
    )
  ).flat();
}
describe("add-on boundaries", () => {
  it("keeps every production import inside the add-on or its declared dependencies", async () => {
    for (const file of (await files(root)).filter(
      (file) =>
        /\.[tj]sx?$/.test(file) &&
        !file.endsWith(".test.ts") &&
        file !== join(root, "vitest.config.ts"),
    )) {
      const source = await readFile(file, "utf8");
      expect(source, file).not.toMatch(
        /(?:from\s+|import\s*\()["'][^"']*(?:@(?:zora|loomic)\/shared|apps\/|packages\/shared)/,
      );
      for (const match of source.matchAll(/from\s+["'](\.[^"']+)["']/g))
        expect(
          resolve(dirname(file), match[1] ?? "").startsWith(root),
          file,
        ).toBe(true);
    }
  });
  it("rejects incompatible manifests, duplicate add-ons and route collisions", () => {
    expect(() =>
      defineProviderPlugins([zhenzhenPlugin, zhenzhenPlugin]),
    ).toThrow(/Duplicate add-on ID/);
    expect(() =>
      defineProviderPlugins([
        {
          ...zhenzhenPlugin,
          manifest: { ...zhenzhenPlugin.manifest, apiVersion: 2 as 1 },
        },
      ]),
    ).toThrow(/version/);
    expect(() =>
      defineProviderPlugins([
        zhenzhenPlugin,
        {
          ...zhenzhenPlugin,
          manifest: { ...zhenzhenPlugin.manifest, id: "another" },
        },
      ]),
    ).toThrow(/connection/);
    expect(() =>
      defineProviderPlugins([
        {
          ...zhenzhenPlugin,
          connections: [
            ...zhenzhenPlugin.connections,
            zhenzhenPlugin.connections[0],
          ],
        },
      ]),
    ).toThrow(/connection/);
  });
});
