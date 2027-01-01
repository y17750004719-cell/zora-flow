"use client";
import { ZoraBotSettingsSection } from "@/components/bot/zora-bot-settings-section";
import { GenerationModelsSection } from "@/components/generation-models-section";
import { ImageToolsSection } from "@/components/image-tools-section";
import { PluginsSection } from "@/components/plugins-section";
import { ProfileSection } from "@/components/profile-section";
import { ProviderSection } from "@/components/provider-section";
import { ProxySection } from "@/components/proxy-section";
import { AgentCenterSection } from "@/components/settings/agent-center/agent-center-section";
import { DesignAppsSection } from "@/components/settings/design-apps-section";
import { ProviderAccountsSection } from "@/components/settings/provider-accounts/provider-accounts-section";
import {
  SettingsNav,
  type SettingsTab,
  settingsTabs,
} from "@/components/settings/settings-nav";
import { SettingsHeader } from "@/components/settings/settings-primitives";
import { WebSearchSettingsSection } from "@/components/settings/web-search-settings-section";
import { SettingsSkeleton } from "@/components/skeletons/settings-skeleton";
import {
  subscribeAgentAvatarChanges,
  writeCachedAgentAvatar,
} from "@/lib/agent-avatar-sync";
import { useAuth } from "@/lib/auth-context";
import {
  fetchViewer,
  fetchWorkspaceSettings,
  updateProfile,
  updateWorkspaceSettings,
} from "@/lib/server-api";
import { DEEPSEEK_BUILTIN_KEY } from "@/providers/builtin-providers";
import { normalizeAgentAvatarConfig } from "@zora/shared";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
const validTabs = new Set<SettingsTab>(settingsTabs.map((tab) => tab.id));
function SettingsPageContent() {
  const { session } = useAuth();
  const searchParams = useSearchParams();
  const initialTab = searchParams.get("tab");
  const [activeTab, setActiveTab] = useState<SettingsTab>(
    initialTab && validTabs.has(initialTab as SettingsTab)
      ? (initialTab as SettingsTab)
      : "profile",
  );
  const [selectedProviderId, setSelectedProviderId] = useState<string>();
  const [globalProxyEnabled, setGlobalProxyEnabled] = useState(false);
  const [profile, setProfile] = useState<{
    displayName: string;
    email: string;
  } | null>(null);
  const [agentAvatar, setAgentAvatar] = useState(() =>
    normalizeAgentAvatarConfig(undefined),
  );
  const [pageLoading, setPageLoading] = useState(true);
  const avatarSequence = useRef(0);
  const contentScroll = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (activeTab && contentScroll.current) contentScroll.current.scrollTop = 0;
  }, [activeTab]);
  const tabRefs = useRef<
    Partial<Record<SettingsTab, HTMLButtonElement | null>>
  >({});
  const prevTabParamRef = useRef(initialTab);
  useEffect(
    () =>
      subscribeAgentAvatarChanges({
        onAvatar: (avatar) => {
          avatarSequence.current++;
          setAgentAvatar(avatar);
        },
      }),
    [],
  );
  useEffect(() => {
    const tabParam = searchParams.get("tab");
    if (tabParam === prevTabParamRef.current) return;
    prevTabParamRef.current = tabParam;
    setActiveTab(
      tabParam && validTabs.has(tabParam as SettingsTab)
        ? (tabParam as SettingsTab)
        : "profile",
    );
  }, [searchParams]);
  const navigateTab = useCallback((tab: SettingsTab) => {
    setSelectedProviderId(undefined);
    setActiveTab(tab);
    prevTabParamRef.current = tab;
    const url = new URL(window.location.href);
    url.searchParams.set("tab", tab);
    if (tab !== "design-apps") url.searchParams.delete("app");
    if (tab !== "tools") url.searchParams.delete("action");
    url.searchParams.delete("provider");
    window.history.replaceState(null, "", url);
  }, []);
  const accessTokenRef = useRef(session?.access_token);
  accessTokenRef.current = session?.access_token;
  const hasInitialized = useRef(false);
  const getToken = useCallback(() => accessTokenRef.current, []);
  const loadData = useCallback(async () => {
    const token = getToken();
    if (!token) return;
    setPageLoading(true);
    const avatarVersion = avatarSequence.current;
    try {
      const [viewer, settings] = await Promise.all([
        fetchViewer(token),
        fetchWorkspaceSettings(token),
      ]);
      setProfile({
        displayName: viewer.profile.displayName,
        email: viewer.profile.email,
      });
      if (avatarVersion === avatarSequence.current) {
        const avatar = normalizeAgentAvatarConfig(
          settings.settings.agentAvatar,
        );
        setAgentAvatar(avatar);
        writeCachedAgentAvatar(avatar);
      }
    } catch (err) {
      console.warn("Failed to load local settings", err);
    } finally {
      setPageLoading(false);
    }
  }, [getToken]);
  useEffect(() => {
    if (hasInitialized.current || !session?.access_token) return;
    hasInitialized.current = true;
    loadData();
  }, [session?.access_token, loadData]);
  const handleProfileSave = useCallback(
    async (displayName: string) => {
      const token = getToken();
      if (!token) return;
      const result = await updateProfile(token, { displayName });
      setProfile({
        displayName: result.profile.displayName,
        email: result.profile.email,
      });
    },
    [getToken],
  );
  if (pageLoading) return <SettingsSkeleton />;
  if (!profile) return <p role="alert">无法加载设置，请刷新重试。</p>;

  const tab = settingsTabs.find(({ id }) => id === activeTab);
  const descriptions: Record<SettingsTab, string> = {
    profile: "管理账户显示名称与基础信息。",
    agent: "管理 Zora 助手的身份、灵魂与记忆。",
    agents: "管理智能体及其默认设置。",
    "provider-accounts": "管理智能体账户与用量。",
    providers: "管理内置供应商与自定义连接。",
    models: "浏览图像与视频模型及其能力。",
    tools: "为当前工作区的所有画布配置图片工具来源。",
    "design-apps": "管理设计应用的启停、本地运行包和编辑器会话。",
    plugins: "管理已安装的供应商与画布插件。",
    search: "管理 Agent 的图片搜索服务、网页检索与链接抓图能力。",
    proxy: "配置 Zora 服务端连接外部供应商时的出站代理。",
  };
  const token = session?.access_token;
  return (
    <div className="h-full w-full overflow-hidden bg-muted/35 dark:bg-background">
      <div
        data-settings-shell
        className="flex h-full w-full min-h-0 flex-col overflow-hidden md:flex-row"
      >
        <div
          className="min-h-14 shrink-0 border-b border-border/70 py-4 pl-6 pr-16 text-sm font-semibold md:hidden"
          aria-hidden="true"
        >
          设置
        </div>
        <SettingsNav
          activeTab={activeTab}
          onChange={navigateTab}
          tabRefs={tabRefs}
        />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <SettingsHeader
            title={tab?.label ?? "个人资料"}
            description={descriptions[activeTab]}
            action={
              (activeTab === "providers" || activeTab === "search") && (
                <button
                  type="button"
                  className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-border/80 bg-card px-2.5 py-1.5 text-xs text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                  onClick={() => navigateTab("proxy")}
                >
                  <span
                    aria-hidden="true"
                    className={
                      globalProxyEnabled
                        ? "size-1.5 rounded-full bg-emerald-500"
                        : "size-1.5 rounded-full bg-muted-foreground/50"
                    }
                  />
                  {globalProxyEnabled ? "全局代理已启用" : "全局代理未启用"}{" "}
                  <span aria-hidden="true">↗</span>
                </button>
              )
            }
          />
          <div
            ref={contentScroll}
            className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto no-scrollbar px-6 py-5 lg:px-8"
          >
            <div data-settings-content className="mx-auto w-full max-w-5xl">
              {activeTab === "profile" ? (
                <ProfileSection
                  displayName={profile.displayName}
                  email={profile.email}
                  onSave={handleProfileSave}
                />
              ) : activeTab === "providers" ? (
                <ProviderSection
                  {...(selectedProviderId
                    ? { initialSelectedProviderId: selectedProviderId }
                    : {})}
                  onGlobalProxyChange={setGlobalProxyEnabled}
                />
              ) : activeTab === "search" ? (
                <WebSearchSettingsSection
                  onGlobalProxyChange={setGlobalProxyEnabled}
                  onOpenDeepSeek={() => {
                    navigateTab("providers");
                    setSelectedProviderId(DEEPSEEK_BUILTIN_KEY);
                  }}
                />
              ) : activeTab === "models" ? (
                <GenerationModelsSection />
              ) : activeTab === "tools" && token ? (
                <ImageToolsSection
                  token={token}
                  action={searchParams.get("action")}
                />
              ) : activeTab === "design-apps" && token ? (
                <DesignAppsSection
                  token={token}
                  focusApp={searchParams.get("app")}
                />
              ) : activeTab === "plugins" ? (
                <PluginsSection />
              ) : activeTab === "proxy" ? (
                <ProxySection
                  onNavigateTab={navigateTab}
                  onGlobalProxyChange={setGlobalProxyEnabled}
                />
              ) : null}
              {activeTab === "agent" && token && (
                <ZoraBotSettingsSection
                  token={token}
                  initialSection={searchParams.get("section") ?? undefined}
                />
              )}
              {activeTab === "agents" && token && (
                <AgentCenterSection
                  token={token}
                  onAccounts={(id) => {
                    navigateTab("provider-accounts");
                    const provider =
                      id === "claude-acp"
                        ? "claude"
                        : id === "antigravity-acp"
                          ? "antigravity"
                          : id;
                    setSelectedProviderId(provider);
                    const url = new URL(window.location.href);
                    url.searchParams.set("provider", provider);
                    window.history.replaceState(null, "", url);
                  }}
                />
              )}
              {activeTab === "provider-accounts" && token && (
                <ProviderAccountsSection
                  token={token}
                  focusProvider={
                    selectedProviderId ??
                    searchParams.get("provider") ??
                    undefined
                  }
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
export default function SettingsPage() {
  return (
    <Suspense fallback={<SettingsSkeleton />}>
      <SettingsPageContent />
    </Suspense>
  );
}
