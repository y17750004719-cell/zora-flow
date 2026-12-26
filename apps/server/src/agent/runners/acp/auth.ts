import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ActiveProcessRegistry } from "../../process-registry.js";
import { buildSanitizedCodexEnv } from "../codex/sandbox.js";
import { connectAcp } from "./client.js";
import { getAcpThinkingOptions } from "./thinking-options.js";

/** Each authentication attempt owns its connection and temporary workspace. */
export function createAcpAuthService(
  resolveLaunch: (id: string) => Promise<{ command: string; args: string[] }>,
  processes: ActiveProcessRegistry,
  resolveEnv: (
    id: string,
    accountId: string,
  ) => Promise<NodeJS.ProcessEnv> = async () => buildSanitizedCodexEnv(),
) {
  type Session = {
    agentId: string;
    client: ReturnType<typeof connectAcp>;
    cwd: string;
    methods: {
      id: string;
      name: string;
      description?: string;
      terminalCommand?: string;
    }[];
    status: "ready" | "pending" | "completed" | "failed";
    timer: ReturnType<typeof setTimeout>;
  };
  const sessions = new Map<string, Session>();
  let opening = 0;
  const closing = new Map<string, Promise<void>>();
  async function close(id: string) {
    const pending = closing.get(id);
    if (pending) return pending;
    const entry = sessions.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    const task = (async () => {
      await entry.client.close();
      await rm(entry.cwd, { recursive: true, force: true });
      sessions.delete(id);
    })();
    closing.set(id, task);
    try {
      await task;
    } finally {
      closing.delete(id);
    }
  }
  return {
    async models(agentId: string, accountId: string) {
      if (sessions.size + opening >= 4)
        throw new Error("Too many ACP operations");
      opening++;
      try {
        const launch = await resolveLaunch(agentId);
        const env = await resolveEnv(agentId, accountId);
        const cwd = await mkdtemp(join(tmpdir(), "zora-acp-models-"));
        const client = connectAcp({
          ...launch,
          cwd,
          env,
          runId: `models-${randomUUID()}`,
          processes,
          onUpdate: () => {},
        });
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
          const discover = async () => {
            await client.ready;
            const init = await client.agent.request("initialize", {
              protocolVersion: 1,
              clientCapabilities: {},
              clientInfo: { name: "zora", version: "1.0.0" },
            });
            if (init.protocolVersion !== 1)
              throw new Error("Unsupported ACP protocol version");
            const session = await client.agent.request("session/new", {
              cwd,
              mcpServers: [],
            });
            const option = session.configOptions?.find(
              (item) => item.type === "select" && item.category === "model",
            );
            if (!option || option.type !== "select")
              return { models: [], defaultModel: null };
            const values = option.options.flatMap((entry) =>
              "options" in entry ? entry.options : [entry],
            );
            const thinking = getAcpThinkingOptions(
              session.configOptions ?? undefined,
            )?.capability;
            return {
              models: values.map((item) => ({
                id: item.value,
                displayName: item.name,
                ...(thinking ? { thinking } : {}),
                ...(item.description ? { description: item.description } : {}),
              })),
              defaultModel: option.currentValue,
            };
          };
          return await Promise.race([
            discover(),
            new Promise<never>((_, reject) => {
              timeout = setTimeout(
                () => reject(new Error("ACP model discovery timed out")),
                10000,
              );
              timeout.unref();
            }),
          ]);
        } finally {
          if (timeout) clearTimeout(timeout);
          await client.close();
          await rm(cwd, { recursive: true, force: true });
        }
      } finally {
        opening--;
      }
    },
    async open(agentId: string) {
      if (sessions.size + opening >= 4)
        throw new Error("Too many ACP authentication sessions");
      opening++;
      try {
        const launch = await resolveLaunch(agentId);
        const id = randomUUID();
        const cwd = await mkdtemp(join(tmpdir(), "zora-acp-auth-"));
        const client = connectAcp({
          ...launch,
          cwd,
          env: buildSanitizedCodexEnv(),
          runId: `auth-${id}`,
          processes,
          onUpdate: () => {},
        });
        try {
          await client.ready;
          let initializeTimer: ReturnType<typeof setTimeout> | undefined;
          const result = await Promise.race([
            client.agent.request("initialize", {
              protocolVersion: 1,
              clientCapabilities: { auth: { terminal: true } },
              clientInfo: { name: "zora", version: "1.0.0" },
            }),
            new Promise<never>((_, reject) => {
              initializeTimer = setTimeout(
                () => reject(new Error("ACP initialize timed out")),
                10000,
              );
              initializeTimer.unref();
            }),
          ]).finally(() => {
            if (initializeTimer) clearTimeout(initializeTimer);
          });
          if (result.protocolVersion !== 1)
            throw new Error("Unsupported ACP protocol version");
          const quote = (value: string) =>
            `'${value.replaceAll("'", "'\\''")}'`;
          const methods = (result.authMethods ?? []).flatMap((method) => {
            const base = {
              id: method.id,
              name: method.name,
              ...(method.description
                ? { description: method.description }
                : {}),
            };
            if (!("type" in method) || method.type !== "terminal")
              return [base];
            const env = Object.entries(method.env ?? {});
            if (
              env.some(
                ([key]) =>
                  !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) ||
                  /token|secret|password|credential|api_?key/i.test(key),
              )
            )
              return [];
            if (
              [...launch.args, ...(method.args ?? [])].some((arg) =>
                /(?:token|secret|password|credential|api[-_]?key)/i.test(arg),
              )
            )
              return [];
            const terminalCommand = [
              ...env.map(([key, value]) => `${key}=${quote(value)}`),
              quote(launch.command),
              ...launch.args.map(quote),
              ...(method.args ?? []).map(quote),
            ].join(" ");
            return [{ ...base, terminalCommand }];
          });
          const timer = setTimeout(() => {
            void close(id).catch(() =>
              console.warn("[acp-auth] Failed to close authentication process"),
            );
          }, 300_000);
          timer.unref();
          sessions.set(id, {
            agentId,
            client,
            cwd,
            methods,
            status: "ready",
            timer,
          });
          return { id, methods };
        } catch (error) {
          await client.close().catch(() => {});
          await rm(cwd, { recursive: true, force: true });
          throw error;
        }
      } finally {
        opening--;
      }
    },
    start(id: string, methodId: string) {
      const entry = sessions.get(id);
      if (
        !entry ||
        entry.status !== "ready" ||
        !entry.methods.some(
          (method) => method.id === methodId && !method.terminalCommand,
        )
      )
        throw new Error("Invalid authentication method");
      entry.status = "pending";
      void entry.client.agent
        .request("authenticate", { methodId })
        .then(() => {
          if (sessions.get(id) === entry) entry.status = "completed";
        })
        .catch(() => {
          if (sessions.get(id) === entry) entry.status = "failed";
        });
      return { status: entry.status };
    },
    get(id: string) {
      const entry = sessions.get(id);
      return entry ? { status: entry.status, agentId: entry.agentId } : null;
    },
    close,
    async dispose() {
      await Promise.all([...sessions.keys()].map(close));
    },
  };
}
