"use client";

import { OpenPencilIcon } from "@/components/icons/open-pencil-icon";
import { PhotoCraftIcon } from "@/components/icons/photocraft-icon";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  installDesignApp,
  setDesignAppEnabled,
  verifyDesignApp,
} from "@/lib/design-apps/api";
import {
  designAppNames,
  useDesignApps,
} from "@/lib/design-apps/design-apps-context";
import { useOpenPencil } from "@/lib/open-pencil/open-pencil-context";
import { usePhotoCraft } from "@/lib/photocraft/photocraft-context";
import { cn } from "@/lib/utils";
import type { DesignAppId, DesignAppInfo } from "@zora/shared";
import { useEffect, useRef, useState } from "react";
import { SettingsBadge, SettingsCard } from "./settings-primitives";

const stateLabels: Record<DesignAppInfo["state"], string> = {
  running: "运行中",
  disabled: "已停用",
  missing_bundle: "缺少运行包",
  invalid_bundle: "运行包异常",
  server_unavailable: "服务不可用",
  installing: "安装中",
};

const appIcons = { "open-pencil": OpenPencilIcon, photocraft: PhotoCraftIcon };
const appDescriptions = {
  "open-pencil": "矢量界面设计与原型编辑器",
  photocraft: "分层图像编辑与精修工作台",
};

