import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export type WebImageRegistration = {
  imageUrl: string;
  thumbnailUrl?: string;
  sourceUrl?: string;
  expiresAt: number;
};
export type TokenLookup = {
  status: "ok" | "invalid" | "expired";
  value?: WebImageRegistration;
};
export class WebImageProxyRegistry {
  private readonly secret = randomBytes(32);
  private readonly entries = new Map<string, WebImageRegistration>();
  constructor(
    private readonly maxEntries = 4096,
    private readonly ttlMs = 6 * 60 * 60 * 1000,
  ) {}
  register(
    value: Omit<WebImageRegistration, "expiresAt"> & { expiresAt?: number },
  ) {
    const id = randomBytes(16).toString("base64url");
    const expiresAt = value.expiresAt ?? Date.now() + this.ttlMs;
    this.entries.set(id, { ...value, expiresAt });
    while (this.entries.size > this.maxEntries)
      this.entries.delete(this.entries.keys().next().value as string);
    const sig = createHmac("sha256", this.secret)
      .update(id)
      .digest()
      .subarray(0, 16)
      .toString("base64url");
    return `${id}.${sig}`;
  }
  resolve(token: string): TokenLookup {
    if (!/^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{22}$/.test(token))
      return { status: "invalid" };
    const id = token.slice(0, 22);
    const signature = Buffer.from(token.slice(23), "ascii");
    const expected = createHmac("sha256", this.secret)
      .update(id)
      .digest()
      .subarray(0, 16)
      .toString("base64url");
    if (!timingSafeEqual(signature, Buffer.from(expected, "ascii")))
      return { status: "invalid" };
    const value = this.entries.get(id);
    if (!value) return { status: "invalid" };
    if (value.expiresAt <= Date.now()) {
      return { status: "expired" };
    }
    this.entries.delete(id);
    this.entries.set(id, value);
    return { status: "ok", value };
  }
}
