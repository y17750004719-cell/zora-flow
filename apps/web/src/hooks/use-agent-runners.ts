"use client";

import {
  type AcpModel,
  type AgentCenterOverview,
  fetchAcpModels,
  fetchAgentCenter,
} from "@/lib/agent-center-api";
import { fetchAgentRunners, probeAgentRunner } from "@/lib/agent-runners-api";
import { subscribeModelDirectoryChanges } from "@/lib/model-directory-sync";
import {
  EMPTY_PROVIDER_ACCOUNTS_SNAPSHOT,
  getProviderAccountsSnapshot,
  loadProviderAccounts,
  subscribeProviderAccounts,
} from "@/lib/provider-accounts-store";
import type {
  AgentEngineId,
  AgentRunnersOverviewResponse,
  ChatSessionSummary,
  ThinkingEffort,
} from "@zora/shared";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

type SessionSelection = {
  engine?: AgentEngineId;
  model?: string | null;
  effort?: ThinkingEffort;
};

type ExternalCatalog = {
  models: AcpModel[];
  defaultModel?: string | null;
};

export function useAgentRunners(
  token: string | undefined,
  session?: Pick<
    ChatSessionSummary,
    "id" | "agentEngine" | "agentModel" | "reasoningEffort"
  >,
) {
  const [loaded, setLoaded] = useState<{
    token: string;
    overview: AgentRunnersOverviewResponse;
  }>();
  const [center, setCenter] = useState<{
    token: string;
    data: AgentCenterOverview;
  }>();
  const [selections, setSelections] = useState<
    Record<string, SessionSelection>
  >({});
  const [catalogs, setCatalogs] = useState<Record<string, ExternalCatalog>>({});
  const selectedKey = JSON.stringify([token, session?.id]);
  const current = selections[selectedKey];
  const updateSelection = (
    update: (previous: SessionSelection) => SessionSelection,
  ) =>
    setSelections((previous) => ({
      ...previous,
      [selectedKey]: update(previous[selectedKey] ?? {}),
    }));

  const subscribeAccounts = useCallback(
    (listener: () => void) => subscribeProviderAccounts(token, listener),
    [token],
  );
  const getAccountsSnapshot = useCallback(
    () => getProviderAccountsSnapshot(token),
    [token],
  );
  const accountsSnapshot = useSyncExternalStore(
    subscribeAccounts,
    getAccountsSnapshot,
    () => EMPTY_PROVIDER_ACCOUNTS_SNAPSHOT,
  );

  useEffect(() => {
    if (!token) return;
    let revision = 0;
    const refresh = () => {
      const request = ++revision;
      void fetchAgentCenter(token)
        .then((data) => {
          if (request === revision) setCenter({ token, data });
        })
        .catch(() => {});
      void fetchAgentRunners(token)
        .then(async (overview) => {
          if (request !== revision) return;
          setLoaded({ token, overview });
          const codex = overview.runners.find(
            (runner) => runner.id === "codex",
          );
          if (codex?.enabled && !codex.probe) {
            const probe = await probeAgentRunner(token);
            if (request === revision)
              setLoaded({
                token,
                overview: {
                  ...overview,
                  runners: overview.runners.map((runner) =>
                    runner === codex ? { ...runner, probe } : runner,
                  ),
                },
              });
          }
        })
        .catch(() => {});
    };
    const unsubscribe = subscribeModelDirectoryChanges(refresh);
    refresh();
    void loadProviderAccounts(token);
    return () => {
      revision++;
      unsubscribe();
    };
  }, [token]);

  const overview = loaded?.token === token ? loaded?.overview : undefined;
  const codex = overview?.runners.find((runner) => runner.id === "codex");
  const requested =
    current?.engine ??
    session?.agentEngine ??
    overview?.defaultEngine ??
    "builtin";
  const centerData = center && center.token === token ? center.data : undefined;
  const enabledAgents =
    centerData?.agents
      .filter((agent) => agent.config.enabled)
      .map((agent) => ({
        ...agent,
        name:
          centerData.catalog.find((item) => item.id === agent.id)?.name ??
          agent.id,
      })) ?? [];
  const isEnabled =
    requested === "builtin" ||
    (requested === "codex" && Boolean(codex?.enabled)) ||
    enabledAgents.some((agent) => agent.id === requested);
  const selectedEngine = isEnabled ? requested : "builtin";
  const providers = accountsSnapshot.overview?.providers;
  const providerFor = (engine: AgentEngineId) =>
    providers?.find(({ id }) => id === engine || engine === `${id}-acp`);
  const accountFor = (engine: AgentEngineId) =>
    providerFor(engine)?.activeAccountId ??
    enabledAgents.find(({ id }) => id === engine)?.config.activeAccountId;
  const accountProvider = providerFor(selectedEngine);
  const selectedAccount = accountFor(selectedEngine);
  const codexAccount = accountFor("codex");
  const probeRevision = useRef(0);
  useEffect(() => {
    if (!token || !codex?.enabled || !codexAccount) return;
    const revision = ++probeRevision.current;
    let cancelled = false;
    const probeRequest = probeAgentRunner(token, true);
    if (!probeRequest) return;
    void probeRequest
      .then((probe) => {
        if (cancelled || revision !== probeRevision.current) return;
        setLoaded((previous) =>
          previous?.token === token
            ? {
                token,
                overview: {
                  ...previous.overview,
                  runners: previous.overview.runners.map((runner) =>
                    runner.id === "codex" ? { ...runner, probe } : runner,
                  ),
                },
              }
            : previous,
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [codex?.enabled, codexAccount, token]);
  const acpCatalogKeys = JSON.stringify(
    enabledAgents
      .filter(
        ({ id }) =>
          id !== "builtin" &&
          id !== "codex" &&
          (session !== undefined || id === selectedEngine),
      )
      .map(({ id }) => [id, accountFor(id) ?? "system"]),
  );
  const loadAcpCatalog = useCallback(
    async (engine: AgentEngineId, account: string) => {
      if (!token) return;
      const key = JSON.stringify([token, engine, account]);
      const result = await fetchAcpModels(token, engine, account);
      setCatalogs((previous) => ({ ...previous, [key]: result }));
    },
    [token],
  );
  useEffect(() => {
    const entries = JSON.parse(acpCatalogKeys) as [AgentEngineId, string][];
    let active = true;
    void (async () => {
      for (const [engine, account] of entries) {
        if (!active) break;
        await loadAcpCatalog(engine, account).catch(() => {});
      }
    })();
    return () => {
      active = false;
    };
  }, [acpCatalogKeys, loadAcpCatalog]);

  const catalogFor = (engine: AgentEngineId) =>
    catalogs[JSON.stringify([token, engine, accountFor(engine) ?? "system"])];
  const allExternalModels: Record<string, AcpModel[]> = {};
  for (const { id } of enabledAgents)
    allExternalModels[id] = catalogFor(id)?.models ?? [];
  if (codex?.enabled) allExternalModels.codex = codex.probe?.models ?? [];

  async function refreshCatalog(engine = selectedEngine) {
    if (!token || engine === "builtin") return;
    if (engine === "codex") {
      const probe = await probeAgentRunner(token, true);
      setLoaded((previous) =>
        previous?.token === token
          ? {
              token,
              overview: {
                ...previous.overview,
                runners: previous.overview.runners.map((runner) =>
                  runner.id === "codex" ? { ...runner, probe } : runner,
                ),
              },
            }
          : previous,
      );
      return;
    }
    await loadAcpCatalog(engine, accountFor(engine) ?? "system");
  }
  const defaultModelFor = (engine: AgentEngineId) =>
    engine === "codex"
      ? (codex?.config.defaultModel ?? codex?.probe?.defaultModel)
      : (enabledAgents.find(({ id }) => id === engine)?.config.defaultModel ??
        catalogFor(engine)?.defaultModel);
  const sessionModel =
    current && current.engine === selectedEngine && current.model !== undefined
      ? current.model
      : session?.agentEngine === selectedEngine
        ? session.agentModel
        : undefined;
  const externalModel =
    selectedEngine === "builtin"
      ? undefined
      : (() => {
          const models = allExternalModels[selectedEngine] ?? [];
          const validIds = new Set(models.map(({ id }) => id));
          const runner = enabledAgents.find(({ id }) => id === selectedEngine);
          const configuredDefault =
            selectedEngine === "codex"
              ? codex?.config.defaultModel
              : runner?.config.defaultModel;
          const probedDefault =
            selectedEngine === "codex"
              ? codex?.probe?.defaultModel
              : catalogFor(selectedEngine)?.defaultModel;
          return (
            [
              sessionModel,
              configuredDefault,
              probedDefault,
              models[0]?.id,
            ].find((id): id is string => Boolean(id && validIds.has(id))) ??
            undefined
          );
        })();

  return {
    overview,
    codex,
    enabledAgents,
    token,
    allExternalModels,
    refreshCatalog,
    defaultModelFor,
    discoveredModels: catalogFor(selectedEngine)?.models ?? [],
    accountProvider,
    selectedAccount,
    selectedEngine,
    requestedEngine: requested,
    requestedEngineName:
      requested === "codex"
        ? "Codex"
        : (centerData?.catalog.find((item) => item.id === requested)?.name ??
          requested),
    disabledSessionEngine: Boolean(
      requested !== "builtin" &&
        (requested === "codex" ? overview : centerData) &&
        !isEnabled,
    ),
    externalModel,
    hasEnabledExternalRunners: Boolean(codex?.enabled || enabledAgents.length),
    builtinModel: selectedEngine === "builtin" ? sessionModel : undefined,
    sessionThinkingEffort:
      current && current.engine === selectedEngine
        ? (current.effort ??
          (session?.agentEngine === selectedEngine
            ? session.reasoningEffort
            : undefined))
        : session?.agentEngine === selectedEngine
          ? session.reasoningEffort
          : undefined,
    selectEffort: (effort: ThinkingEffort) =>
      updateSelection((previous) => ({
        ...previous,
        engine: selectedEngine,
        effort,
      })),
    selectEngine: (engine: AgentEngineId, model?: string) =>
      updateSelection((previous) => ({
        ...(engine === selectedEngine ? previous : {}),
        engine,
        model: model ?? null,
      })),
  };
}
