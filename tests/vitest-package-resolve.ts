import path from "node:path";
import type { Plugin } from "vitest/config";

export function resolveFromPackageDir(
  packageDir: string,
  testsDir: string,
): Plugin {
  const packageAnchor = path.join(packageDir, "package.json");
  const normalizedTestsDir = path.resolve(testsDir) + path.sep;
  return {
    name: "zora-resolve-tests-from-package",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (
        !importer ||
        source.startsWith(".") ||
        source.startsWith("/") ||
        source.startsWith("\0") ||
        source.startsWith("node:") ||
        source.startsWith("@/")
      )
        return null;
      const cleanImporter = importer.split("?")[0] ?? "";
      if (!path.normalize(cleanImporter).startsWith(normalizedTestsDir))
        return null;
      return this.resolve(source, packageAnchor, {
        ...options,
        skipSelf: true,
      });
    },
  };
}
