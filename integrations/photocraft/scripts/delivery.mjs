import { execFileSync } from "node:child_process";
import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const verifier = fileURLToPath(new URL("verify-bundle.mjs", import.meta.url));

export const delivery = {
  integrationDir: fileURLToPath(new URL("..", import.meta.url)),
  name: "PhotoCraft",
  releaseTag: "photocraft-web-v0.20.2-zora-r1",
  lockTag: true,
  output: "tmp/photocraft-release",
  overrideEnv: "ZORA_PHOTOCRAFT_DIR",
  skipEnv: "ZORA_SKIP_PHOTOCRAFT_AUTO_INSTALL",
  verifyBundle(directory) {
    return execFileSync(process.execPath, [verifier, directory], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  },
  copyManifest(source, destination) {
    return copyFile(
      join(source, "version.json"),
      join(destination, "version.json"),
    );
  },
};
