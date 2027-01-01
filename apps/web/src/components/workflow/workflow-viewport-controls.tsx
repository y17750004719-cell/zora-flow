import { CanvasBottomBarControls } from "@/components/canvas-bottom-bar";
import { useReactFlow, useStore } from "@xyflow/react";
import { useReducedMotion } from "framer-motion";
import { useTheme } from "next-themes";
import type { Ref } from "react";

export function WorkflowViewportControls({
  backgroundColor,
  onBackgroundColorChange,
  rightInset,
  controlsRef,
  followAgent,
  onToggleFollowAgent,
}: {
  backgroundColor: string | undefined;
  onBackgroundColorChange: (color: string) => void;
  rightInset: number;
  controlsRef?: Ref<HTMLDivElement>;
  followAgent?: boolean;
  onToggleFollowAgent?: () => void;
}) {
  const zoom = useStore((state) => state.transform[2]);
  const { fitView, zoomTo } = useReactFlow();
  const reducedMotion = useReducedMotion();
  const { resolvedTheme } = useTheme();
  return (
    <div
      className="workflow-bottom-controls pointer-events-none absolute inset-0 z-20"
      style={{ right: rightInset }}
    >
      <div className="pointer-events-auto">
        {/* shortcut: layers/files stay disabled until their workflow panels are implemented. */}
        <CanvasBottomBarControls
          {...(controlsRef ? { controlsRef } : {})}
          {...(onToggleFollowAgent && followAgent !== undefined
            ? { followAgent, onToggleFollowAgent }
            : {})}
          zoom={zoom}
          backgroundColor={
            backgroundColor ??
            (resolvedTheme === "dark" ? "#111111" : "#FFFFFF")
          }
          onZoomChange={(value) =>
            void zoomTo(value, { duration: reducedMotion ? 0 : 180 })
          }
          onFitAll={() =>
            void fitView({
              duration: reducedMotion ? 0 : 220,
              padding: {
                top: "64px",
                bottom: "96px",
                left: "32px",
                right: `${rightInset + 32}px`,
              },
            })
          }
          onBackgroundColorChange={onBackgroundColorChange}
          minZoom={0.2}
          maxZoom={2}
        />
      </div>
    </div>
  );
}
