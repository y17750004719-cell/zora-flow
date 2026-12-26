"use client";

import { useCallback, useEffect } from "react";

import type { useToast } from "../components/toast";
import { useAgentModel } from "./use-agent-model";
import { useAgentRunners } from "./use-agent-runners";
import type { useChatSessions } from "./use-chat-sessions";
import {
  effectiveThinkingEffort,
  useThinkingEffort,
} from "./use-thinking-effort";

import { useLatestRef } from "./use-latest-ref";
export function useChatSidebarAgentConfig({
  accessToken,
  activeSessionId,
  sessions,
  showToast,
}: {
  accessToken: string;
  activeSessionId: string | null;
  sessions: ReturnType<typeof useChatSessions>["sessions"];
  showToast: NonNullable<ReturnType<typeof useToast>>["toast"];
}) {
  const agentModelDirectory = useAgentModel();
  const {
    model: selectedAgentModel,
    activeModel,
    models,
    defaultModel,
    validateModel,
    catalogStatus: agentCatalogStatus,
    retryCatalog: retryAgentCatalog,
  } = agentModelDirectory;
  const activeSession = sessions.find(({ id }) => id === activeSessionId);
  const agentRunners = useAgentRunners(accessToken, activeSession);
  const [defaultThinkingEffort] = useThinkingEffort(
    agentRunners.overview?.defaultReasoningEffort,
  );
  const engine = agentRunners.selectedEngine;
  const externalAgent = agentRunners.enabledAgents.find(
    ({ id }) => id === engine,
  );
  const builtinModel =
    agentRunners.builtinModel === undefined
      ? activeModel
      : validateModel(agentRunners.builtinModel);
  const agentModelRef = useLatestRef(builtinModel);
  const activeModelInfo =
    engine === "builtin"
      ? models?.find(({ id }) => id === (builtinModel ?? defaultModel))
      : agentRunners.allExternalModels[engine]?.find(
          ({ id }) => id === agentRunners.externalModel,
        );
  const thinkingEffort =
    agentRunners.sessionThinkingEffort ??
    (engine === "codex"
      ? agentRunners.codex?.config.defaultReasoningEffort
      : externalAgent?.config.defaultReasoningEffort) ??
    defaultThinkingEffort;
  const runnerRequestRef = useLatestRef({
    engine,
    model: agentRunners.externalModel,
    effort: effectiveThinkingEffort(thinkingEffort, activeModelInfo),
  });
  const thinkingEffortRef = useLatestRef({
    selected: thinkingEffort,
    models,
    defaultModel,
  });
  const validateModelRef = useLatestRef(validateModel);

  useEffect(() => {
    if (agentRunners.disabledSessionEngine) {
      showToast(
        `${agentRunners.requestedEngineName} 已停用，已切回 Zora 内置。`,
        "info",
        {
          id: `agent-disabled-${activeSessionId ?? "new"}`,
        },
      );
    }
  }, [
    activeSessionId,
    agentRunners.disabledSessionEngine,
    agentRunners.requestedEngineName,
    showToast,
  ]);
  const availableAlternates =
    agentRunners.accountProvider?.accounts.filter(
      (account) =>
        account.id !== agentRunners.selectedAccount &&
        !account.paused &&
        agentRunners.accountProvider?.accountStatuses?.[account.id]?.loggedIn &&
        ![
          agentRunners.accountProvider?.accountStatuses?.[account.id]
            ?.rateLimits?.primary,
          agentRunners.accountProvider?.accountStatuses?.[account.id]
            ?.rateLimits?.secondary,
        ].some((window) => window && window.usedPercent >= 100),
    ) ?? [];
  const alternate = availableAlternates[0];
  const alternateAccount = alternate
    ? {
        id: alternate.id,
        label:
          alternate.label ??
          agentRunners.accountProvider?.accountStatuses?.[alternate.id]
            ?.email ??
          (alternate.id === "system" ? "系统默认" : alternate.id),
      }
    : undefined;
  const resolveAlternateAccount = (id: string) => {
    const account = availableAlternates.find((item) => item.id === id);
    if (!account) return undefined;
    return {
      id,
      label:
        account.label ??
        agentRunners.accountProvider?.accountStatuses?.[id]?.email ??
        (id === "system" ? "系统默认" : id),
    };
  };
  const switchToBuiltin = useCallback(() => {
    agentRunners.selectEngine("builtin");
  }, [agentRunners.selectEngine]);
  return {
    agentModelDirectory,
    selectedAgentModel,
    models,
    defaultModel,
    agentCatalogStatus,
    retryAgentCatalog,
    agentRunners,
    activeModelInfo,
    thinkingEffort,
    agentModelRef,
    runnerRequestRef,
    thinkingEffortRef,
    validateModelRef,
    alternateAccount,
    resolveAlternateAccount,
    switchToBuiltin,
  };
}
