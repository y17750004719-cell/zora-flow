import {
  SettingsCard,
  SettingsHeader,
} from "@/components/settings/settings-primitives";
import { Skeleton } from "@/components/ui/skeleton";

const rows = [
  "个人资料",
  "Agent 助手",
  "供应商连接",
  "模型目录",
  "图片工具",
  "扩展插件",
  "网络代理",
];

export function SettingsSkeleton() {
  return (
    <div
      className="h-full w-full overflow-hidden bg-muted/35 dark:bg-background"
      aria-busy="true"
    >
      <div className="flex h-full w-full min-h-0 flex-col overflow-hidden md:flex-row">
        <div className="flex gap-2 overflow-hidden border-b border-border/70 bg-sidebar p-2 md:w-[228px] md:shrink-0 md:flex-col md:border-r md:border-b-0">
          {rows.map((row) => (
            <Skeleton key={row} className="h-10 w-20 shrink-0 md:w-full" />
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <SettingsHeader title="设置" />
          <div className="px-6 py-5 lg:px-8">
            <SettingsCard className="mx-auto w-full max-w-5xl space-y-4 p-5">
              <Skeleton className="h-5 w-24" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-full" />
              <Skeleton className="h-9 w-20" />
            </SettingsCard>
          </div>
        </div>
      </div>
    </div>
  );
}