export function DesignAppsSection({
  token,
  focusApp,
}: {
  token: string;
  focusApp?: string | null;
}) {
  const designApps = useDesignApps();
  const openPencil = useOpenPencil();
  const photoCraft = usePhotoCraft();
  const [busy, setBusy] = useState<Partial<Record<DesignAppId, string>>>({});
  const [feedback, setFeedback] = useState<
    Partial<Record<DesignAppId, { message: string; error?: boolean }>>
  >({});
  const focusCard = useRef<HTMLDivElement>(null);
  const appsLoaded = !!designApps?.apps;
  useEffect(() => {
    if (focusApp && appsLoaded && focusCard.current) {
      focusCard.current.focus({ preventScroll: true });
      focusCard.current.scrollIntoView?.({ block: "nearest" });
    }
  }, [focusApp, appsLoaded]);

  if (!designApps) return null;
  const { apps, error, refresh, updateApp } = designApps;
  async function run(
    id: DesignAppId,
    label: string,
    action: () => Promise<string | undefined>,
  ) {
    if (busy[id]) return;
    setBusy((current) => ({ ...current, [id]: label }));
    setFeedback((current) => ({ ...current, [id]: undefined }));
    try {
      const message = await action();
      if (message)
        setFeedback((current) => ({ ...current, [id]: { message } }));
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "设计应用操作失败，请重试。";
      setFeedback((current) => ({
        ...current,
        [id]: { message, error: true },
      }));
    } finally {
      setBusy((current) => ({ ...current, [id]: undefined }));
    }
  }

  const verify = (id: DesignAppId) =>
    run(id, "正在校验完整性…", async () => {
      const updated = await verifyDesignApp(token, id);
      updateApp(updated);
      if (updated.integrity !== "passed")
        throw new Error(
          updated.integrity === "missing"
            ? "校验失败，缺少运行包。"
            : "完整性校验失败，请修复运行包。",
        );
      return "完整性校验通过。";
    });

  return (
    <div
      className="space-y-3 [--ring:var(--foreground)] [--primary:var(--foreground)] [--primary-foreground:var(--background)]"
      data-design-apps
    >
      {error && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-foreground/15 bg-card p-4 text-sm">
          <p role="alert">{error}</p>
          <Button size="sm" variant="outline" onClick={() => void refresh()}>
            重新载入
          </Button>
        </div>
      )}
      {!apps && !error && (
        <output className="text-sm text-muted-foreground">
          正在载入设计应用…
        </output>
      )}
      {apps && (
        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-muted-foreground">
            停用后，已保存的作品与封面仍可查看。
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={apps.some(
              (app) => busy[app.id] || app.state === "installing",
            )}
            onClick={() => {
              for (const app of apps) void verify(app.id);
            }}
          >
            重新校验全部
          </Button>
        </div>
      )}
      {apps?.map((app) => {
        const { id } = app;
        const name = designAppNames[id];
        const Icon = appIcons[id];
        const editor = id === "open-pencil" ? openPencil : photoCraft;
        const hasSession = editor?.hasLiveInstance;
        const installing = app.state === "installing";
        const needsBundle =
          app.integrity === "missing" || app.integrity === "failed";
        const locked = installing || !!busy[id];
        const sourcePrefix =
          id === "open-pencil" ? "ZORA_OPEN_PENCIL" : "ZORA_PHOTOCRAFT";
        const result = feedback[id];
        return (
          <div
            key={id}
            ref={focusApp === id ? focusCard : undefined}
            tabIndex={-1}
            data-design-app={id}
            className="rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-foreground/40"
          >
            <SettingsCard className="transition-colors hover:border-foreground/25 focus-within:border-foreground/40">
              <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-4">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="grid size-10 shrink-0 place-items-center rounded-lg border border-foreground/10 bg-foreground/5">
                    <Icon className="size-5" />
                  </span>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-sm font-semibold">{name}</h2>
                      <SettingsBadge>{stateLabels[app.state]}</SettingsBadge>
                      {hasSession && (
                        <SettingsBadge>前端实例保活</SettingsBadge>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {appDescriptions[id]}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 text-xs text-muted-foreground">
                  {app.enabled ? "已启用" : "已停用"}
                  <Switch
                    size="sm"
                    aria-label={`启用或停用 ${name}`}
                    checked={app.enabled}
                    disabled={locked}
                    className={cn(
                      app.enabled
                        ? "border-foreground bg-foreground"
                        : "border-foreground/25 bg-muted",
                      "focus-visible:ring-foreground/50",
                    )}
                    onCheckedChange={(enabled) =>
                      void run(id, "正在更新启停状态…", async () => {
                        if (
                          !enabled &&
                          editor &&
                          !(await editor.releaseInstance())
                        )
                          return;
                        updateApp(
                          await setDesignAppEnabled(token, id, enabled),
                        );
                        return undefined;
                      })
                    }
                  />
                </div>
              </div>

              {(app.directoryOverride || app.portOverride) && (
                <div className="mx-5 mb-3 rounded-lg border border-foreground/10 bg-foreground/5 px-3 py-2 text-xs">
                  <p className="font-medium">环境变量覆盖生效（只读）</p>
                  {app.directoryOverride && (
                    <p className="mt-1 break-all font-mono text-muted-foreground">
                      {sourcePrefix}_DIR = {app.directoryOverride}
                    </p>
                  )}
                  {app.portOverride && (
                    <p className="mt-1 break-all font-mono text-muted-foreground">
                      {sourcePrefix}_PORT = {app.portOverride}
                    </p>
                  )}
                </div>
              )}
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-y border-foreground/10 bg-foreground/[0.025] px-5 py-3 lg:grid-cols-4 [&_dd]:mt-1 [&_dd]:break-words [&_dt]:text-muted-foreground">
                <div className="text-xs">
                  <dt>回环静态服务</dt>
                  <dd className="font-mono">
                    {app.port === 0 ? "自动分配端口" : `127.0.0.1:${app.port}`}
                  </dd>
                </div>
                <div className="text-xs">
                  <dt>锁定版本与提交</dt>
                  <dd
                    className="font-mono"
                    title={[app.releaseTag, app.upstreamCommit]
                      .filter(Boolean)
                      .join(" · ")}
                  >
                    {[app.version, app.shortCommit]
                      .filter(Boolean)
                      .join(" · ") || "未知"}
                  </dd>
                </div>
                <div className="text-xs">
                  <dt>本地运行包体积</dt>
                  <dd>
                    {app.totalBytes === null
                      ? app.integrity === "missing"
                        ? "未安装 dist/"
                        : "待校验"
                      : `${app.fileCount} 个文件 · ${(app.totalBytes / 1024 ** 2).toFixed(1)} MiB`}
                  </dd>
                </div>
                <div className="text-xs">
                  <dt>许可与归属摘要</dt>
                  <dd>{app.license}</dd>
                </div>
              </dl>
              <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                <div className="flex flex-wrap gap-1.5">
                  {app.capabilities.map((capability) => (
                    <SettingsBadge key={capability}>{capability}</SettingsBadge>
                  ))}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={locked || !hasSession}
                    onClick={() =>
                      void run(id, "正在释放内存…", async () => {
                        if (await editor?.releaseInstance())
                          return "编辑器会话已释放。";
                      })
                    }
                  >
                    释放内存
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={locked}
                    onClick={() => void verify(id)}
                  >
                    校验完整性
                  </Button>
                  <Button
                    size="sm"
                    variant={
                      needsBundle && !app.directoryOverride
                        ? "default"
                        : "outline"
                    }
                    disabled={locked || !!app.directoryOverride}
                    title={
                      app.directoryOverride
                        ? "自定义目录由外部维护，可继续校验完整性。"
                        : undefined
                    }
                    onClick={() =>
                      void run(id, "正在提交安装任务…", async () => {
                        updateApp(await installDesignApp(token, id));
                        return undefined;
                      })
                    }
                  >
                    {app.integrity === "missing" ? "安装运行包" : "修复 / 重装"}
                  </Button>
                </div>
              </div>
              {(busy[id] || result || app.install) && (
                <div className="space-y-1 border-t border-foreground/10 px-5 py-2 text-xs">
                  {app.install && (
                    <p
                      role={app.install.state === "failed" ? "alert" : "status"}
                    >
                      {app.install.message}
                    </p>
                  )}
                  {busy[id] && <output className="block">{busy[id]}</output>}
                  {result && (
                    <p role={result.error ? "alert" : "status"}>
                      {result.message}
                    </p>
                  )}
                </div>
              )}
            </SettingsCard>
          </div>
        );
      })}
    </div>
  );
}
