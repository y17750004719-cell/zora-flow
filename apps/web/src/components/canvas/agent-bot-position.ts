import {
  legacyStorageKey,
  readMigratedStorageItem,
  removeMigratedStorageItem,
  writeMigratedStorageItem,
} from "@/lib/legacy-storage";
import { AGENT_AVATAR_DEFAULT_SIZE } from "@zora/shared";
import { BOT_AVATAR_OVERSCAN, BOT_AVATAR_RISE } from "bot-avatars";

const overscan = (BOT_AVATAR_OVERSCAN - 1) / 2;
export const AGENT_BOT_DRAG_THRESHOLD_PX = 5;
export const AGENT_BOT_POSITION_STORAGE_KEY = "zora:agent-bot-position:v1";
const LEGACY_AGENT_BOT_POSITION_STORAGE_KEY = legacyStorageKey(
  AGENT_BOT_POSITION_STORAGE_KEY,
);

export type BotPoint = { x: number; y: number };
export type BotBounds = {
  width: number;
  height: number;
  rightInset?: number;
  size?: number;
};
export type BotExclusion = {
  left: number;
  top: number;
  right: number;
  bottom: number;
};
export type StoredBotPosition = {
  anchorX: "left" | "right";
  offsetX: number;
  anchorY: "top" | "bottom";
  offsetY: number;
};

function limits(bounds: BotBounds) {
  const size = bounds.size ?? AGENT_AVATAR_DEFAULT_SIZE;
  const safeTop = Math.ceil(size * (overscan + BOT_AVATAR_RISE)) + 4;
  const safeHorizontal = Math.ceil(size * overscan) + 5;
  const safeBottom = Math.ceil(size * (overscan - BOT_AVATAR_RISE)) + 10;
  const physicalMaxX = Math.max(0, Math.floor(bounds.width - size));
  const physicalMaxY = Math.max(0, Math.floor(bounds.height - size));
  const minX = Math.min(safeHorizontal, physicalMaxX);
  const minY = Math.min(safeTop, physicalMaxY);
  return {
    minX,
    maxX: Math.max(
      minX,
      Math.min(
        physicalMaxX,
        Math.floor(
          bounds.width - (bounds.rightInset ?? 0) - size - safeHorizontal,
        ),
      ),
    ),
    minY,
    maxY: Math.max(
      minY,
      Math.min(physicalMaxY, Math.floor(bounds.height - size - safeBottom)),
    ),
  };
}

export function readStoredBotPosition(): StoredBotPosition | null {
  try {
    const value: unknown = JSON.parse(
      readMigratedStorageItem(
        AGENT_BOT_POSITION_STORAGE_KEY,
        LEGACY_AGENT_BOT_POSITION_STORAGE_KEY,
      ) ?? "null",
    );
    if (!value || typeof value !== "object") return null;
    const position = value as Partial<StoredBotPosition>;
    if (
      (position.anchorX !== "left" && position.anchorX !== "right") ||
      (position.anchorY !== "top" && position.anchorY !== "bottom") ||
      !Number.isFinite(position.offsetX) ||
      !Number.isFinite(position.offsetY)
    )
      return null;
    return {
      anchorX: position.anchorX,
      anchorY: position.anchorY,
      offsetX: Math.max(0, position.offsetX as number),
      offsetY: Math.max(0, position.offsetY as number),
    };
  } catch {
    return null;
  }
}

export function writeStoredBotPosition(position: StoredBotPosition) {
  try {
    writeMigratedStorageItem(
      AGENT_BOT_POSITION_STORAGE_KEY,
      LEGACY_AGENT_BOT_POSITION_STORAGE_KEY,
      JSON.stringify(position),
    );
  } catch {
    /* optional preference */
  }
}

export function clearStoredBotPosition() {
  try {
    removeMigratedStorageItem(
      AGENT_BOT_POSITION_STORAGE_KEY,
      LEGACY_AGENT_BOT_POSITION_STORAGE_KEY,
    );
  } catch {
    /* optional preference */
  }
}

