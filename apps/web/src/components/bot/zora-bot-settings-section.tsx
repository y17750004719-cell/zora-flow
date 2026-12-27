// Adapted from stablyai/orca (src/renderer/src/components/bots/settings-view/BotSettingsSubpage.tsx @ 01a1c30f7c14377447543bff090d305c3462111c), MIT License, Copyright (c) 2026 Lovecast Inc.
"use client";
import {
  AgentAvatarSettingsSection,
  agentAvatarTypeLabels,
} from "@/components/settings/agent-avatar-settings-section";
import { DropdownSelect } from "@/components/ui/dropdown-select";
import { useBotWorkspace } from "@/hooks/use-bot-workspace";
import { botApi } from "@/lib/bot-api";
import type { CanvasImageItem } from "@/lib/canvas-transform";
import { fetchModels, fetchProjects, fetchSkills } from "@/lib/server-api";
import type {
  BotMemoryScope,
  ProjectSummary,
  TidyUpProposal,
} from "@zora/shared";
import { Bot, Brain, Clock, Image, Sparkles, Wand2 } from "lucide-react";
import { useRef } from "react";
import { useCallback, useEffect, useState } from "react";
import { BotHistoryPanel } from "./bot-history-panel";
import { BotIdentityPanel } from "./bot-identity-panel";
import { BotMemoryListPanel } from "./bot-memory-list-panel";
import { BotSettingsGroup, BotSettingsRow } from "./bot-settings-rows";
import { BotSoulEditorPanel } from "./bot-soul-editor-panel";
import { BotTidyUpReviewDialog } from "./bot-tidy-up-review-dialog";
import { BotTopicFilesPanel } from "./bot-topic-files-panel";
import { BotVisualAnchorsPanel } from "./bot-visual-anchors-panel";

