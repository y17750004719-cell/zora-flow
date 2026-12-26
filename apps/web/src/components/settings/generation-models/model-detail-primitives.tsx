"use client";
import type { ReactNode } from "react";

export function imageModeLabel(mode: string) {
  return mode === "text-to-image"
    ? "文生图"
    : mode === "image-to-image"
      ? "图生图"
      : mode;
}
export function DetailSection({
  title,
  children,
}: { title: string; children: ReactNode }) {
  return (
    <section className="px-5 py-3">
      <h4 className="text-sm font-semibold">{title}</h4>
      {children}
    </section>
  );
}

export function PropertyList({
  rows,
  className = "",
}: {
  rows: Array<{ label: string; value: ReactNode }>;
  className?: string;
}) {
  return (
    <dl className={`divide-y divide-border/70 ${className}`}>
      {rows.map((row) => (
        <div
          key={row.label}
          className="grid min-w-0 grid-cols-[minmax(7rem,0.8fr)_minmax(0,1.4fr)] gap-3 py-2 text-sm max-sm:grid-cols-1 max-sm:gap-1"
        >
          <dt className="text-muted-foreground">{row.label}</dt>
          <dd className="min-w-0 break-words text-foreground">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function UnknownCapabilities() {
  return (
    <p className="border-t border-border pt-4 text-sm text-muted-foreground">
      该模型未声明详细能力。
    </p>
  );
}

export function RequiredLabel() {
  return (
    <span className="inline-flex rounded-sm border border-destructive/30 px-1.5 py-0.5 text-[11px] font-medium text-destructive">
      必填
    </span>
  );
}

export function SupportLabel({ value }: { value: boolean | undefined }) {
  const label = value === undefined ? "未声明" : value ? "支持" : "不支持";
  return (
    <span
      className={`inline-flex rounded-sm border px-1.5 py-0.5 text-[11px] font-medium ${
        value === undefined
          ? "border-border text-muted-foreground"
          : value
            ? "border-emerald-700/25 text-emerald-800 dark:text-emerald-300"
            : "border-border text-muted-foreground"
      }`}
    >
      {label}
    </span>
  );
}

export function supportLabel(value?: boolean) {
  return <SupportLabel value={value} />;
}

export function DefaultValue({ children }: { children: ReactNode }) {
  return (
    <span className="ml-2 inline-flex text-xs text-muted-foreground">
      {children}
    </span>
  );
}

export function declaredList(values?: readonly unknown[]) {
  if (values === undefined) return "未声明";
  return values.length ? values.join(", ") : "无显式选项";
}