export function hasCustomBotPosition() {
  return readStoredBotPosition() !== null;
}

export function resolveClampedBotPosition(
  stored: StoredBotPosition | null,
  bounds: BotBounds,
  exclusions: readonly BotExclusion[] = [],
): BotPoint {
  const size = bounds.size ?? AGENT_AVATAR_DEFAULT_SIZE;
  const edge = limits(bounds);
  let x = stored
    ? stored.anchorX === "left"
      ? stored.offsetX
      : bounds.width - size - stored.offsetX
    : edge.maxX;
  let y = stored
    ? stored.anchorY === "top"
      ? stored.offsetY
      : bounds.height - size - stored.offsetY
    : edge.minY;
  x = Math.max(edge.minX, Math.min(edge.maxX, x));
  y = Math.max(edge.minY, Math.min(edge.maxY, y));
  const xs = new Set([edge.minX, edge.maxX, Math.round(x)]);
  const ys = new Set([edge.minY, edge.maxY, Math.round(y)]);
  for (const rect of exclusions) {
    xs.add(Math.round(rect.left - size - 8));
    xs.add(Math.round(rect.right + 8));
    ys.add(Math.round(rect.top - size - 12));
    ys.add(Math.round(rect.bottom + 8));
  }
  const candidates = [...xs].flatMap((candidateX) =>
    [...ys].map((candidateY) => ({
      x: Math.max(edge.minX, Math.min(edge.maxX, candidateX)),
      y: Math.max(edge.minY, Math.min(edge.maxY, candidateY)),
    })),
  );
  const overlaps = (point: BotPoint, rect: BotExclusion) =>
    point.x < rect.right &&
    point.x + size > rect.left &&
    point.y < rect.bottom &&
    point.y + size > rect.top;
  const overlapArea = (point: BotPoint, rect: BotExclusion) =>
    Math.max(
      0,
      Math.min(point.x + size, rect.right) - Math.max(point.x, rect.left),
    ) *
    Math.max(
      0,
      Math.min(point.y + size, rect.bottom) - Math.max(point.y, rect.top),
    );
  const distance = (point: BotPoint) => (point.x - x) ** 2 + (point.y - y) ** 2;
  const legal = candidates
    .filter((point) => exclusions.every((rect) => !overlaps(point, rect)))
    .sort((left, right) => distance(left) - distance(right))[0];
  if (legal) return legal;
  const fallback = candidates.sort((left, right) => {
    const leftArea = exclusions.reduce(
      (sum, rect) => sum + overlapArea(left, rect),
      0,
    );
    const rightArea = exclusions.reduce(
      (sum, rect) => sum + overlapArea(right, rect),
      0,
    );
    return leftArea - rightArea || distance(left) - distance(right);
  })[0];
  return fallback ?? { x: Math.round(x), y: Math.round(y) };
}

export function toStoredBotPosition(
  point: BotPoint,
  bounds: BotBounds,
): StoredBotPosition {
  const size = bounds.size ?? AGENT_AVATAR_DEFAULT_SIZE;
  const preferenceBounds = { ...bounds, rightInset: 0 };
  const edge = limits(preferenceBounds);
  const x = Math.max(edge.minX, Math.min(edge.maxX, point.x));
  const y = Math.max(edge.minY, Math.min(edge.maxY, point.y));
  const rightEdge = bounds.width - size;
  const bottomEdge = bounds.height - size;
  return {
    anchorX: x - edge.minX <= edge.maxX - x ? "left" : "right",
    offsetX: Math.round(x - edge.minX <= edge.maxX - x ? x : rightEdge - x),
    anchorY: y - edge.minY <= edge.maxY - y ? "top" : "bottom",
    offsetY: Math.round(y - edge.minY <= edge.maxY - y ? y : bottomEdge - y),
  };
}
