"use client";

import { ZoraLogoAnimated } from "./icons/zora-logo-animated";

/**
 * Full-screen loading screen with animated Zora logo.
 * - Body blob: gentle float + breathing
 * - Star eye: slow rotation (sparkle)
 * - Smile: stroke draw-in animation
 */
export function LoadingScreen() {
  return (
    <div className="absolute inset-0 z-30 flex items-center justify-center bg-background">
      <div className="flex flex-col items-center gap-5">
        <ZoraLogoAnimated className="size-14 text-foreground" />
        <div className="flex items-center gap-1">
          <span className="h-1 w-1 rounded-full bg-foreground/30 animate-loading-dot [animation-delay:0ms]" />
          <span className="h-1 w-1 rounded-full bg-foreground/30 animate-loading-dot [animation-delay:160ms]" />
          <span className="h-1 w-1 rounded-full bg-foreground/30 animate-loading-dot [animation-delay:320ms]" />
        </div>
      </div>
    </div>
  );
}
