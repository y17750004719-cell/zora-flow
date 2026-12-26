"use client";
import type {
  ModelGroup,
  ModelKind,
  ModelSpec,
} from "@/components/settings/generation-model-groups";
import {
  routeProvider,
  routeRequestFields,
} from "@/components/settings/generation-model-groups";
import { SettingsBadge } from "@/components/settings/settings-primitives";
import { ProviderModelLogo } from "@/components/ui/motif/provider-model-logo";
import { SegmentedPlatePicker } from "@/components/ui/motif/resolution-picker";
import type { ImageModelInfo, VideoModelInfo } from "@/lib/server-api";
import { ImageModelDetails } from "./image-model-details";
import { VideoModelDetails } from "./video-model-details";

export function ModelDetails({
  kind,
  group,
  spec,
  onSelectSpec,
}: {
  kind: ModelKind;
  group: ModelGroup;
  spec: ModelSpec;
  onSelectSpec: (id: string) => void;
}) {
  const model = spec.routes[0];
  const commonDefault =
    new Set(
      spec.routes.map(
        (route) =>
          (route as ImageModelInfo).imageCapabilities?.defaultResolution,
      ),
    ).size <= 1;
  return (
    <article className="min-w-0 divide-y divide-border/70">
      <div className="flex min-w-0 items-start gap-3 p-5">
        <ProviderModelLogo model={model} className="size-8" />
        <div className="min-w-0 flex-1">
          <h3 className="break-words text-base font-semibold">{group.name}</h3>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span>已接入渠道</span>
            {spec.providers.map((provider) => (
              <SettingsBadge key={provider}>{provider}</SettingsBadge>
            ))}
          </div>
          {group.specs.length > 1 && (
            <SegmentedPlatePicker
              aria-label="能力规格"
              className="mt-4 w-fit max-w-full"
              size="sm"
              options={group.specs.map(({ id, label }) => ({
                value: id,
                label,
                title: label,
              }))}
              value={spec.id}
              onChange={onSelectSpec}
            />
          )}
        </div>
      </div>
      {kind === "image" ? (
        <ImageModelDetails
          model={model as ImageModelInfo}
          commonDefault={commonDefault}
        />
      ) : (
        <VideoModelDetails model={model as VideoModelInfo} />
      )}
      <details className="px-5 py-3">
        <summary className="cursor-pointer text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          API 字段与已接入路由
        </summary>
        <ul className="mt-3 divide-y divide-border/70">
          {spec.routes.map((route) => (
            <li key={route.id} className="space-y-1.5 py-3 text-xs">
              <p className="break-all font-medium">
                {routeProvider(route)} · {route.model ?? route.displayName}
              </p>
              <p className="break-all text-muted-foreground">
                {[route.protocol, route.connectionId]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <p className="break-all font-mono text-muted-foreground">
                {routeRequestFields(route).join(", ") || "未声明请求字段"}
              </p>
              {route.description && (
                <p className="break-words text-muted-foreground">
                  {route.description}
                </p>
              )}
              {(route as ImageModelInfo).imageCapabilities
                ?.defaultResolution && (
                <p className="text-muted-foreground">
                  默认分辨率：
                  {
                    (route as ImageModelInfo).imageCapabilities
                      ?.defaultResolution
                  }
                </p>
              )}
            </li>
          ))}
        </ul>
      </details>
    </article>
  );
}