type Tab = "home" | "appearance" | "soul" | "memory" | "anchors" | "history";
const titles: Record<Exclude<Tab, "home">, string> = {
  appearance: "画布悬浮形象",
  soul: "灵魂",
  memory: "记忆",
  anchors: "项目视觉锚点",
  history: "变更历史与快照",
};
export function ZoraBotSettingsSection({
  token,
  initialCanvasId,
  initialSection,
  onNavigate,
  images,
  onFocusCanvasNode,
}: {
  token: string;
  initialCanvasId?: string | undefined;
  initialSection?: string | undefined;
  onNavigate?: (tab: "agents") => void;
  images?: CanvasImageItem[] | undefined;
  onFocusCanvasNode?: ((id: string) => void) | undefined;
}) {
  const [tab, setTab] = useState<Tab>(
    initialSection === "soul"
      ? "soul"
      : initialSection === "history"
        ? "history"
        : initialSection === "global"
          ? "memory"
          : initialSection === "project"
            ? "memory"
            : "home",
  );
  const [scope, setScope] = useState<BotMemoryScope>(
    initialSection === "global"
      ? "global"
      : initialSection === "project" || initialCanvasId
        ? "project"
        : "global",
  );
  const rootRef = useRef<HTMLDivElement>(null);
  const lastPage = useRef("");
  function open(page: Exclude<Tab, "home">) {
    lastPage.current = page;
    setTab(page);
  }
  useEffect(() => {
    const root = rootRef.current;
    const scroll = root?.closest<HTMLElement>(".overflow-y-auto");
    if (scroll) scroll.scrollTop = 0;
    if (tab === "home" && lastPage.current)
      root
        ?.querySelector<HTMLButtonElement>(
          `[data-settings-page="${lastPage.current}"]`,
        )
        ?.focus();
    else if (tab !== "home")
      root?.querySelector<HTMLButtonElement>("[data-back]")?.focus();
  }, [tab]);
  const [canvasId, setCanvasId] = useState(initialCanvasId ?? "");
  const [model, setModel] = useState<string | null>(null);
  const [skillCount, setSkillCount] = useState<number | null>(null);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [message, setMessage] = useState("");
  const [proposal, setProposal] = useState<TidyUpProposal | null>(null);
  const workspace = useBotWorkspace(token, canvasId || undefined);
  const report = useCallback(
    (error: unknown) =>
      setMessage(error instanceof Error ? error.message : "操作失败，请重试"),
    [],
  );
  useEffect(() => {
    let active = true;
    void fetchModels(token)
      .then((result) => {
        if (active) setModel(result.defaultModel ?? "未设置");
      })
      .catch(report);
    void fetchSkills(token)
      .then((result) => {
        if (active) setSkillCount(result.skills.length);
      })
      .catch(report);
    void fetchProjects(token)
      .then((result) => {
        if (active) setProjects(result.projects);
      })
      .catch(report);
    return () => {
      active = false;
    };
  }, [token, report]);
  async function run(action: () => Promise<unknown>) {
    setMessage("");
    try {
      await action();
      await workspace.refresh();
      return true;
    } catch (error) {
      report(error);
      return false;
    }
  }
  async function tidy(scope: BotMemoryScope) {
    setMessage("");
    try {
      setProposal(
        (
          await botApi.propose(
            token,
            scope,
            scope === "project" ? canvasId : undefined,
          )
        ).proposal,
      );
    } catch (error) {
      report(error);
    }
  }
  const group =
    scope === "global"
      ? workspace.memory?.global
      : workspace.memory?.project?.canvasId === canvasId
        ? workspace.memory.project
        : undefined;
  return (
    <div ref={rootRef} className="mx-auto w-full max-w-3xl space-y-5 p-6">
      {tab !== "home" && (
        <div className="flex items-center gap-2 text-sm">
          <button
            type="button"
            data-back
            onClick={() => setTab("home")}
            className="rounded text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            Zora 助手
          </button>
          <span aria-hidden="true">/</span>
          <h2 className="font-medium">{titles[tab]}</h2>
        </div>
      )}
      {workspace.profile && (
        <div hidden={tab !== "home"}>
          <BotIdentityPanel
            token={token}
            profile={workspace.profile}
            refresh={workspace.refresh}
            report={report}
          />
        </div>
      )}
      {tab === "home" && (
        <>
          <BotSettingsGroup title="外观与能力">
            <BotSettingsRow
              page="appearance"
              icon={<Sparkles />}
              title="画布悬浮形象"
              detail={
                workspace.profile
                  ? agentAvatarTypeLabels[
                      workspace.profile.profile.ghostAvatar.type
                    ]
                  : "读取中"
              }
              onClick={() => open("appearance")}
            />
            <BotSettingsRow
              page="agents"
              icon={<Bot />}
              title="智能体与模型"
              detail={model ?? "读取中"}
              onClick={() => onNavigate?.("agents")}
            />
            <BotSettingsRow
              page="plugins"
              icon={<Wand2 />}
              title="技能"
              detail={skillCount === null ? "读取中" : `${skillCount} 个技能`}
              onClick={() => {
                window.location.href = "/skills";
              }}
            />
          </BotSettingsGroup>
          <BotSettingsGroup title="灵魂与记忆">
            <BotSettingsRow
              page="soul"
              icon={<Sparkles />}
              title="灵魂"
              detail={
                workspace.soul
                  ? `${workspace.soul.content.length} 字 · ${workspace.soul.personaPresetId ?? "自定义"}`
                  : "读取中"
              }
              onClick={() => open("soul")}
            />
            <BotSettingsRow
              page="memory"
              icon={<Brain />}
              title="记忆"
              detail={
                workspace.memory
                  ? `全局 ${workspace.memory.global.count} 条 · ${workspace.memory.topics.length} 个主题`
                  : "读取中"
              }
              onClick={() => open("memory")}
            />
            <BotSettingsRow
              page="anchors"
              icon={<Image />}
              title="项目视觉锚点"
              detail={
                canvasId
                  ? `${workspace.memory?.anchors?.length ?? 0} 个锚点`
                  : "选择项目管理视觉锚点"
              }
              onClick={() => open("anchors")}
            />
          </BotSettingsGroup>
          <BotSettingsGroup title="历史与维护">
            <BotSettingsRow
              page="history"
              icon={<Clock />}
              title="变更历史与快照"
              detail={`${workspace.history.length} 个快照`}
              onClick={() => open("history")}
            />
          </BotSettingsGroup>
        </>
      )}
      {tab === "appearance" && workspace.profile && (
        <AgentAvatarSettingsSection
          accessToken={token}
          initialConfig={workspace.profile.profile.ghostAvatar}
          onSaved={async (ghostAvatar) => {
            await botApi.updateProfile(token, { ghostAvatar });
            await workspace.refresh();
          }}
        />
      )}
      {(message || workspace.error) && (
        <p role="alert" className="rounded-lg border border-border p-3 text-sm">
          {message || workspace.error}
        </p>
      )}
      {tab === "soul" && workspace.soul && (
        <BotSoulEditorPanel
          soul={workspace.soul}
          save={(content, updatedAt) =>
            run(() => botApi.saveSoul(token, content, updatedAt))
          }
          preset={async (id) => {
            await run(async () => {
              await botApi.preset(token, id);
            });
          }}
        />
      )}
      {(tab === "anchors" || (tab === "memory" && scope === "project")) && (
        <DropdownSelect
          neutral
          label="选择项目"
          value={canvasId}
          onValueChange={setCanvasId}
          options={[
            { value: "", label: "选择项目" },
            ...projects.map((project) => ({
              value: project.primaryCanvas.id,
              label: project.name,
            })),
          ]}
        />
      )}
      {tab === "memory" && (
        <div className="flex gap-2">
          <button
            type="button"
            aria-pressed={scope === "global"}
            onClick={() => setScope("global")}
            className="rounded px-3 py-2 text-sm aria-pressed:bg-foreground/10"
          >
            全局记忆
          </button>
          <button
            type="button"
            aria-pressed={scope === "project"}
            onClick={() => setScope("project")}
            className="rounded px-3 py-2 text-sm aria-pressed:bg-foreground/10"
          >
            项目记忆
          </button>
        </div>
      )}
      {tab === "memory" && group && (
        <BotMemoryListPanel
          key={`${scope}:${canvasId}`}
          group={group}
          scope={scope}
          canvasId={canvasId || undefined}
          add={(category, content) =>
            run(() =>
              botApi.addMemory(token, {
                scope,
                canvasId: scope === "project" ? canvasId : undefined,
                category,
                content,
              }),
            )
          }
          edit={(id, category, content) =>
            run(() =>
              botApi.editMemory(token, id, {
                scope,
                canvasId: scope === "project" ? canvasId : undefined,
                category,
                content,
              }),
            )
          }
          remove={(id) =>
            run(() =>
              botApi.deleteMemory(
                token,
                id,
                scope,
                scope === "project" ? canvasId : undefined,
              ),
            )
          }
          move={(id) =>
            run(() =>
              botApi.moveMemory(
                token,
                id,
                scope,
                scope === "global" ? "project" : "global",
                canvasId,
              ),
            )
          }
          tidy={() => tidy(scope)}
        />
      )}
      {tab === "memory" && scope === "global" && workspace.memory && (
        <BotTopicFilesPanel
          token={token}
          topics={workspace.memory.topics}
          refresh={workspace.refresh}
          report={report}
        />
      )}
      {tab === "anchors" &&
        canvasId &&
        workspace.memory?.project?.canvasId === canvasId && (
          <BotVisualAnchorsPanel
            token={token}
            canvasId={canvasId}
            anchors={workspace.memory.anchors ?? []}
            images={canvasId === initialCanvasId ? images : undefined}
            onFocusCanvasNode={
              canvasId === initialCanvasId ? onFocusCanvasNode : undefined
            }
            refresh={workspace.refresh}
            report={report}
          />
        )}
      {(tab === "anchors" || (tab === "memory" && scope === "project")) &&
        !canvasId && (
          <p className="text-sm text-muted-foreground">
            请选择项目以管理项目记忆和视觉锚点。
          </p>
        )}
      {tab === "history" && (
        <BotHistoryPanel
          token={token}
          snapshots={workspace.history}
          refresh={workspace.refresh}
          report={report}
        />
      )}
      <BotTidyUpReviewDialog
        proposal={proposal}
        error={message}
        onClose={() => setProposal(null)}
        onApply={async (operations) => {
          if (!proposal) return;
          try {
            await botApi.apply(token, proposal, operations);
            setProposal(null);
            await workspace.refresh();
          } catch (error) {
            report(error);
          }
        }}
      />
    </div>
  );
}
