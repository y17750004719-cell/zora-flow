import { cn } from "@/lib/utils";
import {
  Bot,
  Cpu,
  Globe,
  KeyRound,
  LayoutGrid,
  Plug,
  Puzzle,
  Search,
  Sparkles,
  User,
  Wand2,
} from "lucide-react";
import { type MutableRefObject, useEffect, useRef } from "react";
export type SettingsTab =
  | "profile"
  | "agent"
  | "agents"
  | "provider-accounts"
  | "providers"
  | "models"
  | "tools"
  | "design-apps"
  | "plugins"
  | "search"
  | "proxy";
export const settingsTabs = [
  { id: "profile", label: "个人资料", group: "通用", icon: User },
  { id: "agent", label: "Zora 助手", group: "通用", icon: Sparkles },
  { id: "agents", label: "智能体", group: "模型与能力", icon: Bot },
  {
    id: "provider-accounts",
    label: "AI 提供商账户",
    group: "模型与能力",
    icon: KeyRound,
  },
  { id: "providers", label: "供应商连接", group: "模型与能力", icon: Plug },
  { id: "models", label: "模型目录", group: "模型与能力", icon: Cpu },
  { id: "tools", label: "图片工具", group: "模型与能力", icon: Wand2 },
  {
    id: "design-apps",
    label: "设计应用",
    group: "模型与能力",
    icon: LayoutGrid,
  },
  { id: "plugins", label: "扩展插件", group: "模型与能力", icon: Puzzle },
  { id: "search", label: "联网搜索", group: "模型与能力", icon: Search },
  { id: "proxy", label: "网络代理", group: "网络", icon: Globe },
] as const;
export function SettingsNav({
  activeTab,
  onChange,
  tabRefs,
}: {
  activeTab: SettingsTab;
  onChange: (tab: SettingsTab) => void;
  tabRefs?: MutableRefObject<
    Partial<Record<SettingsTab, HTMLButtonElement | null>>
  >;
}) {
  const railRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const rail = railRef.current;
    const button = tabRefs?.current[activeTab];
    if (!rail || !button || rail.clientWidth >= rail.scrollWidth) return;
    const bounds = rail.getBoundingClientRect();
    const target = button.getBoundingClientRect();
    if (target.left < bounds.left) rail.scrollLeft += target.left - bounds.left;
    else if (target.right > bounds.right)
      rail.scrollLeft += target.right - bounds.right;
  }, [activeTab, tabRefs]);
  const groups = [...new Set(settingsTabs.map((tab) => tab.group))];
  return (
    <nav
      aria-label="设置分区"
      className="border-b border-border/70 bg-sidebar p-2 md:h-full md:w-[228px] md:shrink-0 md:overflow-y-auto md:border-b-0 md:border-r"
    >
      <div
        ref={railRef}
        className="flex gap-1 overflow-x-auto no-scrollbar md:block"
      >
        {groups.map((group) => (
          <div key={group} className="flex shrink-0 md:mb-5 md:block">
            <p className="hidden px-3 pb-2 text-[11px] font-medium tracking-wider text-muted-foreground/75 md:block">
              {group}
            </p>
            {settingsTabs
              .filter((tab) => tab.group === group)
              .map((tab) => {
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    ref={(el) => {
                      if (tabRefs) tabRefs.current[tab.id] = el;
                    }}
                    type="button"
                    aria-pressed={activeTab === tab.id}
                    onClick={() => onChange(tab.id)}
                    className={cn(
                      "flex min-h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg px-3 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-foreground/50 md:w-full",
                      activeTab === tab.id &&
                        "bg-foreground/[0.06] font-medium text-foreground dark:bg-white/[0.08]",
                    )}
                  >
                    <Icon aria-hidden="true" className="size-4" />
                    {tab.label}
                  </button>
                );
              })}
          </div>
        ))}
      </div>
    </nav>
  );
}
