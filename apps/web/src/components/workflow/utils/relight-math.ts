// Adapted from zhengxinlan1995-code/Atelier-Canvas@7119127ddabfbdb87dcce78c0bacb833fa6b9521 (MIT License, Copyright (c) 2026 桥豆麻衣酱工作室).
import { useEffect, useRef, useState } from "react";

export type LightViewMode = "perspective" | "front";
type LightDirection = "top" | "front" | "left" | "right" | "back" | "bottom";
export type LightPosition3D = { x: number; y: number; z: number };
export type LightingSettings = {
  main: LightPosition3D;
  rim: LightPosition3D;
  rimEnabled: boolean;
  brightness: number;
  temperature: number;
  hardness: "soft" | "hard";
};

export const LIGHT_SPHERE_RADIUS = 82;

export type MainLightPreset =
  | "left_90"
  | "top_90"
  | "right_90"
  | "front_0"
  | "bottom_90"
  | "back_180";

export type RimPreset = "back_0" | "top_back_45" | "low_back_45";

interface PresetDef {
  key: MainLightPreset;
  direction: LightDirection;
  label: string;
  azimuthDeg: number;
  elevationDeg: number;
}

/** qiaodomayi 六向主光（原包 Ut） */
export const MAIN_LIGHT_PRESETS: PresetDef[] = [
  {
    key: "left_90",
    direction: "left",
    label: "左侧",
    azimuthDeg: 270,
    elevationDeg: 0,
  },
  {
    key: "top_90",
    direction: "top",
    label: "顶部",
    azimuthDeg: 0,
    elevationDeg: 90,
  },
  {
    key: "right_90",
    direction: "right",
    label: "右侧",
    azimuthDeg: 90,
    elevationDeg: 0,
  },
  {
    key: "front_0",
    direction: "front",
    label: "前方",
    azimuthDeg: 0,
    elevationDeg: 0,
  },
  {
    key: "bottom_90",
    direction: "bottom",
    label: "底部",
    azimuthDeg: 0,
    elevationDeg: -90,
  },
  {
    key: "back_180",
    direction: "back",
    label: "后方",
    azimuthDeg: 180,
    elevationDeg: 0,
  },
];

export const RIM_PRESETS: Record<
  RimPreset,
  { azimuthDeg: number; elevationDeg: number }
> = {
  back_0: { azimuthDeg: 180, elevationDeg: 0 },
  top_back_45: { azimuthDeg: 180, elevationDeg: 45 },
  low_back_45: { azimuthDeg: 180, elevationDeg: -45 },
};

/** 原包 Ve / ye：滑块只走这些档位 */
export const BRIGHTNESS_STOPS = [
  { value: 10, color: "#CCCCCC" },
  { value: 50, color: "#CCCCCC" },
  { value: 100, color: "#CCCCCC" },
] as const;

export const TEMPERATURE_STOPS = [
  { value: 2000, color: "#D7995D" },
  { value: 3000, color: "#D5AE55" },
  { value: 4000, color: "#F3DB90" },
  { value: 5600, color: "#F3F9FC" },
  { value: 7000, color: "#D4E6EE" },
  { value: 8000, color: "#C4E2F0" },
] as const;

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

const DEG = Math.PI / 180;

