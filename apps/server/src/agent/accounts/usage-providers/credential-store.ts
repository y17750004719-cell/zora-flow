import { constants } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  atomicWrite,
  createSerialQueue,
} from "../../../config/runtime-provider-config.js";

const providerSchema = z.enum([
  "deepseek",
  "zcode",
  "opencode-go",
  "minimax",
  "cursor",
  "grok",
]);
const secretsSchema = z.partialRecord(
  providerSchema,
  z.string().min(1).max(8192),
);
type Provider = z.infer<typeof providerSchema>;

export function createUsageCredentialStore(dataRoot: string) {
  const path = join(dataRoot, "usage-provider-secrets.json");
  const enqueue = createSerialQueue();
  async function read() {
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      handle = await open(
        path,
        constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT")
        return {} as Partial<Record<Provider, string>>;
      throw error;
    }
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > 65536 || (info.mode & 0o077) !== 0)
        throw new Error("Invalid usage credential file");
      return secretsSchema.parse(JSON.parse(await handle.readFile("utf8")));
    } finally {
      await handle.close();
    }
  }
  return {
    get: (provider: Provider) =>
      enqueue(async () => (await read())[providerSchema.parse(provider)]),
    set: (provider: Provider, secret: string | null) =>
      enqueue(async () => {
        const key = providerSchema.parse(provider);
        const values = await read();
        if (secret === null) delete values[key];
        else values[key] = z.string().min(1).max(8192).parse(secret);
        await mkdir(dataRoot, { recursive: true });
        await atomicWrite(path, JSON.stringify(values), 0o600);
      }),
  };
}
