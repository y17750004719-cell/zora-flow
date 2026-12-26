import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  type AgentConfig,
  type AgentEngineId,
  type AgentRunnerDefaultsUpdate,
  type CodexRunnerConfig,
  type ExternalAgentRunnerId,
  type GlobalAgentPermissionMode,
  type ThinkingEffort,
  agentAccountIdSchema,
  agentAccountMetaSchema,
  agentConfigSchema,
  agentEngineIdSchema,
  agentRunnerDefaultsUpdateSchema,
  codexRunnerConfigSchema,
  globalAgentPermissionModeSchema,
  managedAgentInstallSchema,
  thinkingEffortSchema,
} from "@zora/shared";
import { z } from "zod";
import { structuredLogger } from "../utils/structured-logger.js";
import { resolveDataRoot } from "./data-root.js";
import { atomicWrite, createSerialQueue } from "./runtime-provider-config.js";

const usageProviderConfigSchema = z
  .object({
    enabled: z.boolean(),
    connectionMode: z.enum(["reuse-provider", "dedicated-key"]),
    region: z.enum(["cn", "overseas"]).optional(),
    model: z.string().trim().min(1).max(200).optional(),
    credentialKind: z.enum(["api-key", "cookie"]).optional(),
    workspaceId: z
      .string()
      .regex(/^(org|wrk|wk)_[A-Za-z0-9]+$/)
      .optional(),
  })
  .strict();
const stateSchema = z
  .object({
    schemaVersion: z.literal(2),
    defaultEngine: z
      .custom<AgentEngineId>(
        (value) => agentEngineIdSchema.safeParse(value).success,
      )
      .default("builtin"),
    defaultReasoningEffort: z
      .custom<ThinkingEffort>(
        (value) => thinkingEffortSchema.safeParse(value).success,
      )
      .default("default"),
    globalPermissionMode: z
      .custom<GlobalAgentPermissionMode>(
        (value) => globalAgentPermissionModeSchema.safeParse(value).success,
      )
      .default("safe"),
    autoSwitchAccounts: z.boolean().default(false),
    accountCooldowns: z
      .record(z.string(), z.number().finite().nonnegative())
      .optional(),
    agents: z.record(
      z.string(),
      z
        .unknown()
        .transform((value): AgentConfig => agentConfigSchema.parse(value)),
    ),
    usageProviders: z.record(z.string(), usageProviderConfigSchema).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    for (const id of Object.keys(value.agents)) {
      if (!agentEngineIdSchema.safeParse(id).success || id === "builtin")
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "Invalid agent id",
        });
    }
  });
type State = z.infer<typeof stateSchema>;
const systemAccount = () => ({
  id: "system",
  kind: "system" as const,
  paused: false,
  createdAt: new Date().toISOString(),
});
const newAgent = () => agentConfigSchema.parse({ accounts: [systemAccount()] });
const initialState = () =>
  stateSchema.parse({ schemaVersion: 2, agents: { codex: newAgent() } });

function migrateState(input: unknown): { state: State; migrated: boolean } {
  const object = z.record(z.string(), z.unknown()).parse(input);
  if (object.schemaVersion === 2)
    return { state: stateSchema.parse(object), migrated: false };
  if (object.schemaVersion !== undefined && object.schemaVersion !== 1)
    throw new Error("Unsupported runner config version");
  const legacy = z
    .object({
      schemaVersion: z.literal(1).optional(),
      defaultEngine: z
        .custom<AgentEngineId>(
          (value) => agentEngineIdSchema.safeParse(value).success,
        )
        .default("builtin"),
      defaultReasoningEffort: z
        .custom<ThinkingEffort>(
          (value) => thinkingEffortSchema.safeParse(value).success,
        )
        .default("default"),
      runners: z
        .object({
          codex: z
            .unknown()
            .transform(
              (value): CodexRunnerConfig =>
                codexRunnerConfigSchema.strict().parse(value),
            ),
        })
        .strict()
        .default({ codex: codexRunnerConfigSchema.parse({}) }),
    })
    .strict()
    .parse(object);
  return {
    migrated: true,
    state: stateSchema.parse({
      schemaVersion: 2,
      defaultEngine: legacy.defaultEngine,
      defaultReasoningEffort: legacy.defaultReasoningEffort,
      agents: {
        codex: { ...legacy.runners.codex, accounts: [systemAccount()] },
      },
    }),
  };
}

