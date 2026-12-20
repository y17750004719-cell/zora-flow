"use client";

import { usePrefersReducedMotion } from "@/components/ui/motif/use-prefers-reduced-motion";
import type { AgentAvatarConfig } from "@zora/shared";
import {
  BotAvatar,
  autoInk,
  botAvatarPalette,
  botAvatarParts,
  botAvatarPresets,
  botAvatarShapes,
  luminance,
} from "bot-avatars";
import type {
  BotAvatarFace,
  BotAvatarGlasses,
  BotAvatarHat,
  BotAvatarShading,
  BotAvatarType,
} from "bot-avatars";
import { useRef } from "react";

const typeContract: Record<AgentAvatarConfig["type"], BotAvatarType> = {
  clover: "clover",
  flower: "flower",
  triangle: "triangle",
  square: "square",
  blob: "blob",
  ghost: "ghost",
  circle: "circle",
  drop: "drop",
  star: "star",
  droid: "droid",
  mech: "mech",
  alien: "alien",
  hexagon: "hexagon",
  cat: "cat",
  cloud: "cloud",
  pill: "pill",
  pebble: "pebble",
  puddle: "puddle",
};
const shadingContract: Record<AgentAvatarConfig["shading"], BotAvatarShading> =
  {
    fabric: "fabric",
    plastic: "plastic",
    crisp: "crisp",
    smooth: "smooth",
    flat: "flat",
  };
const faceContract: Record<AgentAvatarConfig["face"], BotAvatarFace> = {
  eyes: "eyes",
  mouth: "mouth",
};
const hatContract: Record<AgentAvatarConfig["hat"], BotAvatarHat> = {
  none: "none",
  beret: "beret",
  beanie: "beanie",
  party: "party",
  crown: "crown",
};
const glassesContract: Record<AgentAvatarConfig["glasses"], BotAvatarGlasses> =
  {
    none: "none",
    round: "round",
    square: "square",
    shades: "shades",
  };
void [
  typeContract,
  shadingContract,
  faceContract,
  hatContract,
  glassesContract,
];

export function resolveCanvasSurfaceTheme(
  backgroundColor: string | undefined,
  resolvedTheme: string | undefined,
): "light" | "dark" {
  if (backgroundColor && /^#[\da-f]{6}$/i.test(backgroundColor))
    return luminance(backgroundColor) < 0.4 ? "dark" : "light";
  return resolvedTheme === "dark" ? "dark" : "light";
}

export function AgentBotAvatar({
  config,
  state = "default",
  size,
  interactive = true,
  paused = false,
  surfaceTheme,
  decorative = false,
  previewClickTarget = false,
  className,
}: {
  config: AgentAvatarConfig;
  state?: "default" | "working";
  size: number;
  interactive?: boolean;
  paused?: boolean;
  surfaceTheme: "light" | "dark";
  decorative?: boolean;
  previewClickTarget?: boolean;
  className?: string;
}) {
  const reducedMotion = usePrefersReducedMotion();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const avatar = (
    <BotAvatar
      ref={canvasRef}
      aria-hidden={decorative ? true : undefined}
      role={decorative ? "presentation" : "img"}
      aria-label={decorative ? undefined : "Agent bot avatar"}
      type={config.type}
      shading={config.shading}
      {...(config.color ? { color: config.color } : {})}
      face={config.face}
      hat={config.hat}
      glasses={config.glasses}
      state={state}
      size={size}
      interactive={interactive}
      paused={paused || reducedMotion}
      theme={surfaceTheme}
      className={[className, previewClickTarget ? "pointer-events-none" : ""]
        .filter(Boolean)
        .join(" ")}
    />
  );
  if (!previewClickTarget) return avatar;
  return (
    <span
      className="relative inline-flex shrink-0"
      style={{ width: size, height: size }}
    >
      {avatar}
      <button
        type="button"
        aria-label="播放 Agent 助手点击动效"
        onClick={() => canvasRef.current?.click()}
        className="absolute inset-0 z-10 rounded-full bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
    </span>
  );
}

export function AgentAvatarShapeGlyph({
  type,
  color,
}: {
  type: AgentAvatarConfig["type"];
  color?: string | null;
}) {
  const body = color ?? botAvatarPalette[type];
  const ink = autoInk(body);
  const preset = botAvatarPresets[type];
  return (
    <svg aria-hidden="true" viewBox="0 0 100 100" className="size-9">
      {botAvatarParts[type] && <path d={botAvatarParts[type]} fill={body} />}
      <path d={botAvatarShapes[type]} fill={body} />
      <circle
        cx={preset.faceX + (39 - 50) * preset.faceScale}
        cy={preset.faceY + (45 - 50) * preset.faceScale}
        r={3 * preset.faceScale}
        fill={ink}
      />
      <circle
        cx={preset.faceX + (61 - 50) * preset.faceScale}
        cy={preset.faceY + (45 - 50) * preset.faceScale}
        r={3 * preset.faceScale}
        fill={ink}
      />
    </svg>
  );
}
