import { installBundle } from "../../open-pencil/scripts/install-bundle.mjs";
import { delivery } from "./delivery.mjs";

try {
  await installBundle(delivery);
} catch (error) {
  console.error(
    "PhotoCraft installation failed:",
    error.stderr?.trim() || error.message,
  );
  console.error("Retry manually with: pnpm photocraft:install");
  process.exitCode = 1;
}
