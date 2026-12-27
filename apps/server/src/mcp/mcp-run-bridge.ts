import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { createCanvasMcpTools } from "./canvas-mcp-tools.js";

type RunContext = {
  runId: string;
  signal: AbortSignal;
  tools: Pick<
    Awaited<ReturnType<typeof createCanvasMcpTools>>,
    "list" | "call" | "dispose"
  >;
};

const ttlMs = 15 * 60 * 1000;
const digest = (token: string) => createHash("sha256").update(token).digest();

export class McpRunBridgeRegistry {
  private readonly runs = new Map<
    string,
    { hash: Buffer; expires: number; context: RunContext }
  >();

  constructor(private readonly now = Date.now) {}

  registerRun(context: RunContext) {
    context.signal.throwIfAborted();
    const token = randomBytes(32).toString("base64url");
    this.runs.set(context.runId, {
      hash: digest(token),
      expires: this.now() + ttlMs,
      context,
    });
    return token;
  }

  authenticate(header: string | undefined) {
    const token = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header ?? "")?.[1];
    if (!token) return undefined;
    const hash = digest(token);
    const now = this.now();
    let authenticated: RunContext | undefined;
    for (const [runId, entry] of this.runs) {
      if (entry.expires <= now || entry.context.signal.aborted) {
        this.runs.delete(runId);
      } else if (timingSafeEqual(hash, entry.hash)) {
        entry.expires = now + ttlMs;
        authenticated = entry.context;
      }
    }
    return authenticated;
  }

  touch(runId: string) {
    const entry = this.runs.get(runId);
    if (entry && entry.expires > this.now() && !entry.context.signal.aborted)
      entry.expires = this.now() + ttlMs;
  }

  revoke(runId: string) {
    this.runs.delete(runId);
  }
}