function wrapAzimuth(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/** 画布 XYZ（Y 下为正）→ qiaodomayi 方位角 / 仰角 */
export function positionToAzEl(position: LightPosition3D): {
  azimuthDeg: number;
  elevationDeg: number;
} {
  const yUp = -position.y;
  const radius = Math.hypot(position.x, yUp, position.z) || 1;
  const elevationDeg = Math.asin(clamp(yUp / radius, -1, 1)) / DEG;
  return {
    azimuthDeg: wrapAzimuth(Math.atan2(position.x, position.z) / DEG),
    elevationDeg,
  };
}

/** qiaodomayi 方位角 / 仰角 → 画布 XYZ */
export function azElToPosition(
  azimuthDeg: number,
  elevationDeg: number,
  radius = LIGHT_SPHERE_RADIUS,
): LightPosition3D {
  const elevation = elevationDeg * DEG;
  const azimuth = azimuthDeg * DEG;
  const cosElevation = Math.cos(elevation);
  return {
    x: radius * cosElevation * Math.sin(azimuth),
    y: -radius * Math.sin(elevation),
    z: radius * cosElevation * Math.cos(azimuth),
  };
}

export function brightnessToIntensity(percent: number): number {
  return percent <= 10 ? 0.35 : percent >= 100 ? 2.2 : percent / 50;
}

/** 把 2700K-8000K 转成稳定的 UI 灯光色，不依赖浏览器颜色 API。 */
export function kelvinToHex(kelvin: number): string {
  const temperature = clamp(kelvin, 1000, 40000) / 100;
  let red: number;
  let green: number;
  let blue: number;

  if (temperature <= 66) {
    red = 255;
    green = 99.4708025861 * Math.log(temperature) - 161.1195681661;
    blue =
      temperature <= 19
        ? 0
        : 138.5177312231 * Math.log(temperature - 10) - 305.0447927307;
  } else {
    red = 329.698727446 * (temperature - 60) ** -0.1332047592;
    green = 288.1221695283 * (temperature - 60) ** -0.0755148492;
    blue = 255;
  }

  const toHex = (value: number) =>
    Math.round(clamp(value, 0, 255))
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(red)}${toHex(green)}${toHex(blue)}`;
}
export interface ProjectedLightPoint {
  x: number;
  y: number;
  depth: number;
  scale: number;
  opacity: number;
}

export interface OrbitPaths {
  back: string[];
  front: string[];
}

const PERSPECTIVE_YAW = (40 * Math.PI) / 180;
const PERSPECTIVE_PITCH = (-23 * Math.PI) / 180;
const SCREEN_SCALE = 1.08;

const length = (value: LightPosition3D) =>
  Math.hypot(value.x, value.y, value.z);

const normalize = (value: LightPosition3D): LightPosition3D => {
  const magnitude = length(value) || 1;
  return {
    x: value.x / magnitude,
    y: value.y / magnitude,
    z: value.z / magnitude,
  };
};

const cross = (a: LightPosition3D, b: LightPosition3D): LightPosition3D => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});

const scaleVector = (
  value: LightPosition3D,
  scale: number,
): LightPosition3D => ({
  x: value.x * scale,
  y: value.y * scale,
  z: value.z * scale,
});

const addVectors = (
  a: LightPosition3D,
  b: LightPosition3D,
): LightPosition3D => ({
  x: a.x + b.x,
  y: a.y + b.y,
  z: a.z + b.z,
});

function cameraAngles(viewMode: LightViewMode) {
  return viewMode === "perspective"
    ? { yaw: PERSPECTIVE_YAW, pitch: PERSPECTIVE_PITCH }
    : { yaw: 0, pitch: 0 };
}

/** 将世界坐标旋转到 qiaodomayi 式透视相机坐标。 */
export function rotateIntoLightCamera(
  position: LightPosition3D,
  viewMode: LightViewMode,
) {
  const { yaw, pitch } = cameraAngles(viewMode);
  const cosYaw = Math.cos(yaw);
  const sinYaw = Math.sin(yaw);
  const cosPitch = Math.cos(pitch);
  const sinPitch = Math.sin(pitch);
  const cameraX = position.x * cosYaw - position.z * sinYaw;
  const yawDepth = position.x * sinYaw + position.z * cosYaw;
  const cameraY = position.y * cosPitch - yawDepth * sinPitch;
  const depth = position.y * sinPitch + yawDepth * cosPitch;
  return { x: cameraX, y: cameraY, depth };
}

/** 相机坐标反算回世界球面，用于鼠标拖拽。 */
export function rotateOutOfLightCamera(
  position: { x: number; y: number; depth: number },
  viewMode: LightViewMode,
): LightPosition3D {
  const { yaw, pitch } = cameraAngles(viewMode);
  const cosYaw = Math.cos(yaw);
  const sinYaw = Math.sin(yaw);
  const cosPitch = Math.cos(pitch);
  const sinPitch = Math.sin(pitch);
  const worldY = position.y * cosPitch + position.depth * sinPitch;
  const yawDepth = -position.y * sinPitch + position.depth * cosPitch;
  return {
    x: position.x * cosYaw + yawDepth * sinYaw,
    y: worldY,
    z: -position.x * sinYaw + yawDepth * cosYaw,
  };
}

/** 主体坐标系下「朝向相机」的单位轴，用于轮廓光光学判定。 */
export function getViewAxis(viewMode: LightViewMode): LightPosition3D {
  return normalize(
    rotateOutOfLightCamera(
      { x: 0, y: 0, depth: LIGHT_SPHERE_RADIUS },
      viewMode,
    ),
  );
}

/**
 * 轮廓光有效区：相对相机偏侧/偏背（擦边到背光），正前方无效。
 * facing = lightDir · viewAxis，越小越偏背。
 */
export const RIM_LIGHT_MAX_FACING = 0.32;

export function rimLightFacing(
  position: LightPosition3D,
  viewMode: LightViewMode,
): number {
  const view = getViewAxis(viewMode);
  const dir = normalize(position);
  return dir.x * view.x + dir.y * view.y + dir.z * view.z;
}

export function isValidRimLightPosition(
  position: LightPosition3D,
  viewMode: LightViewMode,
): boolean {
  return rimLightFacing(position, viewMode) <= RIM_LIGHT_MAX_FACING;
}

/** 把位置钳到轮廓光可用带，保证拖动只在光学有效区走动。 */
export function clampToRimLightZone(
  position: LightPosition3D,
  viewMode: LightViewMode,
): LightPosition3D {
  const view = getViewAxis(viewMode);
  const dir = normalize(position);
  const facing = rimLightFacing(dir, viewMode);
  if (facing <= RIM_LIGHT_MAX_FACING)
    return scaleVector(dir, LIGHT_SPHERE_RADIUS);

  const tangent = addVectors(dir, scaleVector(view, -facing));
  if (length(tangent) < 1e-6) return scaleVector(view, -LIGHT_SPHERE_RADIUS);
  const limit = RIM_LIGHT_MAX_FACING - 1e-6;
  return scaleVector(
    addVectors(
      scaleVector(normalize(tangent), Math.sqrt(1 - limit ** 2)),
      scaleVector(view, limit),
    ),
    LIGHT_SPHERE_RADIUS,
  );
}

export function getDefaultRimLightPosition(
  _viewMode?: LightViewMode,
): LightPosition3D {
  return azElToPosition(180, 0, LIGHT_SPHERE_RADIUS);
}

export function resolveRimLightPosition(
  position: LightPosition3D | undefined,
  viewMode: LightViewMode,
): LightPosition3D {
  const candidate = position ?? getDefaultRimLightPosition(viewMode);
  return isValidRimLightPosition(candidate, viewMode)
    ? scaleVector(normalize(candidate), LIGHT_SPHERE_RADIUS)
    : getDefaultRimLightPosition(viewMode);
}

export function projectLightPosition(
  position: LightPosition3D,
  viewMode: LightViewMode,
): ProjectedLightPoint {
  const camera = rotateIntoLightCamera(position, viewMode);
  const depthRatio = clamp(camera.depth / LIGHT_SPHERE_RADIUS, -1, 1);
  const perspectiveScale = 1 + depthRatio * 0.055;
  return {
    x: camera.x * SCREEN_SCALE * perspectiveScale,
    y: camera.y * SCREEN_SCALE * perspectiveScale,
    depth: camera.depth,
    scale: 0.82 + (depthRatio + 1) * 0.12,
    opacity: 0.58 + (depthRatio + 1) * 0.21,
  };
}

export function unprojectLightPointer(
  pointerX: number,
  pointerY: number,
  maxScreenRadius: number,
  viewMode: LightViewMode,
  backHemisphere: boolean,
): LightPosition3D {
  if (!Number.isFinite(maxScreenRadius) || maxScreenRadius <= 0) {
    return rotateOutOfLightCamera(
      {
        x: 0,
        y: 0,
        depth: backHemisphere ? -LIGHT_SPHERE_RADIUS : LIGHT_SPHERE_RADIUS,
      },
      viewMode,
    );
  }
  const distance = Math.hypot(pointerX, pointerY);
  const clampedDistance = Math.min(distance, maxScreenRadius);
  const angle = Math.atan2(pointerY, pointerX);
  const cameraX =
    ((Math.cos(angle) * clampedDistance) / maxScreenRadius) *
    LIGHT_SPHERE_RADIUS;
  const cameraY =
    ((Math.sin(angle) * clampedDistance) / maxScreenRadius) *
    LIGHT_SPHERE_RADIUS;
  const depthMagnitude = Math.sqrt(
    Math.max(0, LIGHT_SPHERE_RADIUS ** 2 - cameraX ** 2 - cameraY ** 2),
  );
  return rotateOutOfLightCamera(
    {
      x: cameraX,
      y: cameraY,
      depth: backHemisphere ? -depthMagnitude : depthMagnitude,
    },
    viewMode,
  );
}

/**
 * 生成始终穿过当前灯球的两条大圆轨迹；前半球和后半球分层绘制，形成景深。
 * @param segments 轨迹采样段数；拖动时可降采样减轻每帧压力。
 */
export function buildLightOrbitPaths(
  lightPosition: LightPosition3D,
  viewMode: LightViewMode,
  center: number,
  segments = 96,
): OrbitPaths {
  const sampleCount = Math.max(16, Math.round(segments));
  const direction = normalize(lightPosition);
  const worldUp = { x: 0, y: -1, z: 0 };
  let tangentA = cross(worldUp, direction);
  if (length(tangentA) < 0.08)
    tangentA = cross({ x: 1, y: 0, z: 0 }, direction);
  tangentA = normalize(tangentA);
  const tangentB = normalize(cross(direction, tangentA));

  const circles = [tangentA, tangentB].map((tangent) => {
    const points = Array.from({ length: sampleCount + 1 }, (_, index) => {
      const angle = (index / sampleCount) * Math.PI * 2;
      const worldPoint = scaleVector(
        addVectors(
          scaleVector(direction, Math.cos(angle)),
          scaleVector(tangent, Math.sin(angle)),
        ),
        LIGHT_SPHERE_RADIUS,
      );
      const projected = projectLightPosition(worldPoint, viewMode);
      return {
        x: center + projected.x,
        y: center + projected.y,
        front: projected.depth >= 0,
      };
    });

    const buildSide = (front: boolean) => {
      let drawing = false;
      return points.reduce((path, point) => {
        if (point.front !== front) {
          drawing = false;
          return path;
        }
        const command = drawing ? "L" : "M";
        drawing = true;
        return `${path}${command}${point.x.toFixed(2)} ${point.y.toFixed(2)} `;
      }, "");
    };

    return { back: buildSide(false), front: buildSide(true) };
  });

  return {
    back: circles.map((circle) => circle.back),
    front: circles.map((circle) => circle.front),
  };
}

/** 球面插值，保证预设切换时灯球沿外壳运动，而不是穿过球心。 */
export function slerpLightPosition(
  from: LightPosition3D,
  to: LightPosition3D,
  amount: number,
): LightPosition3D {
  const fromDirection = normalize(from);
  const toDirection = normalize(to);
  const dot = clamp(
    fromDirection.x * toDirection.x +
      fromDirection.y * toDirection.y +
      fromDirection.z * toDirection.z,
    -1,
    1,
  );
  let result: LightPosition3D;

  if (dot > 0.9995) {
    result = normalize({
      x: fromDirection.x + (toDirection.x - fromDirection.x) * amount,
      y: fromDirection.y + (toDirection.y - fromDirection.y) * amount,
      z: fromDirection.z + (toDirection.z - fromDirection.z) * amount,
    });
  } else if (dot < -0.9995) {
    let perpendicular = cross(fromDirection, { x: 0, y: -1, z: 0 });
    if (length(perpendicular) < 0.08)
      perpendicular = cross(fromDirection, { x: 1, y: 0, z: 0 });
    perpendicular = normalize(perpendicular);
    result = addVectors(
      scaleVector(fromDirection, Math.cos(Math.PI * amount)),
      scaleVector(perpendicular, Math.sin(Math.PI * amount)),
    );
  } else {
    const angle = Math.acos(dot);
    const sinAngle = Math.sin(angle);
    result = addVectors(
      scaleVector(fromDirection, Math.sin((1 - amount) * angle) / sinAngle),
      scaleVector(toDirection, Math.sin(amount * angle) / sinAngle),
    );
  }

  return scaleVector(normalize(result), LIGHT_SPHERE_RADIUS);
}
/**
 * 预设切换走球面插值；自由拖动时直接贴目标，避免每帧重启 80ms 动画造成拖影/卡手。
 */
export function useAnimatedLightPosition(
  target: LightPosition3D,
  directManipulation: boolean,
): LightPosition3D {
  const [displayPosition, setDisplayPosition] = useState(target);
  const displayRef = useRef(target);

  useEffect(() => {
    if (
      directManipulation ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    ) {
      displayRef.current = target;
      setDisplayPosition(target);
      return;
    }

    const start = displayRef.current;
    const duration = 420;
    const startedAt = performance.now();
    let frame = 0;

    const animate = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / duration);
      const eased = 1 - (1 - progress) ** 3;
      const next = slerpLightPosition(start, target, eased);
      displayRef.current = next;
      setDisplayPosition(next);
      if (progress < 1) frame = requestAnimationFrame(animate);
    };

    frame = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(frame);
  }, [target, directManipulation]);

  return displayPosition;
}
export const DEFAULT_LIGHTING_SETTINGS: LightingSettings = {
  main: azElToPosition(0, 0),
  rim: azElToPosition(180, 0),
  rimEnabled: true,
  brightness: 50,
  temperature: 5600,
  hardness: "soft",
};
