import {
  SettingsCard,
  SettingsRow,
} from "@/components/settings/settings-primitives";
import { SegmentedPlatePicker } from "@/components/ui/motif/resolution-picker";
import type { MidjourneyConnectionConfig } from "@zora/shared";

export function MidjourneySettings({
  value = { authMode: "bearer", defaultSpeedMode: "default" },
  onChange,
}: {
  value?: MidjourneyConnectionConfig | undefined;
  onChange(value: MidjourneyConnectionConfig): void;
}) {
  return (
    <SettingsCard title="Midjourney 代理" className="divide-y divide-border/70">
      <SettingsRow title="鉴权方式">
        <SegmentedPlatePicker
          aria-label="鉴权方式"
          size="sm"
          value={value.authMode}
          options={[
            { value: "bearer", label: "Bearer Token" },
            { value: "mj-api-secret", label: "mj-api-secret" },
          ]}
          onChange={(authMode) => onChange({ ...value, authMode })}
        />
      </SettingsRow>
      <SettingsRow
        title="默认速度模式"
        description="速度模式会映射到对应的代理路径。"
      >
        <SegmentedPlatePicker
          aria-label="默认速度模式"
          size="sm"
          value={value.defaultSpeedMode}
          options={[
            { value: "default", label: "默认" },
            { value: "fast", label: "快速" },
            { value: "relax", label: "放松" },
            { value: "turbo", label: "极速" },
          ]}
          onChange={(defaultSpeedMode) =>
            onChange({ ...value, defaultSpeedMode })
          }
        />
      </SettingsRow>
    </SettingsCard>
  );
}