function contains(parent: string, candidate: string) {
  const path = relative(parent, candidate);
  return (
    path === "" ||
    (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`))
  );
}

export async function validateAgentRunnerWorkspace(
  path: string,
  dataRoot: string,
) {
  if (!isAbsolute(path))
    throw new Error("Workspace must be an absolute directory.");
  const candidate = await realpath(path);
  const [data, home] = await Promise.all([
    realpath(dataRoot),
    realpath(homedir()),
  ]);
  const protectedRoots = await Promise.all(
    [
      "/System",
      "/usr",
      "/bin",
      "/sbin",
      "/etc",
      "/private/etc",
      ...[".ssh", ".gnupg", ".codex", ".claude", ".aws"].map((name) =>
        join(home, name),
      ),
    ].map((root) =>
      realpath(root).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
        return root;
      }),
    ),
  );
  if (
    candidate === resolve(sep) ||
    candidate === home ||
    [resolve(path), candidate].some(
      (entry) =>
        [resolve(dataRoot), data].some(
          (root) => contains(root, entry) || contains(entry, root),
        ) ||
        protectedRoots.some(
          (root) => contains(root, entry) || contains(entry, root),
        ),
    )
  )
    throw new Error("Workspace overlaps a protected directory.");
  if (!(await stat(candidate)).isDirectory())
    throw new Error("Workspace must be a directory.");
  return candidate;
}

export function createRuntimeAgentRunnerConfigStore(
  dataRoot = resolveDataRoot(),
) {
  const file = join(dataRoot, "agent-runners.json");
  const enqueue = createSerialQueue();
  let state = initialState();
  let invalidFile = false;
  let installed = new Set<string>();
  const listeners = new Set<() => void>();

  // Preserve the existing Codex API as a computed view; never persist a second copy.
  const getState = () => {
    const copy = structuredClone(state);
    for (const id of installed) {
      const agent = copy.agents[id] ?? newAgent();
      if (!invalidFile && !agent.explicitlyDisabled)
        copy.agents[id] = { ...agent, enabled: true };
    }
    const codex = copy.agents.codex ?? newAgent();
    const runners: Record<string, CodexRunnerConfig> & {
      codex: CodexRunnerConfig;
    } = {
      codex: codexRunnerConfigSchema.parse({
        ...codex,
        permissionMode:
          codex.permissionMode === "inherit"
            ? copy.globalPermissionMode
            : codex.permissionMode,
      }),
    };
    for (const [id, config] of Object.entries(copy.agents)) {
      runners[id] = codexRunnerConfigSchema.parse({
        ...config,
        permissionMode:
          config.permissionMode === "inherit"
            ? copy.globalPermissionMode
            : config.permissionMode,
      });
    }
    return { ...copy, runners };
  };
  async function validatePermissions(next: State) {
    for (const agent of Object.values(next.agents)) {
      const effective =
        agent.permissionMode === "inherit"
          ? next.globalPermissionMode
          : agent.permissionMode;
      if (effective === "workspace" && (agent.enabled || agent.workspaceDir))
        await validateAgentRunnerWorkspace(agent.workspaceDir ?? "", dataRoot);
    }
  }
  async function save(candidate: State) {
    if (invalidFile)
      throw new Error("Runner config is invalid; refusing to overwrite it.");
    const next = stateSchema.parse(candidate);
    await validatePermissions(next);
    await mkdir(dataRoot, { recursive: true });
    await atomicWrite(file, `${JSON.stringify(next, null, 2)}\n`, 0o600);
    state = next;
    for (const listener of listeners) listener();
    return getState();
  }
  function checkedId(id: string) {
    const parsed = agentEngineIdSchema.parse(id);
    if (parsed === "builtin") throw new Error("Invalid external agent id.");
    return parsed;
  }
  function requireAgent(id: string) {
    const agent = state.agents[checkedId(id)];
    if (!agent) throw new Error("Agent not found.");
    return agent;
  }
  async function changeAgent(id: string, agent: AgentConfig) {
    const next = { ...state, agents: { ...state.agents, [id]: agent } };
    if (next.defaultEngine === id && !agent.enabled)
      next.defaultEngine = "builtin";
    return save(next);
  }
  return {
    getState,
    getDetectionConfigs: () => structuredClone(state.agents),
    setCodexDetected(available: boolean) {
      if (available) installed.add("codex");
      else installed.delete("codex");
    },
    setDetectedAgents(
      detections: readonly { id: string; sources: readonly unknown[] }[],
    ) {
      installed = new Set(
        detections.filter(({ sources }) => sources.length).map(({ id }) => id),
      );
      return getState();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    initialize: () =>
      enqueue(async () => {
        let next = initialState();
        let migrated = false;
        invalidFile = false;
        try {
          const handle = await open(
            file,
            constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
          );
          try {
            if (!(await handle.stat()).isFile())
              throw new Error("Invalid runner config file.");
            ({ state: next, migrated } = migrateState(
              JSON.parse(await handle.readFile("utf8")),
            ));
            await validatePermissions(next);
            await handle.chmod(0o600);
          } finally {
            await handle.close();
          }
          if (migrated) return save(next);
        } catch (error) {
          next = initialState();
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            invalidFile = true;
            structuredLogger.warn("agent_runner_config_invalid", {});
          }
        }
        state = next;
        return getState();
      }),
    updateDefaults: (patch: AgentRunnerDefaultsUpdate) =>
      enqueue(async () => {
        const next = stateSchema.parse({
          ...state,
          ...agentRunnerDefaultsUpdateSchema.strict().parse(patch),
        });
        if (
          next.defaultEngine !== "builtin" &&
          !getState().agents[next.defaultEngine]?.enabled
        )
          throw new Error("agent_runner_disabled");
        return save(next);
      }),
    setAutoSwitchAccounts: (enabled: boolean) =>
      enqueue(() =>
        save({ ...state, autoSwitchAccounts: z.boolean().parse(enabled) }),
      ),
    setAccountCooldown: (key: string, until: number) =>
      enqueue(() => {
        const name = z.string().min(1).max(500).parse(key);
        const now = Date.now();
        const cooldowns = Object.fromEntries(
          Object.entries(state.accountCooldowns ?? {}).filter(
            ([, value]) => value > now,
          ),
        );
        cooldowns[name] = z.number().finite().nonnegative().parse(until);
        return save({ ...state, accountCooldowns: cooldowns });
      }),
    setUsageProviderConfig: (
      id: string,
      input: z.infer<typeof usageProviderConfigSchema>,
    ) =>
      enqueue(() => {
        const provider = z
          .enum([
            "deepseek",
            "zcode",
            "opencode-go",
            "minimax",
            "cursor",
            "grok",
          ])
          .parse(id);
        return save({
          ...state,
          usageProviders: {
            ...state.usageProviders,
            [provider]: usageProviderConfigSchema.parse(input),
          },
        });
      }),
    setManagedInstall: (
      id: string,
      install: AgentConfig["managedInstall"] | null,
    ) =>
      enqueue(async () => {
        checkedId(id);
        const current = state.agents[id] ?? newAgent();
        const { managedInstall: _previous, ...base } = current;
        const agent = agentConfigSchema.parse({
          ...base,
          ...(install
            ? { managedInstall: managedAgentInstallSchema.parse(install) }
            : {}),
        });
        return changeAgent(id, agent);
      }),
    updateAgentConfig: (
      id: string,
      patch: { [K in keyof AgentConfig]?: AgentConfig[K] | undefined },
    ) =>
      enqueue(async () => {
        checkedId(id);
        const parsedPatch = agentConfigSchema
          .innerType()
          .partial()
          .omit({
            accounts: true,
            activeAccountId: true,
            managedInstall: true,
            explicitlyDisabled: true,
          })
          .strict()
          .parse(patch);
        const agent = agentConfigSchema.parse({
          ...(state.agents[id] ?? newAgent()),
          ...parsedPatch,
          ...(parsedPatch.enabled === undefined
            ? {}
            : {
                explicitlyDisabled: parsedPatch.enabled ? undefined : true,
              }),
        });
        return changeAgent(id, agent);
      }),
    resolveEffectivePermission: (id: string) =>
      enqueue(async () => {
        const agent = requireAgent(id);
        const mode =
          agent.permissionMode === "inherit"
            ? state.globalPermissionMode
            : agent.permissionMode;
        if (mode === "workspace")
          await validateAgentRunnerWorkspace(
            agent.workspaceDir ?? "",
            dataRoot,
          );
        return mode;
      }),
    updateRunnerConfig: (
      id: ExternalAgentRunnerId,
      patch: Partial<CodexRunnerConfig>,
      validator?: (config: CodexRunnerConfig) => void | Promise<void>,
    ) =>
      enqueue(async () => {
        const legacy = codexRunnerConfigSchema.parse({
          ...getState().runners[id],
          enabled: state.agents[id]?.enabled ?? false,
          ...patch,
        });
        if (legacy.permissionMode === "workspace")
          await validateAgentRunnerWorkspace(
            legacy.workspaceDir ?? "",
            dataRoot,
          );
        await validator?.(structuredClone(legacy));
        const current = state.agents[id] ?? newAgent();
        const agent = agentConfigSchema.parse({
          ...current,
          ...legacy,
          ...(patch.enabled === undefined
            ? {}
            : {
                explicitlyDisabled: patch.enabled ? undefined : true,
              }),
          permissionMode: patch.permissionMode ?? current.permissionMode,
        });
        return changeAgent(id, agent);
      }),
    addManagedAccount: (
      id: string,
      input: { id?: string; label?: string } = {},
    ) =>
      enqueue(async () => {
        const agent = requireAgent(id);
        const options = z
          .object({
            id: z.string().min(1).max(80).optional(),
            label: z.string().min(1).max(200).optional(),
          })
          .strict()
          .parse(input);
        const accountId =
          options.id !== undefined
            ? agentAccountIdSchema.parse(options.id)
            : `acc_${randomUUID()}`;
        if (
          accountId === "system" ||
          agent.accounts.some((entry) => entry.id === accountId)
        )
          throw new Error("Invalid managed account id.");
        const account = agentAccountMetaSchema.parse({
          id: accountId,
          kind: "managed",
          paused: false,
          createdAt: new Date().toISOString(),
          ...(options.label !== undefined ? { label: options.label } : {}),
        });
        await changeAgent(id, {
          ...agent,
          accounts: [...agent.accounts, account],
        });
        return account;
      }),
    updateAccount: (
      id: string,
      accountId: string,
      patch: { label?: string | null; paused?: boolean },
    ) =>
      enqueue(async () => {
        const agent = requireAgent(id);
        const parsed = z
          .object({
            label: z.string().min(1).max(200).nullable().optional(),
            paused: z.boolean().optional(),
          })
          .strict()
          .parse(patch);
        if (!agent.accounts.some((account) => account.id === accountId))
          throw new Error("Account not found.");
        const accounts = agent.accounts.map((account) => {
          if (account.id !== accountId) return account;
          const { label, ...rest } = account;
          return agentAccountMetaSchema.parse({
            ...rest,
            ...(parsed.label === null ? {} : { label: parsed.label ?? label }),
            ...(parsed.paused === undefined ? {} : { paused: parsed.paused }),
          });
        });
        return changeAgent(id, { ...agent, accounts });
      }),
    setActiveAccount: (id: string, accountId: string) =>
      enqueue(async () => {
        const agent = requireAgent(id);
        if (!agent.accounts.some((account) => account.id === accountId))
          throw new Error("Account not found.");
        return changeAgent(id, { ...agent, activeAccountId: accountId });
      }),
    reorderAccounts: (id: string, orderedIds: string[]) =>
      enqueue(async () => {
        const agent = requireAgent(id);
        const ids = z.array(z.string()).parse(orderedIds);
        const byId = new Map(
          agent.accounts.map((account) => [account.id, account]),
        );
        if (
          ids.length !== byId.size ||
          new Set(ids).size !== ids.length ||
          ids.some((accountId) => !byId.has(accountId))
        )
          throw new Error("Invalid account order.");
        return changeAgent(id, {
          ...agent,
          accounts: ids.map((accountId) => {
            const account = byId.get(accountId);
            if (!account) throw new Error("Invalid account order.");
            return account;
          }),
        });
      }),
    removeManagedAccount: (id: string, accountId: string) =>
      enqueue(async () => {
        const agent = requireAgent(id);
        const account = agent.accounts.find((entry) => entry.id === accountId);
        if (!account || account.kind !== "managed")
          throw new Error("Cannot remove account.");
        return changeAgent(id, {
          ...agent,
          activeAccountId:
            agent.activeAccountId === accountId
              ? "system"
              : agent.activeAccountId,
          accounts: agent.accounts.filter((entry) => entry.id !== accountId),
        });
      }),
  };
}

export type RuntimeAgentRunnerConfigStore = ReturnType<
  typeof createRuntimeAgentRunnerConfigStore
>;
