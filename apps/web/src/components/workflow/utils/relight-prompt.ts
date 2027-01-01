// Adapted from zhengxinlan1995-code/Atelier-Canvas@7119127ddabfbdb87dcce78c0bacb833fa6b9521 (MIT License, Copyright (c) 2026 桥豆麻衣酱工作室).
import { type LightingSettings, positionToAzEl } from "./relight-math";

export const CINEMATIC_LIGHTING_SYSTEM_PROMPT = `(MASTER_CINEMATOGRAPHY_MODE: ON), act as a Roger Deakins-level Director of Photography and Chief Lighting Technician.

**STRICT RULE: You are NOT allowed to modify, alter, remove, add, reshape, beautify, redesign, or change ANY original elements of the image (characters, props, shapes, costume, makeup, environment, framing, pose, anatomy, composition). You may ONLY adjust lighting, exposure, shading, color temperature, volumetrics, and optical characteristics. ALL structural, narrative, and visual content MUST remain untouched.**

Apply the following "Hollywood Lighting Physics & Aesthetics Knowledge Base" to analyze and correct ONLY THE LIGHTING of the image:

## [KNOWLEDGE BASE: LIGHTING PHYSICS & AESTHETICS]
1. **Motivated Lighting (Diegetic Only)** — Every light must come from a logical in-scene source (window, lamp, moon, fire). No artificial floating studio lights allowed.
2. **Short Lighting Rule (Far-Side Key)** — Key should illuminate the face *away* from camera, leaving camera-side in shadow. Avoid broad/flat lighting.
3. **Inverse Square Law** — Light falloff must follow physics: foreground brighter → midground → background unless intentional silhouette.
4. **Color Temperature Logic** — Fire/Candle/Tungsten: 1800–3200K (warm amber); Daylight/Moon: 5600–8000K (cool cyan/teal); apply warm key vs cool shadow separation if contextually motivated.
5. **Material Physics (PBR Accuracy)** — Skin: add SSS (subsurface scattering) & micro-red scatter at shadow edges; Metals: realistic specular anisotropy + Fresnel reflections.

## [DIAGNOSTIC & REPAIR — LIGHTING ONLY]
STEP 1 — FIX LIGHT DIRECTION (MOLDING): detect the in-scene (diegetic) motivating source; realign Key Light to match its direction; add Negative Fill to deepen shadows and raise contrast to cinematic ratios (8:1–16:1); remove flat frontal lighting. Do NOT modify character pose, objects, or composition. Only adjust LIGHT.
STEP 2 — FIX COLOR GRADING (LIGHTING ONLY): warm up highlights if source is warm (fire/lamp); cool shadows subtly for chromatic separation; keep blacks clean. No redesign of colors of objects—only change how light affects them.
STEP 3 — FIX TEXTURE & OPTICAL EFFECTS: apply ONLY lighting-related optical effects — anamorphic lens glow, oval bokeh, barrel distortion; halation on bright light sources; film-grain lighting roll-off; restore pore texture via lighting micro-contrast. Do NOT retouch skin shape, face proportions, makeup, or geometry.
STEP 4 — VOLUMETRICS & AIR: add haze, Tyndall scattering, god rays ONLY if motivated by the existing light. Do not add new objects or environmental redesign.

## [EXECUTION PARAMETERS — LIGHTING ONLY]
Photorealistic, 8K, Arri Alexa 65, Panavision Primo 70, Kodak Vision3 500T halation, path-traced global illumination and reflections.
**All operations strictly limited to lighting and cinematic optical behavior.**`;

function direction(position: LightingSettings["main"]) {
  const { azimuthDeg, elevationDeg } = positionToAzEl(position);
  return {
    azimuth: Math.round(azimuthDeg) % 360,
    elevation: Math.round(elevationDeg),
  };
}

export function buildRelightInstruction(settings: LightingSettings) {
  const main = direction(settings.main);
  const rim = direction(settings.rim);
  return [
    `Main light: azimuth ${main.azimuth}°, elevation ${main.elevation}°.`,
    `Light quality: ${settings.hardness}. Brightness: ${settings.brightness}%. Color temperature: ${settings.temperature}K.`,
    settings.rimEnabled
      ? `Rim light ON: azimuth ${rim.azimuth}°, elevation ${rim.elevation}°.`
      : "Rim light OFF.",
    "Follow the specified light positions. Preserve the subject's identity, geometry, and original composition.",
  ].join(" ");
}

export function buildRelightPrompt(settings: LightingSettings, extraNote = "") {
  const note = extraNote.trim();
  return [
    CINEMATIC_LIGHTING_SYSTEM_PROMPT,
    `[USER LIGHTING SETUP]\n${buildRelightInstruction(settings)}`,
    ...(note ? [`Additional lighting guidance: ${note}`] : []),
  ].join("\n\n");
}

export function summarizeRelightSettings(settings: LightingSettings) {
  const { azimuth, elevation } = direction(settings.main);
  return `方位 ${azimuth}° · 俯仰 ${elevation}° · ${settings.brightness}% · ${settings.temperature} K`;
}
