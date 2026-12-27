import { promises as fs } from "node:fs";
import {
  BOT_PERSONA_PRESETS,
  type BotProfile,
  botProfileSchema,
} from "@zora/shared";
import {
  atomicWrite,
  createSerialQueue,
} from "../../config/atomic-file-store.js";
import {
  assertNoSecrets,
  ensureBotParent,
  safeBotPath,
} from "./bot-path-guard.js";

export class BotFileStore {
  private readonly queue = createSerialQueue();
  constructor(readonly dataRoot: string) {}
  async read(parts: string[], fallback = ""): Promise<string> {
    const path = await safeBotPath(this.dataRoot, ...parts);
    try {
      return await fs.readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
      throw error;
    }
  }
  async write(parts: string[], content: string): Promise<void> {
    assertNoSecrets(content);
    const path = await ensureBotParent(this.dataRoot, ...parts);
    await atomicWrite(path, content, 0o600);
  }
  async readOptional(parts: string[]): Promise<string | null> {
    const path = await safeBotPath(this.dataRoot, ...parts);
    try {
      return await fs.readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  async remove(parts: string[]): Promise<void> {
    await fs.rm(await safeBotPath(this.dataRoot, ...parts), { force: true });
  }
  transaction<T>(action: () => Promise<T>): Promise<T> {
    return this.queue(action);
  }
  async profile(): Promise<BotProfile> {
    const raw = await this.read(["bot.json"]);
    return botProfileSchema.parse(
      raw ? JSON.parse(raw) : { updatedAt: new Date(0).toISOString() },
    );
  }
  async updateProfile(
    patch: { [K in keyof BotProfile]?: BotProfile[K] | undefined },
  ): Promise<BotProfile> {
    return this.transaction(async () => {
      const next = botProfileSchema.parse({
        ...(await this.profile()),
        ...patch,
        version: 1,
        updatedAt: new Date().toISOString(),
      });
      await this.write(["bot.json"], JSON.stringify(next, null, 2));
      return next;
    });
  }
  async soul(): Promise<string> {
    return this.read(["SOUL.md"], BOT_PERSONA_PRESETS[0]?.content ?? "");
  }
}
