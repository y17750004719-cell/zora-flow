import {
  legacyStorageKey,
  readMigratedStorageItem,
  writeMigratedStorageItem,
} from "@/lib/legacy-storage";
import {
  Box,
  Crop,
  Download,
  Eraser,
  Expand,
  Hd,
  Layers,
  Lightbulb,
  LocateFixed,
  Scissors,
  WandSparkles,
} from "lucide-react";
import { useEffect, useState } from "react";

export const selectionTools = {
  crop: { label: "裁剪", icon: Crop },
  cutout: { label: "抠图", icon: Scissors },
  erase: { label: "擦除", icon: Eraser },
  repaint: { label: "重绘", icon: WandSparkles },
  expand: { label: "扩图", icon: Expand },
  upscale: { label: "高清", icon: Hd },
  decompose: { label: "拆图层", icon: Layers },
  markers: { label: "打点", icon: LocateFixed },
  relight: { label: "打光", icon: Lightbulb },
  multiangle: { label: "多角度", icon: Box },
  download: { label: "下载图片", icon: Download },
};
export type SelectionTool = keyof typeof selectionTools;
export const allSelectionTools = Object.keys(selectionTools) as SelectionTool[];
export const defaultSelectionTools: {
  pinned: SelectionTool[];
  showNames: boolean;
  seen: SelectionTool[];
} = {
  pinned: allSelectionTools.filter(
    (tool) => tool !== "relight" && tool !== "multiangle",
  ),
  showNames: false,
  seen: allSelectionTools,
};
export type SelectionToolPreference = Omit<
  typeof defaultSelectionTools,
  "seen"
> & { seen?: SelectionTool[] };
const legacyTools: SelectionTool[] = [
  "crop",
  "cutout",
  "erase",
  "repaint",
  "download",
];

const storageKey = "zora:selection-toolbar-preference";
const legacyKey = legacyStorageKey(storageKey);

function readPreference(): SelectionToolPreference {
  try {
    const raw = readMigratedStorageItem(storageKey, legacyKey);
    if (!raw) return defaultSelectionTools;
    const { pinned, showNames, seen } = JSON.parse(raw);
    const next = Array.isArray(pinned)
      ? Array.from(
          new Set<SelectionTool>(
            pinned.filter((item) => allSelectionTools.includes(item)),
          ),
        )
      : [...defaultSelectionTools.pinned];
    const previouslySeen = Array.isArray(seen) ? seen : legacyTools;
    for (const tool of defaultSelectionTools.pinned) {
      if (previouslySeen.includes(tool) || next.includes(tool)) continue;
      const successor = allSelectionTools
        .slice(allSelectionTools.indexOf(tool) + 1)
        .find((candidate) => next.includes(candidate));
      next.splice(successor ? next.indexOf(successor) : next.length, 0, tool);
    }
    return {
      pinned: next,
      showNames: showNames === true,
      seen: allSelectionTools,
    };
  } catch {
    return defaultSelectionTools;
  }
}

export function useSelectionTools() {
  const [preference, setPreference] = useState(readPreference);
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === storageKey || event.key === null)
        setPreference(readPreference());
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);
  return {
    preference,
    setPreference(next: SelectionToolPreference) {
      setPreference(next);
      try {
        writeMigratedStorageItem(
          storageKey,
          legacyKey,
          JSON.stringify({ ...next, seen: allSelectionTools }),
        );
      } catch {
        // The current canvas can still use the preference with storage blocked.
      }
    },
  };
}

export function moveSelectionTool(
  pinned: SelectionTool[],
  tool: SelectionTool,
  index: number,
) {
  const from = pinned.indexOf(tool);
  if (from < 0 || index < 0 || index >= pinned.length || index === from)
    return pinned;
  const next = pinned.slice();
  next.splice(from, 1);
  next.splice(index, 0, tool);
  return next;
}
