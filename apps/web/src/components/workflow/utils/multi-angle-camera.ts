// Adapted from zhengxinlan1995-code/Atelier-Canvas@7119127ddabfbdb87dcce78c0bacb833fa6b9521 (MIT License, Copyright (c) 2026 桥豆麻衣酱工作室).
export type MultiAngleState = { yaw: number; pitch: number; distance: number };

export const DEFAULT_MULTI_ANGLE: MultiAngleState = {
  yaw: 0,
  pitch: 0,
  distance: 1,
};
export const MULTI_ANGLE_PRESETS = [
  { label: "正视", yaw: 0, pitch: 0 },
  { label: "左前 45°", yaw: -45, pitch: 0 },
  { label: "右前 45°", yaw: 45, pitch: 0 },
  { label: "左侧面", yaw: -90, pitch: 0 },
  { label: "右侧面", yaw: 90, pitch: 0 },
  { label: "背面", yaw: 180, pitch: 0 },
  { label: "俯拍", yaw: 0, pitch: 45 },
  { label: "仰拍", yaw: 0, pitch: -25 },
];

export const SHOT_DISTANCE_OPTIONS = [
  { label: "特写", english: "close-up", scale: 1.18 },
  { label: "中景", english: "medium shot", scale: 1 },
  { label: "全景", english: "wide shot", scale: 0.74 },
] as const;

export function shotDistance(distance: number) {
  return SHOT_DISTANCE_OPTIONS[distance] ?? SHOT_DISTANCE_OPTIONS[1];
}

const horizontalNames = [
  ["正视", "front view"],
  ["右前", "right three-quarter view"],
  ["右侧面", "right side view"],
  ["右后", "right rear three-quarter view"],
  ["背面", "rear view"],
  ["左后", "left rear three-quarter view"],
  ["左侧面", "left side view"],
  ["左前", "left three-quarter view"],
] as const;
const verticalNames = [
  ["仰视", "low-angle view looking up"],
  ["平视", "eye-level view"],
  ["俯视", "elevated view looking down"],
  ["高角度俯视", "high-angle view looking down"],
] as const;

function clampAngle(value: number, min: number, max: number, fallback = 0) {
  return Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value)))
    : fallback;
}

export function normalizeMultiAngleState(
  state: MultiAngleState,
): MultiAngleState {
  return {
    yaw: clampAngle(state.yaw, -180, 180),
    pitch: clampAngle(state.pitch, -30, 60),
    distance: clampAngle(state.distance, 0, 2, 1),
  };
}

export function horizontalAngleToLabel(
  yaw: number,
  locale: "zh" | "en" = "en",
) {
  const full = Number.isFinite(yaw) ? ((yaw % 360) + 360) % 360 : 0;
  return (horizontalNames[Math.round(full / 45) % 8] ?? horizontalNames[0])[
    locale === "en" ? 1 : 0
  ];
}

export function verticalAngleToLabel(
  pitch: number,
  locale: "zh" | "en" = "en",
) {
  const angle = clampAngle(pitch, -30, 60);
  const index = angle < -15 ? 0 : angle < 15 ? 1 : angle < 45 ? 2 : 3;
  return verticalNames[index][locale === "en" ? 1 : 0];
}

export function buildGroundingConstraint(verticalAngle: number): string {
  const tilt = clampAngle(verticalAngle, -30, 60);
  const shared = [
    "orbit the camera around the same scene instead of isolating the subject",
    "keep the subject physically grounded on its original supporting surface (ground, table, rock, water, stand, or any rest plane in the reference)",
    "maintain rest contact, contact shadow, and gravity",
    "do not levitate, hover, or lift the subject into the air",
    "only the camera viewpoint changes; the subject world position stays the same",
  ];
  if (tilt >= 45) {
    shared.push(
      "high-angle grounding: from this overhead view the subject must still sit on the supporting plane with a visible contact patch, not floating above empty space",
    );
  } else if (tilt >= 20) {
    shared.push(
      "elevated grounding: keep the base of the subject touching the support as seen from above",
    );
  } else if (tilt <= -15) {
    shared.push(
      "low-angle grounding: the subject still rests on the original support; do not lift its base off the ground",
    );
  }
  return shared.join(", ");
}

export function buildMultiAnglePrompt(
  state: MultiAngleState & { extraNote?: string },
) {
  const { yaw, pitch, distance } = normalizeMultiAngleState(state);
  const extra = state.extraNote?.trim();
  return [
    `Photograph the same subject from yaw ${yaw}° (${horizontalAngleToLabel(yaw)}) and pitch ${pitch}° (${verticalAngleToLabel(pitch)}), framed as a ${shotDistance(distance).english}.`,
    "Yaw 0° is the original front, positive goes right, negative goes left, and ±180° is directly behind. Positive pitch looks down.",
    buildGroundingConstraint(pitch),
    "Preserve the subject identity, proportions, clothing or materials, original scene layout, and lighting continuity. Reveal hidden surfaces only as the camera movement requires.",
    ...(extra ? [`Additional camera guidance: ${extra}`] : []),
  ].join("\n");
}

export function summarizeMultiAngle(state: MultiAngleState) {
  const { yaw, pitch, distance } = normalizeMultiAngleState(state);
  return `${horizontalAngleToLabel(yaw, "zh")} ${yaw}° · ${verticalAngleToLabel(pitch, "zh")} ${pitch > 0 ? "+" : ""}${pitch}° · ${shotDistance(distance).label}`;
}
