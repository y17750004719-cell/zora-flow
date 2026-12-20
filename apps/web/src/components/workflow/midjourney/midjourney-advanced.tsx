"use client";

import {
  type MjParams,
  compileMidjourneyPrompt,
  mjParamsSchema,
  mjVersion,
} from "@zora/shared";
import { useEffect, useState } from "react";

import type { ImageReference } from "../types";
import {
  MidjourneyCapsuleSlider,
  MidjourneyHelp,
} from "./midjourney-capsule-slider";
import {
  countSecondaryMidjourneyAdvancedParams,
  midjourneyImageRefs,
  midjourneySubmissionParams,
} from "./midjourney-param-helpers";
import { MidjourneyReferences } from "./midjourney-references";

function Switch({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange(value: boolean): void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex min-h-10 items-center justify-between gap-3 text-left text-xs"
    >
      <span>{label}</span>
      <span
        aria-hidden="true"
        className={`relative h-5 w-9 rounded-full transition-colors ${checked ? "bg-foreground" : "bg-muted ring-1 ring-border"}`}
      >
        <span
          className={`absolute top-1 size-3 rounded-full bg-background transition-transform ${checked ? "translate-x-5" : "translate-x-1"}`}
        />
      </span>
    </button>
  );
}

function NumericField({
  label,
  value,
  min,
  max,
  disabled,
  onChange,
}: {
  label: string;
  value: number | undefined;
  min: number;
  max: number;
  disabled?: boolean;
  onChange(value: number | undefined): void;
}) {
  return (
    <label className="flex items-center justify-between gap-3 text-xs">
      <span>{label}</span>
      <input
        translate="no"
        className="notranslate w-28 rounded-lg border border-border bg-background px-2 py-1.5 text-right tabular-nums disabled:opacity-40"
        type="number"
        min={min}
        max={max}
        disabled={disabled}
        value={value ?? ""}
        onChange={(event) =>
          onChange(
            event.target.value === ""
              ? undefined
              : Math.max(min, Math.min(max, Number(event.target.value))),
          )
        }
      />
    </label>
  );
}

