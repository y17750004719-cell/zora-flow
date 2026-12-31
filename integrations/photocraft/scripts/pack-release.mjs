import { packRelease } from "../../open-pencil/scripts/pack-release.mjs";
import { delivery } from "./delivery.mjs";

try {
  await packRelease(delivery);
} catch (error) {
  console.error(
    "PhotoCraft packaging failed:",
    error.stderr?.trim() || error.message,
  );
  process.exitCode = 1;
}
