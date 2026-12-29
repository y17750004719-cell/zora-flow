"use client";
import type { useChatSidebarAgentConfig } from "./use-chat-sidebar-agent-config";

import { useCallback, useEffect, useRef, useState } from "react";

import type {
  ImageGenerationPreference,
  VideoGenerationPreference,
} from "@zora/shared";
import {
  parseStoredImagePreference,
  parseStoredVideoPreference,
} from "@zora/shared";
import {
  normalizeAgentModelValue,
  type useAgentModel,
} from "./use-agent-model";
import {
  INITIAL_AGENT_MODEL_KEY,
  INITIAL_ATTACHMENTS_KEY,
  INITIAL_IMAGE_GENERATION_PREFERENCE_KEY,
  INITIAL_VIDEO_GENERATION_PREFERENCE_KEY,
} from "./use-create-project";
import type { ReadyAttachment } from "./use-image-attachments";
import type { useImageModelPreference } from "./use-image-model-preference";
import type { useVideoModelPreference } from "./use-video-model-preference";

import type { RefObject } from "react";
import type { SendHandler } from "../lib/chat-send-helpers";
export function useChatSidebarInitialPrompt({
  initialPrompt,
  initialPromptSent,
  sessionsLoading,
  connected,
  agentModelRef,
  validateModelRef,
  validatePreferenceRef,
  validateVideoPreferenceRef,
  handleSend,
  activeSessionIdRef,
  agentCatalogStatus,
  imageCatalogStatus,
  videoCatalogStatus,
  initialCatalogTimeoutMs,
  selectedAgentModel,
  imagePreference,
  videoPreference,
  thinkingEffort,
  streaming,
  retryAgentCatalog,
  retryImageCatalog,
  retryVideoCatalog,
}: {
  initialPrompt?: string | undefined;
  initialPromptSent: RefObject<boolean>;
  sessionsLoading: boolean;
  connected: boolean;
  agentModelRef: RefObject<string | null>;
  validateModelRef: RefObject<
    ReturnType<typeof useChatSidebarAgentConfig>["validateModelRef"]["current"]
  >;
  validatePreferenceRef: RefObject<
    ReturnType<typeof useImageModelPreference>["validatePreference"]
  >;
  validateVideoPreferenceRef: RefObject<
    ReturnType<typeof useVideoModelPreference>["validatePreference"]
  >;
  handleSend: SendHandler;
  activeSessionIdRef: RefObject<string | null>;
  agentCatalogStatus: ReturnType<typeof useAgentModel>["catalogStatus"];
  imageCatalogStatus: ReturnType<
    typeof useImageModelPreference
  >["catalogStatus"];
  videoCatalogStatus: ReturnType<
    typeof useVideoModelPreference
  >["catalogStatus"];
  initialCatalogTimeoutMs: number;
  selectedAgentModel: ReturnType<typeof useAgentModel>["model"];
  imagePreference: ReturnType<typeof useImageModelPreference>["preference"];
  videoPreference: ReturnType<typeof useVideoModelPreference>["preference"];
  thinkingEffort: import("@zora/shared").ThinkingEffort;
  streaming: boolean;
  retryAgentCatalog: ReturnType<typeof useAgentModel>["retryCatalog"];
  retryImageCatalog: ReturnType<typeof useImageModelPreference>["retryCatalog"];
  retryVideoCatalog: ReturnType<typeof useVideoModelPreference>["retryCatalog"];
}) {
  const [initialSendIssue, setInitialSendIssue] = useState<string | null>(null);
  const [initialCatalogTimedOut, setInitialCatalogTimedOut] = useState(false);
  const initialPayloadRef = useRef<{
    attachments: ReadyAttachment[];
    imagePreference?: ImageGenerationPreference;
    videoPreference?: VideoGenerationPreference;
    agentModel?: string;
  } | null>(null);
  if (initialPayloadRef.current === null) {
    try {
      const attachments = sessionStorage.getItem(INITIAL_ATTACHMENTS_KEY);
      const imagePreference = parseStoredImagePreference(
        sessionStorage.getItem(INITIAL_IMAGE_GENERATION_PREFERENCE_KEY),
      );
      const videoPreference = parseStoredVideoPreference(
        sessionStorage.getItem(INITIAL_VIDEO_GENERATION_PREFERENCE_KEY),
      );
      const agentModel = sessionStorage.getItem(INITIAL_AGENT_MODEL_KEY);
      initialPayloadRef.current = {
        attachments: attachments
          ? (JSON.parse(attachments) as ReadyAttachment[])
          : [],
        ...(imagePreference ? { imagePreference } : {}),
        ...(videoPreference ? { videoPreference } : {}),
        ...(agentModel ? { agentModel } : {}),
      };
    } catch {
      initialPayloadRef.current = { attachments: [] };
    }
  }

  // ── Auto-send initial prompt ──
  useEffect(() => {
    if (
      !initialPrompt ||
      sessionsLoading ||
      !connected ||
      initialPromptSent.current
    )
      return;

    const payload = initialPayloadRef.current ?? { attachments: [] };
    const explicitModel = payload.agentModel
      ? normalizeAgentModelValue(payload.agentModel)
      : selectedAgentModel;
    const explicitImage = payload.imagePreference ?? imagePreference;
    const explicitVideo = payload.videoPreference ?? videoPreference;
    const needsAgentCatalog = explicitModel !== null;
    const needsImageCatalog =
      explicitImage?.mode === "manual" ||
      explicitImage?.mode === "agent-native";
    const needsVideoCatalog = explicitVideo?.mode === "manual";
    const status = [
      ...(needsAgentCatalog || thinkingEffort !== "default"
        ? [agentCatalogStatus]
        : []),
      ...(needsImageCatalog ? [imageCatalogStatus] : []),
      ...(needsVideoCatalog ? [videoCatalogStatus] : []),
    ];
    if (status.includes("error")) {
      setInitialSendIssue("模型目录加载失败，提示词、模型选择与附件已保留。");
      return;
    }
    if (initialCatalogTimedOut) return;
    if (status.includes("loading")) {
      const timeout = setTimeout(() => {
        setInitialCatalogTimedOut(true);
        setInitialSendIssue("模型目录加载超时，提示词、模型选择与附件已保留。");
      }, initialCatalogTimeoutMs);
      return () => clearTimeout(timeout);
    }
    const verifiedModel = explicitModel
      ? validateModelRef.current(explicitModel)
      : null;
    const verifiedImage = validatePreferenceRef.current(explicitImage);
    const verifiedVideo = validateVideoPreferenceRef.current(explicitVideo);
    if (
      (needsAgentCatalog && !verifiedModel) ||
      (explicitImage?.mode === "manual" && !verifiedImage) ||
      (needsVideoCatalog && !verifiedVideo)
    ) {
      setInitialSendIssue("所选模型当前不可用，提示词、模型选择与附件已保留。");
      return;
    }
    setInitialSendIssue(null);
    const timer = setTimeout(() => {
      if (!activeSessionIdRef.current || initialPromptSent.current) return;
      initialPromptSent.current = true;
      agentModelRef.current = verifiedModel;
      for (const key of [
        INITIAL_ATTACHMENTS_KEY,
        INITIAL_IMAGE_GENERATION_PREFERENCE_KEY,
        INITIAL_VIDEO_GENERATION_PREFERENCE_KEY,
        INITIAL_AGENT_MODEL_KEY,
      ])
        sessionStorage.removeItem(key);
      void handleSend(initialPrompt, payload.attachments, {
        image: verifiedImage,
        video: verifiedVideo,
      });
    }, 0);
    return () => clearTimeout(timer);
  }, [
    initialPrompt,
    initialPromptSent,
    agentModelRef,
    validateModelRef,
    validatePreferenceRef,
    validateVideoPreferenceRef,
    sessionsLoading,
    connected,
    handleSend,
    activeSessionIdRef,
    agentCatalogStatus,
    imageCatalogStatus,
    videoCatalogStatus,
    initialCatalogTimeoutMs,
    selectedAgentModel,
    imagePreference,
    videoPreference,
    initialCatalogTimedOut,
    thinkingEffort,
  ]);

  const retryInitialSend = useCallback(() => {
    setInitialSendIssue(null);
    setInitialCatalogTimedOut(false);
    retryAgentCatalog();
    retryImageCatalog();
    retryVideoCatalog();
  }, [retryAgentCatalog, retryImageCatalog, retryVideoCatalog]);
  const sendInitialWithDefault = useCallback(() => {
    if (
      !initialPrompt ||
      initialPromptSent.current ||
      !activeSessionIdRef.current ||
      !connected ||
      streaming
    )
      return;
    const payload = initialPayloadRef.current;
    initialPromptSent.current = true;
    agentModelRef.current = null;
    for (const key of [
      INITIAL_ATTACHMENTS_KEY,
      INITIAL_IMAGE_GENERATION_PREFERENCE_KEY,
      INITIAL_VIDEO_GENERATION_PREFERENCE_KEY,
      INITIAL_AGENT_MODEL_KEY,
    ])
      sessionStorage.removeItem(key);
    setInitialSendIssue(null);
    void handleSend(initialPrompt, payload?.attachments ?? [], {});
  }, [
    activeSessionIdRef,
    initialPromptSent,
    agentModelRef,
    handleSend,
    initialPrompt,
    streaming,
    connected,
  ]);

  return { initialSendIssue, retryInitialSend, sendInitialWithDefault };
}