function ChoiceRow<T extends string | number>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: T | undefined;
  options: readonly { value: T; label: string }[];
  disabled?: boolean;
  onChange(value: T | undefined): void;
}) {
  return (
    <fieldset disabled={disabled} className="space-y-1.5 disabled:opacity-50">
      <legend className="text-xs">{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          aria-pressed={value === undefined}
          className={`rounded-full px-3 py-1.5 text-xs ${
            value === undefined
              ? "bg-foreground text-background"
              : "bg-muted text-foreground"
          }`}
          onClick={() => onChange(undefined)}
        >
          默认
        </button>
        {options.map((option) => (
          <button
            type="button"
            key={option.value}
            aria-pressed={value === option.value}
            className={`rounded-full px-3 py-1.5 text-xs ${
              value === option.value
                ? "bg-foreground text-background"
                : "bg-muted text-foreground"
            }`}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </fieldset>
  );
}

export function MidjourneyAdvanced({
  params,
  prompt,
  incomingReferences,
  change,
}: {
  params: MjParams;
  prompt: string;
  incomingReferences: readonly ImageReference[];
  change(patch: Partial<MjParams>): void;
}) {
  const [more, setMore] = useState(false);
  const [profileDraft, setProfileDraft] = useState(
    params.personalizeCode ?? "",
  );
  const [profileError, setProfileError] = useState("");
  const version = mjVersion(params.version, params.customVersion ?? "7");
  const secondary = countSecondaryMidjourneyAdvancedParams(params);
  useEffect(
    () => setProfileDraft(params.personalizeCode ?? ""),
    [params.personalizeCode],
  );

  let preview = "";
  try {
    const imageRefs = midjourneyImageRefs(params, incomingReferences);
    preview = compileMidjourneyPrompt({
      prompt: prompt || "提示词",
      params: midjourneySubmissionParams({ ...params, imageRefs }),
      hasImagePrompts: imageRefs.length > 0,
      resolvedAssetUrls: Object.fromEntries(
        [...params.srefItems, ...params.consistencyRefs]
          .filter((reference) => reference.kind === "asset")
          .map((reference) => [
            reference.value,
            `https://asset-preview.invalid/${reference.value}`,
          ]),
      ),
    }).compiledPrompt;
  } catch (error) {
    preview = error instanceof Error ? error.message : "参数无效";
  }

  function saveProfileCode() {
    const code = profileDraft.trim();
    if (!code) {
      change({ personalize: false, personalizeCode: undefined });
      setProfileDraft("");
      setProfileError("");
      return;
    }
    const parsed = mjParamsSchema.shape.personalizeCode.safeParse(code);
    if (!parsed.success) {
      setProfileError("P 值只能包含字母、数字、下划线或连字符。");
      return;
    }
    change({ personalize: true, personalizeCode: code });
    setProfileDraft(code);
    setProfileError("");
  }

  return (
    <div data-mj-advanced className="space-y-4 px-1 pb-1">
      <MidjourneyReferences
        params={params}
        incomingReferences={incomingReferences}
        change={change}
      />
      <fieldset className="space-y-2">
        <legend className="flex items-center gap-1.5 text-xs font-medium">
          个性化风格 P 码
          <MidjourneyHelp label="个性化风格 P 码">
            P 码会以 --p 参数提交，留空时关闭个性化风格。
          </MidjourneyHelp>
        </legend>
        <input
          aria-label="个性化风格 P 码"
          className="w-full rounded-lg border border-border bg-background px-3 py-2.5 text-xs outline-none focus-visible:ring-1 focus-visible:ring-ring"
          placeholder="请输入你的P值"
          value={profileDraft}
          onChange={(event) => {
            setProfileDraft(event.target.value);
            setProfileError("");
          }}
          onBlur={saveProfileCode}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              saveProfileCode();
              event.currentTarget.blur();
            }
          }}
        />
        {profileError && (
          <p role="alert" className="text-xs text-destructive">
            {profileError}
          </p>
        )}
      </fieldset>
      <div className="space-y-3">
        <MidjourneyCapsuleSlider
          label="风格化程度"
          help="控制提示词风格化强度，对应 --s，范围为 0–1000。"
          min={0}
          max={1000}
          value={params.stylize ?? 100}
          onChange={(stylize) => change({ stylize })}
        />
        <MidjourneyCapsuleSlider
          label="怪异度"
          help="控制生成结果的怪异程度，对应 --weird，范围为 0–3000。"
          min={0}
          max={3000}
          value={params.weird ?? 0}
          onChange={(weird) => change({ weird })}
        />
        <MidjourneyCapsuleSlider
          label="多样性"
          help="控制结果之间的差异，对应 --chaos，范围为 0–100。"
          min={0}
          max={100}
          value={params.chaos ?? 0}
          onChange={(chaos) => change({ chaos })}
        />
      </div>
      <details
        data-mj-more-parameters
        className="border-t border-border/70 pt-2"
        open={more || undefined}
        onToggle={(event) => setMore(event.currentTarget.open)}
      >
        <summary className="flex cursor-pointer list-none items-center justify-between py-1 text-xs font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
          <span>更多参数</span>
          {secondary > 0 && (
            <span className="rounded-full bg-muted px-2 py-0.5 tabular-nums text-muted-foreground">
              {secondary}
            </span>
          )}
        </summary>
        <div className="space-y-4 pt-3">
          <div className="grid grid-cols-1 gap-x-3 gap-y-1 border-b border-border/60 pb-2 sm:grid-cols-2">
            <Switch
              label={`原始模式 ${version.modern ? "--raw" : "--style raw"}`}
              checked={params.raw ?? true}
              onChange={(raw) => change({ raw })}
            />
            <Switch
              label="无缝平铺 --tile"
              checked={params.tile ?? false}
              onChange={(tile) => change({ tile })}
            />
            <Switch
              label="个性化风格 --p"
              checked={
                params.personalize === true ||
                Boolean(params.personalizeCode?.trim())
              }
              onChange={(personalize) =>
                change({
                  personalize,
                  ...(personalize ? {} : { personalizeCode: undefined }),
                })
              }
            />
          </div>
          <MidjourneyReferences
            params={params}
            incomingReferences={incomingReferences}
            change={change}
            manualOnly
          />
          <NumericField
            label={
              version.consistency === "cref" ? "角色权重 --cw" : "主体权重 --ow"
            }
            min={0}
            max={version.consistency === "cref" ? 100 : 1000}
            value={params.consistencyWeight}
            disabled={!version.consistency}
            onChange={(consistencyWeight) => change({ consistencyWeight })}
          />
          <MidjourneyCapsuleSlider
            label="垫图权重 --iw"
            min={0}
            max={version.iw}
            value={params.iw ?? 1}
            onChange={(iw) => change({ iw })}
          />
          <NumericField
            label="风格权重 --sw"
            min={0}
            max={1000}
            value={params.sw ?? 0}
            onChange={(sw) => change({ sw: sw ?? 0 })}
          />
          <ChoiceRow
            label="风格版本 --sv"
            value={params.sv}
            disabled={!version.sv}
            options={[1, 2, 3, 4, 6].map((value) => ({
              value,
              label: String(value),
            }))}
            onChange={(sv) => change({ sv: sv as MjParams["sv"] })}
          />
          <NumericField
            label="实验度 --exp"
            min={0}
            max={100}
            value={params.exp}
            disabled={!version.modern}
            onChange={(exp) => change({ exp })}
          />
          <NumericField
            label="停止进度 --stop"
            min={10}
            max={100}
            value={params.stop}
            onChange={(stop) => change({ stop })}
          />
          <NumericField
            label="Seed"
            min={0}
            max={4294967295}
            value={params.seed}
            onChange={(seed) => change({ seed })}
          />
          <label className="flex items-center justify-between gap-3 text-xs">
            排除词 --no
            <input
              aria-label="no"
              className="w-2/3 rounded-lg border border-border bg-background px-3 py-2"
              value={params.no ?? ""}
              onChange={(event) =>
                change({ no: event.target.value || undefined })
              }
            />
          </label>
          <label className="flex items-center justify-between gap-3 text-xs">
            受控尾部参数
            <input
              aria-label="customArgs"
              className="w-2/3 rounded-lg border border-border bg-background px-3 py-2"
              value={params.customArgs ?? ""}
              onChange={(event) =>
                change({ customArgs: event.target.value || undefined })
              }
            />
          </label>
          <details>
            <summary className="cursor-pointer text-xs">编译预览</summary>
            <pre
              translate="no"
              className="notranslate mt-2 whitespace-pre-wrap break-all rounded-lg bg-muted/40 p-3 text-xs"
            >
              {preview}
            </pre>
          </details>
        </div>
      </details>
    </div>
  );
}
